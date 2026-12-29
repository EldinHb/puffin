import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { Contract } from '../plugin-api/index.ts';
import { askedBy, CORE, fieldValues, previewId, ProblemError, StudioJob, type Finding, type From, type Manifest, type StudioDid, type StudioPreview } from '../protocol/index.ts';
import { hashOf, type PluginFiles } from '../system/plugin-files.ts';
import { logFault } from './log.ts';
import { boundsOf, PluginCodes, type Bounds } from './plugin-code.ts';
import type { Watches } from './plugins.ts';
import type { Store } from './store.ts';
import { offered } from './studio-docs.ts';

// The preview of a plugin that is being made. The user agreed to nothing yet, so nothing in here can reach a file, a
// chat or a site: every answer comes from `example.json` in the folder of the plugin, and what it keeps is gone after it.
// Questions of a preview come here and never to the real ones. For the real thing the user installs it, and can go back.

export const EXAMPLE = 'example.json';
/** How often it looks at the files, in milliseconds, and how much of the time at most. */
const LOOK = 700;
const PART = 20;
/** The one before stays, because its panel is still on the screen while the next one loads. */
const MOST_VERSIONS = 2;
const LONGEST_TRY = 20_000;

const Example = z.strictObject({
  answers: z.array(z.strictObject({ ask: z.string(), /** Only for questions with these in them. */ params: z.record(z.string(), z.unknown()).default({}), gives: z.unknown() })).default([]),
});
type Answer = z.infer<typeof Example>['answers'][number];

interface Version {
  hash: string;
  manifest: Manifest;
  files: Map<string, Buffer>;
  answers: Answer[];
}

interface Preview {
  versions: Version[];
  kept: Map<string, unknown>;
  followers: Set<(value: StudioPreview) => void>;
  shown: StudioPreview;
  /** Of the files at the last look, to know that nobody is still writing. */
  last: string;
  clock: NodeJS.Timeout | undefined;
  /** One look after another. */
  looking: Promise<unknown>;
  /** What went wrong while the code of the version that is shown ran. */
  fault: Finding | null;
}

export interface AroundPreviews {
  /** The files in the copy of this chat, and what is wrong with them. */
  read(chatId: string): Promise<{ got: PluginFiles; manifest: Manifest | null; findings: Finding[] }>;
  contracts: Record<string, Contract>;
}

/** What is wrong with the made-up answers. */
export function checkExample(files: Map<string, Buffer>, contracts: Record<string, Contract>): Finding[] {
  if (!files.has(EXAMPLE)) return [];
  const wrong = (message: string): Finding => ({ level: 'warning', where: EXAMPLE, message });
  let answers: Answer[];
  try {
    answers = answersOf(files);
  } catch (error) {
    return [wrong((error as Error).message)];
  }
  const all = offered(contracts);
  return answers.flatMap(({ ask, gives }, index) => {
    const one = all.find(({ key }) => key === ask);
    if (!one) return [wrong(`answers.${index}: there is no “${ask.slice(0, 60)}” for plugins.`)];
    const fits = one.gives.safeParse(gives);
    return fits.success ? [] : [wrong(`answers.${index}: this is no answer of ${ask}. ${inShort(fits.error)}`)];
  });
}

const inShort = ({ issues }: z.ZodError) => issues.slice(0, 3).map(({ path, message }) => `${path.join('.') || 'gives'}: ${message}`).join('; ');

function answersOf(files: Map<string, Buffer>): Answer[] {
  const text = files.get(EXAMPLE);
  if (!text) return [];
  let data: unknown;
  try {
    data = JSON.parse(text.toString());
  } catch {
    throw new Error('This is not JSON.');
  }
  const checked = Example.safeParse(data);
  if (!checked.success) throw new Error(`This has to be { "answers": [{ "ask": "git.log", "params": { … }, "gives": … }] }. ${inShort(checked.error)}`);
  return checked.data.answers;
}

const no = (message: string, fix: string | null = null) => new ProblemError('no-access', message, fix ?? undefined);

