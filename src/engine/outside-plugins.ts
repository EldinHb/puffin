import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { Manifest, PluginOrigin, ProblemError, wantsMore, type Finding, type Outside, type PluginProposal, type Problem } from '../protocol/index.ts';
import { countDays } from './days.ts';
import { flush, KEEP_DAYS } from './kept.ts';
import { logFault } from './log.ts';
import { isInside, realPath } from './paths.ts';
import { hashOf, NOT_READ, readFolder, type PluginFiles } from '../system/plugin-files.ts';
import { checkPlugin, mayLoad, readPlugin, type PluginFolder } from './plugin-folder.ts';
import { gitAddress, isSameAddress, type FetchPlugin } from './plugin-git.ts';
import type { Plugins } from './plugins.ts';
import type { Store } from './store.ts';

// Plugins from outside: looking at one, installing it, its versions, and removing it. What the user
// agreed to is known by its hash. Those very files are kept in Puffin's data folder, where no agent can
// write, and at each start they are only used when they are still the same.

const HASH = /^[0-9a-f]{64}$/;

/** As it is in the database. */
export const OutsidePlugin = z.object({
  id: z.string(),
  origin: PluginOrigin,
  /** The version in use. */
  hash: z.string().regex(HASH),
  /** The count of days when the user removed it. */
  removedOn: z.number().nullable(),
});
export type OutsidePlugin = z.infer<typeof OutsidePlugin>;
export const PluginVersion = z.object({
  pluginId: z.string(),
  hash: z.string().regex(HASH),
  manifest: Manifest,
  commit: z.string().nullable(),
  installedAt: z.number(),
  /** A higher one was in use later. */
  order: z.number(),
  /** What the plugin kept at the moment that another version took its place. */
  data: z.array(z.object({ name: z.string(), value: z.string() })).nullable(),
});
export type PluginVersion = z.infer<typeof PluginVersion>;

const MOST_VERSIONS = 3;
const MOST_PROPOSALS = 3;
/** Of what was looked at, in milliseconds. */
const KEEP_PROPOSAL = 30 * 60 * 1000;
/** Files at the same time. */
const AT_ONCE = 16;
/** Of work that broke off. */
const PASSING = /^\.(look|part|old)-/;

interface Proposal {
  shown: PluginProposal;
  files: Map<string, Buffer>;
  hash: string;
  at: number;
  /** What was in use when the user looked. What is new was compared with this. */
  against: string | null;
  /** It is a version that Puffin still has, and it comes back with the data that it had then. */
  isBack: boolean;
}

