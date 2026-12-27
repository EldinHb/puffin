import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { PluginKey, ProblemError, type GivenKey, type Manifest, type PluginOrigin, type ServiceKey, visible } from '../protocol/index.ts';
import { logFault } from './log.ts';
import type { SentKey } from './plugin-net.ts';

// The keys that the user gave for plugins. In the file they are encrypted, and only the app can open them, because the
// system gives that to no other program. Here they are in memory, for as long as this engine runs.

const Kept = z.object({ pluginId: z.string(), keyId: z.string(), binding: z.string(), sealed: z.string(), savedAt: z.number(), usedAt: z.number().nullable(), isRefused: z.boolean() });
type Kept = z.infer<typeof Kept>;
/** What is encrypted. It says itself what it is for, so that nobody can move it to another plugin or site. */
const Opened = z.object({ binding: z.string(), key: PluginKey });

/** The app opens them right after it connected, in milliseconds. */
const LONGEST_WAIT = 5000;

/** It is said to the minute. */
const A_MINUTE = 60_000;

/** What a key is given for. With any other plugin, place, site or way, it is another key. */
export const bindingOf = (pluginId: string, { kind, address }: PluginOrigin, { id, host, header, prefix, query }: ServiceKey) =>
  JSON.stringify([pluginId, kind, address, id, `https://${host}`, header === undefined ? ['query', query] : ['header', header.toLowerCase(), prefix]]);

export class PluginKeys {
  private all: Kept[];
  /** By plugin and key. Null when the app could not open it. */
  private readonly opened = new Map<string, string | null>();
  private readonly onOpened = new Set<() => void>();
  /** Something that the page of this plugin shows is different. */
  onUsed: (pluginId: string) => void = () => {};

  constructor(private readonly path: string) {
    this.all = read(path);
  }

  states(pluginId: string): Record<string, GivenKey> {
    return Object.fromEntries(this.all.filter((one) => one.pluginId === pluginId).map((one) => {
      const key = this.opened.get(nameOf(one));
      return [one.keyId, { state: key === undefined ? 'locked' : key === null ? 'lost' : 'there', savedAt: one.savedAt, usedAt: one.usedAt, isRefused: one.isRefused }];
    }));
  }

  put(pluginId: string, keyId: string, binding: string, { key, sealed }: { key: string; sealed: string }) {
    const one: Kept = { pluginId, keyId, binding, sealed, savedAt: Date.now(), usedAt: null, isRefused: false };
    this.write([...this.all.filter((other) => nameOf(other) !== nameOf(one)), one]);
    this.opened.set(nameOf(one), key);
  }

  remove(pluginId: string, keyId: string) {
    this.keep((one) => one.pluginId !== pluginId || one.keyId !== keyId);
  }

  /** Deletes what this plugin has no use for any more: all of them when it is gone, or one that would go elsewhere now. */
  settle(pluginId: string, bindings: string[]) {
    this.keep((one) => one.pluginId !== pluginId || bindings.includes(one.binding));
  }

  /** Those of plugins that are not there any more, such as after a start with a new database. */
  keepOnly(pluginIds: string[]) {
    this.keep(({ pluginId }) => pluginIds.includes(pluginId));
  }

  /** For the app. Also those that it could not open before. */
  closed = () => this.all.filter((one) => typeof this.opened.get(nameOf(one)) !== 'string').map(({ pluginId, keyId, sealed }) => ({ pluginId, keyId, sealed }));

  /** What the app made of them. Returns the plugins for which something changed. */
  open(given: { pluginId: string; keyId: string; sealed: string; text: string | null }[]): string[] {
    const changed = new Set<string>();
    for (const { sealed, text, ...which } of given) {
      const one = this.all.find((other) => nameOf(other) === nameOf(which) && other.sealed === sealed);
      if (!one) continue; // The user gave another one meanwhile.
      const what = text === null ? null : Opened.safeParse(json(text)).data;
      changed.add(one.pluginId);
      if (what === null) this.opened.set(nameOf(one), null);
      else if (what?.binding === one.binding) this.opened.set(nameOf(one), what.key);
      else this.remove(one.pluginId, one.keyId); // Somebody changed the file.
    }
    for (const go of [...this.onOpened]) go();
    return [...changed];
  }

  /** The key that a plugin named, with its site. Refuses when the user did not give it. */
  async toSend(pluginId: string, { name, keys }: Manifest, id: string, stopped: AbortSignal): Promise<SentKey> {
    const wanted = keys.find((one) => one.id === id);
    if (!wanted) throw new ProblemError('no-access', `${name} did not ask for a key “${visible(id).slice(0, 40)}”.`, 'Its author can name it in “keys” of plugin.json, and then you decide.');
    const { host, header, prefix, query } = wanted;
    const state = () => this.states(pluginId)[id]?.state;
    if (state() === 'locked') await this.nextOpening(stopped);
    const value = this.opened.get(nameOf({ pluginId, keyId: id }));
    if (value) return header === undefined ? { host, query: query!, value } : { host, header: header.toLowerCase(), prefix, value };
    if (state() === undefined) throw new ProblemError('no-key', `${name} needs your key for ${host}.`, `Enter it on the page of ${name}, under Plugins.`);
    if (state() === 'lost') throw new ProblemError('no-key', `The keychain of this Mac did not open, so Puffin does not have your key for ${host}.`, `Open Puffin again, or enter the key again on the page of ${name}, under Plugins.`);
    throw new ProblemError('busy', `Puffin is still opening your key for ${host}.`, 'Try again in a moment.');
  }

  /** Those of one plugin, to take them out of what it gets. */
  of = (pluginId: string) => this.all.flatMap((one) => (one.pluginId === pluginId ? (this.opened.get(nameOf(one)) ?? []) : []));

  /** What a service made of it. Only 401 says that the key itself is wrong: with 403 it can be good, and not for this. */
  used(pluginId: string, keyId: string, key: string, status: number) {
    const one = this.all.find((other) => nameOf(other) === nameOf({ pluginId, keyId }));
    const isRefused = status === 401;
    if (!one || this.opened.get(nameOf(one)) !== key) return; // Another one took its place meanwhile.
    if (one.isRefused === isRefused && one.usedAt !== null && Date.now() - one.usedAt < A_MINUTE) return;
    this.write(this.all.map((other) => (other === one ? { ...one, usedAt: Date.now(), isRefused } : other)));
    this.onUsed(pluginId);
  }

  private nextOpening(stopped: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.onOpened.delete(done);
        stopped.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, LONGEST_WAIT);
      this.onOpened.add(done);
      stopped.addEventListener('abort', done, { once: true });
    });
  }

  private keep(stays: (one: Kept) => boolean) {
    const left = this.all.filter(stays);
    if (left.length === this.all.length) return;
    this.write(left);
    for (const name of [...this.opened.keys()]) if (!left.some((one) => nameOf(one) === name)) this.opened.delete(name);
  }

  /** As a whole, or not at all. */
  private write(all: Kept[]) {
    const part = `${this.path}.part`;
    writeFileSync(part, JSON.stringify(all), { mode: 0o600, flush: true });
    renameSync(part, this.path);
    this.all = all;
  }
}

/** Neither can have a space. */
const nameOf = ({ pluginId, keyId }: { pluginId: string; keyId: string }) => `${pluginId} ${keyId}`;

function read(path: string): Kept[] {
  try {
    return z.array(Kept).parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logFault('reading the keys of plugins', error);
    return [];
  }
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