export class Previews {
  private readonly open = new Map<string, Preview>();
  private readonly codes: PluginCodes;
  /** The app, which has the screens. */
  private app: ((job: StudioJob) => void) | null = null;
  private readonly trying = new Map<string, (did: StudioDid) => void>();

  constructor(
    store: Store,
    /** Where the app reads the files of its panels. Only of Puffin. */
    private readonly folder: string,
    private readonly around: AroundPreviews,
  ) {
    this.codes = new PluginCodes(store, {
      // Without slots, so that nothing starts it but the preview itself.
      plugins: () => [...this.open].flatMap(([chatId, { versions }]) => versions.map(({ manifest, hash }) => ({ manifest: { ...manifest, id: previewId(chatId), slots: [] }, hash }))),
      files: (id, hash) => Promise.resolve(this.versionOf({ pluginId: id, hash }).version.files),
      call: (from, id, name, params, bounds) => this.call(id, name, params, from, true, bounds),
      watch: (from, watches, watchId, { pluginId, topic, params }, send) => {
        this.watch(watches, watchId, { pluginId, topic, params, from }, send);
        return Promise.resolve();
      },
      failed: (id, hash, message) => {
        const known = [...this.open].find(([chatId]) => previewId(chatId) === id)?.[1];
        if (known?.shown.hash === hash) {
          known.fault = { level: 'warning', where: known.shown.manifest?.code ?? '', message };
          this.show(known, { ...known.shown, findings: [...known.shown.findings.filter((one) => one.message !== message), known.fault] });
        }
        return Promise.resolve();
      },
      changed: () => {},
    });
  }

  /** Of an earlier engine. */
  start = () => rm(this.folder, { recursive: true, force: true });

  async close() {
    for (const chatId of [...this.open.keys()]) this.end(chatId);
    await this.codes.close();
  }

  // ---- What the window follows ----

  /** Again at every saved change that can be shown, and at every new fault. */
  follow(chatId: string, send: (value: StudioPreview) => void): () => void {
    const one = this.begin(chatId);
    one.followers.add(send);
    if (one.last) send(one.shown);
    return () => {
      one.followers.delete(send);
      if (!one.followers.size && this.open.get(chatId) === one) this.end(chatId);
    };
  }

  private begin(chatId: string): Preview {
    const known = this.open.get(chatId);
    if (known) return known;
    const one: Preview = { versions: [], kept: new Map(), followers: new Set(), shown: { pluginId: previewId(chatId), hash: null, manifest: null, findings: [] }, last: '', clock: undefined, looking: Promise.resolve(), fault: null };
    this.open.set(chatId, one);
    const look = async () => {
      const began = Date.now();
      await this.look(chatId, one).catch((error: unknown) => logFault('looking at a preview', error));
      if (this.open.get(chatId) === one) one.clock = setTimeout(() => void look(), Math.max(LOOK, PART * (Date.now() - began))).unref();
    };
    void look();
    return one;
  }

  private end(chatId: string) {
    const one = this.open.get(chatId);
    if (!one) return;
    this.open.delete(chatId);
    clearTimeout(one.clock);
    this.app?.({ do: 'close', id: randomUUID(), chatId });
    void this.codes.stop(previewId(chatId)).then(() => rm(join(this.folder, previewId(chatId)), { recursive: true, force: true })).catch((error: unknown) => logFault('ending a preview', error));
  }

  private show(one: Preview, shown: StudioPreview) {
    if (JSON.stringify(shown) === JSON.stringify(one.shown)) return;
    one.shown = shown;
    for (const send of one.followers) send(shown);
  }

  private look(chatId: string, one: Preview, isNow = false): Promise<void> {
    const next = one.looking.then(() => this.lookOnce(chatId, one, isNow));
    one.looking = next.catch(() => {});
    return next;
  }