export class OutsidePlugins {
  private readonly proposals = new Map<string, Proposal>();
  /** One change after another. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly plugins: Plugins,
    /** Only of Puffin. */
    private readonly folder: string,
    private readonly fetch: FetchPlugin,
    /** What comes with Puffin. */
    private readonly reserved: { id: string; name: string }[],
  ) {}

  /** Never holds up the start of the engine: chats matter more. */
  async start() {
    const safely = (what: string, work: () => Promise<unknown>) => work().catch((error: unknown) => logFault(what, error));
    await safely('making the folder of plugins', () => mkdir(this.folder, { recursive: true, mode: 0o700 }));
    for (const { id } of this.store.outsidePlugins()) await safely(`starting the plugin ${id}`, () => this.show(id));
    await safely('emptying removed plugins', () => this.purge());
    await safely('tidying the folder of plugins', () => this.tidy());
  }

  // ---- Looking ----

  async look({ from, branch }: { from: string; branch: string | null }): Promise<PluginProposal> {
    if (!from.startsWith('/')) return this.lookAt({ kind: 'git', address: gitAddress(from), branch });
    const folder = realPath(from);
    if (isInside(realPath(dirname(this.folder)), folder)) throw new ProblemError('invalid', 'This is a folder of Puffin itself.', 'Choose the folder that you work in.');
    return this.lookAt({ kind: 'folder', address: folder, branch: null });
  }

  async lookAgain(id: string): Promise<PluginProposal> {
    return this.lookAt(this.inUse(id).origin);
  }

  private async lookAt(origin: PluginOrigin): Promise<PluginProposal> {
    const known = this.store.outsidePlugins().find((one) => one.origin.kind === origin.kind && isSamePlace(one.origin, origin));
    const got: PluginFiles & { commit: string | null } =
      origin.kind === 'folder'
        ? { ...(await readFolder(origin.address)), commit: null }
        : await this.fetch({ address: origin.address, branch: origin.branch, commit: known ? this.version(known.id, known.hash)?.commit ?? null : null }, this.folder);
    return this.propose(origin, got);
  }

  /** What these files are, for the user to decide about. `more` are findings of whoever read them. */
  propose(origin: PluginOrigin, got: PluginFiles & { commit: string | null }, more: Finding[] = []): PluginProposal {
    const found = checkPlugin(got, this.reserved);
    const { manifest } = found;
    const findings = [...found.findings, ...more, ...(manifest ? this.notOurs(manifest.id, origin) : [])];
    // Read again: it can have changed while this was coming in.
    const stored = manifest && !findings.some((one) => one.where === '' && one.level === 'error') ? this.stored(manifest.id) : undefined;
    // What was removed is asked in full again.
    const current = stored?.removedOn === null ? this.version(stored.id, stored.hash) : undefined;
    const isSame = current?.hash === found.hash && this.plugins.problemOf(current.pluginId) === null;
    const mayInstall = !isSame && mayLoad({ ...found, findings });
    const shown: PluginProposal = {
      id: randomUUID(), hash: found.hash, origin, commit: got.commit, manifest, findings, before: current?.manifest ?? null, isSame, mayInstall,
      needsYes: manifest !== null && wantsMore(manifest, current?.manifest ?? null),
      files: got.files.size, bytes: bytesOf(got.files),
    };
    this.forgetOld();
    if (mayInstall) {
      this.proposals.set(shown.id, { shown, files: got.files, hash: found.hash, at: Date.now(), against: current?.hash ?? null, isBack: false });
      this.dropMost();
    }
    return shown;
  }

  /** An id belongs to where it came from, or another place could take over what the user agreed to. */
  private notOurs(id: string, origin: PluginOrigin): Finding[] {
    const stored = this.stored(id);
    if (!stored || isSamePlace(stored.origin, origin)) return [];
    const { address } = stored.origin;
    return [{ level: 'error', where: '', message: `You have a plugin “${id}” from ${address}. ${stored.removedOn === null ? 'Remove it' : 'You removed it, and it can still come back. Remove it for good'} before you install one with this id from another place.` }];
  }

  readonly has = (id: string) => this.stored(id) !== undefined;

  /** The version in use, to make another plugin of. */
  async open(id: string) {
    const { hash, origin } = this.inUse(id);
    return { origin, files: (await this.filesOf(id, hash)).files };
  }

  // ---- Changing ----

  install(proposalId: string): Promise<string> {
    return this.one(async () => {
      this.forgetOld();
      const proposal = this.proposals.get(proposalId);
      if (!proposal) throw new ProblemError('too-late', 'It was too long ago that Puffin looked at this plugin. Nothing was installed.', 'Look at it again.');
      const { shown, files, hash, against, isBack } = proposal;
      const { origin, commit } = shown;
      const manifest = shown.manifest!;
      const { id } = manifest;
      const stored = this.stored(id);
      const current = stored?.removedOn === null ? stored.hash : null;
      if (current !== against || this.notOurs(id, origin).length) {
        this.proposals.delete(proposalId);
        throw new ProblemError('too-late', 'This plugin changed while you were deciding. Nothing was installed.', 'Look at it again, to see what is new now.');
      }
      if (isBack) {
        await this.goTo(id, hash);
        this.proposals.delete(proposalId);
        return id;
      }
      await this.write(id, hash, files);
      await this.change(id, () => {
        const order = this.newest(id);
        if (stored && stored.hash !== hash) this.putAway(id, stored.hash);
        this.store.putPluginVersion({ pluginId: id, hash, manifest, commit, installedAt: Date.now(), order: order + 1, data: null });
        this.store.putOutsidePlugin({ id, origin, hash, removedOn: null });
        if (against === null) this.plugins.forgetOff(id);
        for (const old of this.store.pluginVersions(id).slice(MOST_VERSIONS)) this.store.removePluginVersion(id, old.hash);
      });
      this.proposals.delete(proposalId);
      return id;
    });
  }

  /** Goes to a version that Puffin still has. When it may do more than the one in use, nothing changes and the user gets to see what: `install` with that goes there. */
  useVersion(id: string, hash: string): Promise<PluginProposal | null> {
    return this.one(async () => {
      const { hash: current, origin } = this.inUse(id);
      const { manifest, commit } = this.kept(id, hash);
      const before = this.version(id, current)?.manifest ?? null;
      if (hash === current || !wantsMore(manifest, before)) return this.goTo(id, hash).then(() => null);
      const { files, findings } = await this.filesOf(id, hash);
      const shown: PluginProposal = { id: randomUUID(), hash, origin, commit, manifest, findings, before, isSame: false, mayInstall: true, needsYes: true, files: files.size, bytes: bytesOf(files) };
      this.forgetOld();
      this.proposals.set(shown.id, { shown, files, hash, at: Date.now(), against: current, isBack: true });
      this.dropMost();
      return shown;
    });
  }

  private async goTo(id: string, hash: string) {
    const { hash: current } = this.inUse(id);
    if (hash === current) return;
    const version = this.kept(id, hash);
    await this.filesOf(id, hash);
    await this.change(id, () => {
      const order = this.newest(id);
      this.putAway(id, current);
      if (version.data) this.plugins.replaceData(id, version.data);
      this.store.putPluginVersion({ ...version, order: order + 1, data: null });
      this.store.putOutsidePlugin({ ...this.inUse(id), hash });
    });
  }

  /** A font that the theme of this version names, of the one in use or one that the user is looking at. */
  async font(id: string, hash: string, file: string): Promise<string> {
    this.forgetOld();
    const seen = [...this.proposals.values()].find((one) => one.hash === hash && one.shown.manifest?.id === id);
    const isInUse = !seen && this.inUse(id).hash === hash;
    const manifest = seen?.shown.manifest ?? (isInUse ? this.version(id, hash)?.manifest : undefined);
    // Only the name is taken from who asks, and only when the plugin itself has it.
    if (!manifest?.theme?.fonts?.some((one) => one.file === file)) throw new ProblemError('not-found', 'This version of the plugin has no such font.');
    const { files } = seen ?? (await this.filesOf(id, hash));
    return files.get(file)!.toString('base64');
  }

  remove(id: string, isForGood: boolean): Promise<void> {
    return this.one(async () => {
      const stored = this.known(id);
      if (isForGood) return this.end(id);
      if (stored.removedOn !== null) return;
      const { count } = countDays(this.store);
      await this.change(id, () => this.store.putOutsidePlugin({ ...stored, removedOn: count }));
    });
  }

  undoRemove(id: string): Promise<void> {
    return this.one(async () => {
      const stored = this.known(id);
      if (stored.removedOn !== null) await this.change(id, () => this.store.putOutsidePlugin({ ...stored, removedOn: null }));
    });
  }

  /** Deletes what was removed long enough ago. Call it now and then. */
  purge(): Promise<void> {
    this.forgetOld();
    return this.one(async () => {
      for (const one of this.store.outsidePlugins()) if (this.daysLeft(one) === 0) await this.end(one.id);
    });
  }

  private async end(id: string) {
    await this.plugins.dropOutside(id, () => {
      this.store.removeOutsidePlugin(id);
      this.plugins.replaceData(id, []);
      this.plugins.forgetOff(id);
    });
    await this.tidy();
  }

  /** The plugin rests while something of it changes, so that it cannot keep something in between. */
  private async change(id: string, work: () => void) {
    await this.plugins.rest(id);
    try {
      this.store.write(work);
    } finally {
      await this.show(id);
    }
    await this.tidy().catch((error: unknown) => logFault('tidying the folder of plugins', error)); // The next start does it.
  }

  private one<T>(work: () => Promise<T>): Promise<T> {
    const next = this.last.then(work);
    this.last = next.catch(() => {});
    return next;
  }

  // ---- Files ----

  private readonly at = (id: string, hash: string) => join(this.folder, id, hash);

  /** As a whole under its hash, or not at all. */
  private async write(id: string, hash: string, files: Map<string, Buffer>) {
    const place = this.at(id, hash);
    // Kept from before, or of a try that broke off after this.
    const there = await readFolder(place);
    if (!there.fault && hashOf(there.files) === hash) return;
    await mkdir(join(this.folder, id), { recursive: true, mode: 0o700 });
    const making = join(this.folder, id, `.part-${randomUUID()}`);
    try {
      const folders = [...new Set([...files.keys()].map((path) => dirname(join(making, path))))];
      await mkdir(making, { mode: 0o700 });
      for (const one of folders) await mkdir(one, { recursive: true, mode: 0o700 });
      const all = [...files];
      for (let from = 0; from < all.length; from += AT_ONCE) {
        await Promise.all(all.slice(from, from + AT_ONCE).map(async ([path, text]) => {
          await writeFile(join(making, path), text, { flag: 'wx', mode: 0o600 });
          await flush(join(making, path));
        }));
      }
      for (const one of folders) await flush(one);
      // Someone changed what was there, so it is not what the user agreed to.
      await rename(place, join(this.folder, id, `.old-${randomUUID()}`)).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      });
      await rename(making, place);
      await flush(join(this.folder, id));
    } catch (error) {
      await rm(making, { recursive: true, force: true }).catch(() => {}); // The next start does it.
      throw error;
    }
  }

  /** Deletes the files of versions that Puffin does not have any more. Only what has the name of one, or of work that broke off. */
  private async tidy() {
    const keep = new Set(this.store.outsidePlugins().flatMap(({ id }) => this.store.pluginVersions(id).map(({ hash }) => `${id}/${hash}`)));
    for (const id of await readdir(this.folder)) {
      if (PASSING.test(id)) {
        // Of an earlier engine. One of this engine cleans up after itself, and may be at work now.
        if (!this.isStarted) await rm(join(this.folder, id), { recursive: true, force: true });
        continue;
      }
      const names = await readdir(join(this.folder, id)).catch(() => [] as string[]);
      const old = names.filter((name) => PASSING.test(name) || (HASH.test(name) && !keep.has(`${id}/${name}`)));
      for (const name of old) await rm(join(this.folder, id, name), { recursive: true, force: true });
      if (names.length > 0 && old.length === names.length) await rm(join(this.folder, id), { recursive: true, force: true });
    }
    this.isStarted = true;
  }
  private isStarted = false;

  // ---- What there is ----

  private async show(id: string) {
    const stored = this.stored(id);
    const version = stored && this.version(id, stored.hash);
    if (!stored || !version) return;
    // One that a newer Puffin brings itself. Two with one id would share their data.
    if (this.reserved.some((one) => one.id === id)) return logFault(`showing the plugin ${id}`, new Error('Puffin has one with this id'));
    const removed = stored.removedOn === null ? null : { daysLeft: Math.min(KEEP_DAYS, this.daysLeft(stored)!) };
    const versions = this.store.pluginVersions(id).sort((a, b) => Number(b.hash === stored.hash) - Number(a.hash === stored.hash));
    const outside: Outside = {
      origin: stored.origin,
      hash: stored.hash,
      versions: versions.map(({ hash, manifest, commit, installedAt }) => ({ hash, version: manifest.version, commit, installedAt })),
      problem: removed ? null : await this.problemWith(version),
      // The plugins themselves know these.
      stopped: null,
      settings: {},
      keys: {},
      accounts: {},
      tools: {},
      asksFirst: true,
      isDrawnAfar: false,
      isAfarLapsed: false,
      asked: null,
      shown: [],
      removed,
    };
    await this.plugins.putOutside(version.manifest, outside, async () => (await this.filesOf(id, stored.hash)).files);
  }

  /** Of a version that Puffin has, checked again: still what the user agreed to, and good for this Puffin. */
  private async filesOf(id: string, hash: string) {
    const found = await readPlugin(this.at(id, hash), this.reserved);
    const problem = this.problemIn(found, hash);
    if (problem) throw new ProblemError(problem.code, problem.message, 'Repair it on its page.');
    return found;
  }

  private kept(id: string, hash: string): PluginVersion {
    const version = this.version(id, hash);
    if (!version) throw new ProblemError('not-found', 'Puffin does not have this version any more.');
    return version;
  }

  /** Why its files cannot be used. */
  private problemWith = async ({ pluginId, hash }: PluginVersion) => this.problemIn(await readPlugin(this.at(pluginId, hash), this.reserved), hash);

  private problemIn(found: PluginFolder, hash: string): Problem | null {
    if (found.findings.some(({ message }) => message.startsWith(NOT_READ))) return { code: 'no-access', message: 'Puffin could not read its files just now, so it does not run.', fix: 'Start Puffin again. When it stays so, repair it.' };
    if (found.hash !== hash) return { code: 'invalid', message: 'Its files in Puffin’s own folder are not as you agreed to them, so it does not run.', fix: 'Repair it, or go to another version.' };
    const wrong = found.findings.find(({ level }) => level === 'error');
    if (wrong) return { code: 'invalid', message: `It does not work with this version of Puffin. ${wrong.where && `${wrong.where}: `}${wrong.message}`, fix: 'Look for an update.' };
    return null;
  }

  /** Like what Accept replaced: the day on which it was removed counts too, but was not a whole one. */
  private daysLeft({ removedOn }: OutsidePlugin): number | null {
    return removedOn === null ? null : Math.max(0, KEEP_DAYS + 1 - (countDays(this.store).count - removedOn));
  }

  private putAway(id: string, hash: string) {
    const version = this.version(id, hash);
    if (version) this.store.putPluginVersion({ ...version, data: this.plugins.dataOf(id) });
  }

  private readonly newest = (id: string) => Math.max(0, ...this.store.pluginVersions(id).map(({ order }) => order));
  private readonly stored = (id: string) => this.store.outsidePlugins().find((one) => one.id === id);
  private readonly version = (id: string, hash: string) => this.store.pluginVersions(id).find((one) => one.hash === hash);

  private known(id: string): OutsidePlugin {
    const stored = this.stored(id);
    if (!stored) throw new ProblemError('not-found', this.reserved.some((one) => one.id === id) ? 'This comes with Puffin. You can turn it off.' : `There is no plugin “${id}”.`);
    return stored;
  }

  private inUse(id: string): OutsidePlugin {
    const stored = this.known(id);
    if (stored.removedOn !== null) throw new ProblemError('plugin-off', 'You removed this plugin.', 'Bring it back first.');
    return stored;
  }

  private dropMost() {
    while (this.proposals.size > MOST_PROPOSALS) this.proposals.delete([...this.proposals.keys()][0]!);
  }

  private forgetOld() {
    for (const [id, { at }] of this.proposals) if (Date.now() - at > KEEP_PROPOSAL) this.proposals.delete(id);
  }
}

const bytesOf = (files: Map<string, Buffer>) => [...files.values()].reduce((sum, { length }) => sum + length, 0);
const isSamePlace = (one: PluginOrigin, other: PluginOrigin) => one.kind === other.kind && (one.kind === 'folder' ? one.address === other.address : isSameAddress(one.address, other.address));