  private async lookOnce(chatId: string, one: Preview, isNow: boolean) {
    const { got, manifest, findings } = await this.around.read(chatId);
    const hash = hashOf(got.files);
    const isStill = isNow || hash === one.last || one.last === '';
    one.last = hash;
    if (!isStill) return;
    // The last good one stays, with what is wrong now.
    if (!manifest || got.fault || findings.some(({ level }) => level === 'error')) return this.show(one, { ...one.shown, findings });
    let answers: Answer[] = [];
    try {
      answers = answersOf(got.files);
    } catch {
      // Its fault is in `findings`.
    }
    if (one.shown.hash === hash) return this.show(one, { ...one.shown, findings: one.fault ? [...findings, one.fault] : findings });
    await this.write(chatId, hash, got.files);
    if (this.open.get(chatId) !== one) return;
    const old = one.versions.filter((other) => other.hash !== hash);
    one.versions = [{ hash, manifest, files: got.files, answers }, ...old].slice(0, MOST_VERSIONS);
    await this.codes.stop(previewId(chatId)); // The new code begins with the next question.
    for (const { hash: gone } of old.slice(MOST_VERSIONS - 1)) await rm(join(this.folder, previewId(chatId), gone), { recursive: true, force: true });
    one.fault = null;
    this.show(one, { ...one.shown, hash, manifest, findings });
  }

  private async write(chatId: string, hash: string, files: Map<string, Buffer>) {
    const top = join(this.folder, previewId(chatId));
    const making = join(top, `.part-${randomUUID()}`);
    await mkdir(making, { recursive: true, mode: 0o700 });
    for (const [path, text] of files) {
      await mkdir(dirname(join(making, path)), { recursive: true, mode: 0o700 });
      await writeFile(join(making, path), text, { mode: 0o600 });
    }
    await rm(join(top, hash), { recursive: true, force: true });
    await rename(making, join(top, hash));
  }

  /** A font of its theme, in base64. */
  font(pluginId: string, hash: string, file: string): string {
    const { version } = this.versionOf({ pluginId, hash });
    if (!version.manifest.theme?.fonts?.some((one) => one.file === file)) throw new ProblemError('not-found', 'This version of the plugin has no such font.');
    return version.files.get(file)!.toString('base64');
  }

  // ---- What a preview asks ----

  private versionOf({ pluginId, hash }: Pick<From, 'pluginId' | 'hash'>): { preview: Preview; version: Version } {
    const preview = [...this.open].find(([chatId]) => previewId(chatId) === pluginId)?.[1];
    const version = preview?.versions.find((one) => one.hash === hash);
    if (!preview || !version) throw new ProblemError('plugin-off', 'This preview is not there any more.', 'Open it again.');
    return { preview, version };
  }

  async call(id: string, name: string, params: unknown, from: From, isCode = false, bounds: Bounds = null): Promise<unknown> {
    const { preview, version } = this.versionOf(from);
    const { manifest } = version;
    if (id === manifest.id && !isCode) return this.codes.do(from, name, params);
    const { one, given } = this.asked(version, `${id}.${name}`, 'call', params);
    if (bounds !== null && bounds !== 'reads' && !(id === CORE && name === 'fetch')) throw no('A tool that only fetches cannot do this.');
    if (bounds === 'reads' && (id === CORE ? !['about', 'kept', 'messages'].includes(name) : !one.permission?.endsWith(':read'))) throw no('A tool that only reads cannot do this.');
    if (id === CORE) {
      if (name === 'about') return { project: PROJECT, chatId: null, places: PLACES, about: null, text: null };
      const { key, value } = given as { key: string; value: unknown };
      if (name === 'kept') return { value: preview.kept.get(key) ?? null };
      if (name === 'keep') {
        if (value === null || value === undefined) preview.kept.delete(key);
        else preview.kept.set(key, value);
        return {};
      }
      if (['copy', 'draft', 'notify', 'show'].includes(name)) return {}; // Nothing of it happens in a preview.
      if (name === 'ask' && isCode) throw no('Only a panel can ask an agent, while the user is in it.');
      if (name === 'fetch') this.mayFetch(manifest, given as { url: string; key: string | null; account: string | null }, bounds);
      if (name === 'run' && !askedBy(manifest.permissions).get('commands')?.has((given as { command: string }).command)) throw no('This command is not in plugin.json.', 'Name it in "permissions", exactly as it is run.');
    }
    return this.madeUp(version, `${id}.${name}`, given, one.gives);
  }

  /** What would be refused after installing too. No key or account goes along here. */
  private mayFetch({ permissions, keys, accounts }: Manifest, { url, key, account }: { url: string; key: string | null; account: string | null }, bounds: Bounds) {
    if (bounds !== null && bounds !== 'reads' && (account ?? key) !== bounds.fetches) throw no(`This tool says in plugin.json that it only fetches with “${bounds.fetches}”.`);
    const known = account !== null ? accounts.find(({ id }) => id === account)?.hosts : key !== null ? keys.filter(({ id }) => id === key).map(({ host }) => host) : undefined;
    if ((account ?? key) !== null && !known?.length) throw no(`There is no ${account !== null ? `account “${account}”` : `key “${key}”`} in plugin.json.`);
    const host = key !== null ? known![0]! : hostOf(url);
    if (known && !known.includes(host)) throw no(`The account “${account}” is not for ${host || 'this address'}.`, 'With an account “url” is a whole address on one of its “hosts”.');
    if (!askedBy(permissions).get('network')?.has(host)) throw no('This site is not in plugin.json.', 'Name it in "permissions".');
  }

  watch(watches: Watches, watchId: string, { pluginId, topic, params, from }: { pluginId: string; topic: string; params: unknown; from: From }, send: (value: unknown) => void) {
    const { version } = this.versionOf(from);
    if (watches.has(watchId)) throw new ProblemError('invalid', 'This is followed already.');
    const key = `${pluginId}.${topic}`;
    const { one, given } = this.asked(version, key, 'watch', params);
    const value = key === `${CORE}.settings` ? { values: fieldValues(version.manifest.settings, {}) } : this.madeUp(version, key, given, one.gives);
    watches.set(watchId, () => watches.delete(watchId));
    send(value);
  }

  /** The same rights and shapes count as after installing, so that what is missing shows up here. */
  private asked({ manifest }: Version, key: string, way: 'call' | 'watch', params: unknown) {
    const one = offered(this.around.contracts).find((other) => other.key === key && other.way === way);
    if (!one) throw new ProblemError('invalid', `There is no “${key}” for a plugin.`, 'Its author has to repair this.');
    if (one.permission && !askedBy(manifest.permissions).has(one.permission as never)) throw no(`${manifest.name} did not ask for the right “${one.permission}”.`, 'Name it in "permissions" of plugin.json.');
    const given = one.params.safeParse(params ?? {});
    if (!given.success) throw new ProblemError('invalid', `“${key}” cannot take this. ${inShort(given.error)}`);
    return { one, given: given.data };
  }

  private madeUp({ answers }: Version, key: string, given: unknown, shape: z.ZodType): unknown {
    const found = answers.find(({ ask, params }) => ask === key && isPartOf(params, given));
    if (!found && answers.some(({ ask }) => ask === key)) throw new ProblemError('not-found', `No made-up answer for “${key}” has “params” that fit. It was asked with ${JSON.stringify(given).slice(0, 300)}.`, `Leave “params” out in ${EXAMPLE}, or give those that are asked.`);
    if (!found) throw new ProblemError('not-found', `There is no made-up answer for “${key}”.`, `Add one to ${EXAMPLE}. After installing, the real answer comes.`);
    const value = shape.safeParse(found.gives);
    if (!value.success) throw new ProblemError('invalid', `The made-up answer for “${key}” in ${EXAMPLE} is not as a real one. ${inShort(value.error)}`);
    return value.data;
  }

  // ---- The hand of the agent ----

  /** The app says what it did. */
  followJobs(send: (job: StudioJob) => void): () => void {
    this.app = send;
    return () => {
      if (this.app === send) this.app = null;
    };
  }

  did(id: string, did: StudioDid) {
    this.trying.get(id)?.(did);
  }

  /** Looks at a panel of the files as they are now, or does something in the one that it looked at. It has a page of its own, and not the one of the user. */
  async try(chatId: string, job: Pick<Extract<StudioJob, { do: 'theme' }>, 'do' | 'theme' | 'fonts'> | { do: 'open'; file: string } | { do: 'look' | 'picture' } | { do: 'click'; number: number } | { do: 'type'; number: number; text: string }, signal: AbortSignal): Promise<StudioDid> {
    const { hash } = await this.now(chatId);
    const { app } = this;
    if (!app) throw new ProblemError('offline', 'No window of Puffin is open, so there is no preview.');
    const id = randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<StudioDid>();
    this.trying.set(id, resolve);
    const stop = () => reject(new Error('The turn was stopped.'));
    signal.addEventListener('abort', stop, { once: true });
    const late = setTimeout(() => reject(new ProblemError('command-failed', 'The preview did not answer in time.')), LONGEST_TRY);
    try {
      app({ ...job, id, chatId, pluginId: previewId(chatId), hash });
      return await promise;
    } finally {
      clearTimeout(late);
      signal.removeEventListener('abort', stop);
      this.trying.delete(id);
    }
  }

  /** A picture of pieces of Puffin in its theme. */
  async tryTheme(chatId: string, signal: AbortSignal): Promise<StudioDid | null> {
    const { manifest, files } = await this.now(chatId);
    const { theme } = manifest;
    if (!theme) return null;
    return this.try(chatId, { do: 'theme', theme, fonts: (theme.fonts ?? []).map(({ name, file }) => ({ name, data: files.get(file)!.toString('base64') })) }, signal);
  }

  /** Has its code do a command or a tool, with made-up places. */
  async tryCode(chatId: string, name: string, input: unknown): Promise<unknown> {
    const { hash, manifest } = await this.now(chatId);
    const tool = manifest.agent?.tools.find((one) => one.name === name);
    if (!tool && !manifest.commands.some(({ id, runs }) => id === name && runs)) throw new ProblemError('invalid', `plugin.json names no tool and no command with "runs" that is called “${name}”.`);
    return this.codes.do({ pluginId: previewId(chatId), hash, projectId: null, chatId: null }, name, tool ? { input, chatId: 'example', places: PLACES.map(({ place }) => place) } : { chatId: null }, tool ? boundsOf(tool) : null);
  }

  private async now(chatId: string): Promise<Version> {
    const one = this.begin(chatId);
    await this.look(chatId, one, true);
    const errors = one.shown.findings.filter(({ level }) => level === 'error');
    if (errors.length || !one.versions[0]) throw new ProblemError('invalid', `The preview cannot show it as it is now. ${errors.map(({ where, message }) => `${where}: ${message}`).join(' ')}`, 'Repair this first. studio_check says all that is wrong.');
    return one.versions[0];
  }

  /** The turn is over. */
  leave(chatId: string) {
    const one = this.open.get(chatId);
    this.app?.({ do: 'close', id: randomUUID(), chatId });
    if (one && !one.followers.size) this.end(chatId);
  }
}

const PROJECT = { id: 'example', name: 'Example' };
const PLACES = [{ place: { kind: 'own' as const, repositoryId: 'example' }, name: 'example', mayChange: true }];
const hostOf = (url: string) => (URL.canParse(url) && new URL(url).protocol === 'https:' ? new URL(url).host : '');

/** Whether all that is named in `part` is in `whole` too. */
function isPartOf(part: unknown, whole: unknown): boolean {
  if (typeof part !== 'object' || part === null) return Object.is(part, whole);
  if (typeof whole !== 'object' || whole === null) return false;
  return Object.entries(part).every(([name, value]) => Object.hasOwn(whole, name) && isPartOf(value, (whole as Record<string, unknown>)[name]));
}
