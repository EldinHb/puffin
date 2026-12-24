import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync } from 'node:fs';
import { access, constants, copyFile, link, lstat, mkdir, open, readdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { EngineHalf, Host } from '../../plugin-api/index.ts';
import { ProblemError, type Place } from '../../protocol/index.ts';
import { inWords, isMissing, locate, locateContent } from '../paths.ts';
import { oneAtATime, PASSING } from '../watched.ts';
import { files as contract, manifest, type Entry, type FileText } from './contract.ts';
import { bestOf } from './find.ts';
import { isIgnored, Shown } from './shown.ts';
import { decode, encode, withEndsOf, withPlainEnds } from './text.ts';

/** In bytes. An editor becomes slow with more. */
const LARGEST = 5 * 1024 * 1024;
const KEEP_TIME = 14 * 24 * 60 * 60 * 1000;

const versionOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** What was removed, under `removed:<undo>`. */
interface Removed {
  place: Place;
  path: string;
  /** Where it is now. */
  kept: string;
  at: number;
}

export const filesPlugin = {
  manifest,
  contract,
  start(host: Host): EngineHalf<typeof contract> {
    const shown = new Map<string, Shown>();

    for (const { key, value } of host.store.list('removed:')) if ((value as Removed).at < Date.now() - KEEP_TIME) host.store.write({ [key]: undefined });

    /** Follows a place, with what to send for it. It is sent again when it is different. */
    async function follow<T>(place: Place, about: string, value: (one: Shown) => Promise<T>, concerns: (path: string) => boolean, send: (value: T) => void, refuse: (error: unknown) => void) {
      const key = JSON.stringify(place);
      const one = shown.get(key) ?? new Shown(host, place);
      const isNew = !shown.has(key);
      shown.set(key, one);
      let last = '';
      const tell = async () => {
        const now = await value(one).catch((error: unknown) => {
          throw inWords(error, about);
        });
        const text = JSON.stringify(now);
        if (text !== last && one.followers.has(follower)) send(now);
        last = text;
      };
      const again = oneAtATime(tell, refuse);
      const follower = { changed: (paths: string[]) => void ((!paths.length || paths.some(concerns)) && again()), marked: again, refuse };
      one.followers.add(follower);
      const stop = () => {
        one.followers.delete(follower);
        if (one.followers.size || shown.get(key) !== one) return;
        shown.delete(key);
        one.end();
      };
      try {
        if (isNew) opening.set(one, one.open());
        await opening.get(one);
        await one.ready;
        await tell();
      } catch (error) {
        stop();
        throw error;
      }
      return stop;
    }
    const opening = new WeakMap<Shown, Promise<void>>();

    /** Changes something in the user's own folder, after everything else that changes there. */
    async function change<T>(place: Place, path: string, work: (folder: string) => Promise<T>): Promise<T> {
      if (place.kind === 'copy') throw new ProblemError('no-access', 'These are the files of the chat. Only its agent changes them.', 'Ask it in the chat, or open the file in your own folder.');
      return host.inTurn(place.repositoryId, async () => work((await host.folderOf(place)).folder)).catch((error: unknown) => {
        throw inWords(error, path);
      });
    }

    return {
      calls: {
        find: async ({ place, text }) => {
          const { folder } = await host.folderOf(place);
          return { paths: bestOf(await namesIn(host, folder), text, (path) => existsSync(join(folder, path))) };
        },
        write: ({ place, path, text, version }) => change(place, path, async (folder) => {
          if (version === null) return { version: await makeFile((await locate(folder, path)).full, Buffer.from(text)) };
          const { full } = await locateContent(folder, path).catch((error: unknown) => {
            throw isMissing(error) ? changed(path) : error;
          });
          return { version: await replaceFile(full, path, text, version) };
        }),
        makeFolder: ({ place, path }) => change(place, path, async (folder) => {
          await mkdir((await locate(folder, path)).full);
          return {};
        }),
        move: ({ place, path, to }) => change(place, path, async (folder) => {
          const from = await locate(folder, path);
          const there = await locate(folder, to).catch((error: unknown) => {
            throw inWords(error, to);
          });
          moveNew(from.full, there.full, to);
          return {};
        }),
        remove: ({ place, path }) => change(place, path, async (folder) => {
          const kept = await host.takeAway(folder, (await locate(folder, path)).path);
          const undo = randomUUID();
          host.store.write({ [`removed:${undo}`]: { place, path, kept, at: Date.now() } satisfies Removed });
          return { undo };
        }),
        bringBack: ({ undo }) => {
          const key = `removed:${undo}`;
          const one = host.store.get(key) as Removed | undefined;
          const tooLate = new ProblemError('too-late', 'Puffin does not have this any more.');
          if (!one) throw tooLate;
          return change(one.place, one.path, async (folder) => {
            if (!lstatSync(one.kept, { throwIfNoEntry: false })) throw tooLate;
            // The folder that it was in can be gone too.
            const names = one.path.split('/');
            for (let count = 1; count < names.length; count++) {
              const { full } = await locate(folder, names.slice(0, count).join('/'));
              if (!existsSync(full)) await mkdir(full);
            }
            moveNew(one.kept, (await locate(folder, one.path)).full, one.path);
            host.store.write({ [key]: undefined });
            return {};
          });
        },
      },
      topics: {
        folder: ({ place, path }, send, refuse) => follow(place, path || 'This folder', (one) => entriesOf(one, path), (changed) => parentOf(changed) === path || path === changed || path.startsWith(`${changed}/`), send, refuse),
        file: ({ place, path }, send, refuse) => follow(place, path, textReader(path), () => true, send, refuse),
      },
      stop() {
        for (const one of shown.values()) one.end();
        shown.clear();
      },
    };
  },
};

const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const changed = (path: string) => new ProblemError('file-changed', `${path} changed on the disk while you were working on it.`, 'Choose which of the two stays.');

async function entriesOf({ folder, marks }: Shown, path: string): Promise<{ entries: Entry[] }> {
  const all = await locateContent(folder, path).then(({ full }) => readdir(full, { withFileTypes: true })).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw error;
  });
  const entries = all.flatMap((one): Entry[] => {
    if (one.name.toLowerCase() === '.git' || one.name.startsWith(PASSING)) return [];
    const inside = path ? `${path}/${one.name}` : one.name;
    return [{ name: one.name, kind: one.isDirectory() ? 'folder' : one.isSymbolicLink() ? 'link' : 'file', isIgnored: isIgnored(marks, inside), change: marks.changes.get(inside) ?? null }];
  });
  return { entries: entries.sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || order.compare(a.name, b.name)) };
}
const order = new Intl.Collator(undefined, { numeric: true });

/** Something changes all the time in a busy folder, so it only reads the file again when that is another one. */
function textReader(path: string) {
  let seen = '';
  let last: FileText | null = null;
  return async (one: Shown): Promise<FileText | null> => {
    const now = await locateContent(one.folder, path).then(async ({ full }) => {
      const { dev, ino, size, mtimeNs, ctimeNs } = await stat(full, { bigint: true });
      return [full, dev, ino, size, mtimeNs, ctimeNs].join(' ');
    }).catch(() => '');
    if (now === '' || now !== seen) last = await textOf(one, path);
    seen = now;
    return last;
  };
}

async function textOf({ folder, canWrite }: Shown, path: string): Promise<FileText | null> {
  try {
    const { full } = await locateContent(folder, path);
    const about = await stat(full);
    if (!about.isFile()) return null;
    const mayWrite = canWrite && (await access(full, constants.W_OK).then(() => true, () => false));
    if (about.size > LARGEST) return { text: null, omitted: 'too-large', version: `${about.size} ${about.mtimeMs}`, canWrite: false };
    const bytes = await readFile(full);
    const read = decode(bytes);
    return { text: read && withPlainEnds(read.text), omitted: read ? null : 'binary', version: versionOf(bytes), canWrite: mayWrite && !!read };
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** Without asking twice, so that between looking and moving nothing of Puffin can come in between. */
function moveNew(from: string, to: string, name: string) {
  const [old, there] = [from, to].map((one) => lstatSync(one, { throwIfNoEntry: false }));
  // On this disk "Readme" and "README" are one file, and then this only changes its name.
  const isSame = old && there && old.ino === there.ino && old.dev === there.dev && from.toLowerCase() === to.toLowerCase();
  if (there && !isSame) throw new ProblemError('invalid', `${name} is there already.`, 'Choose another name.');
  renameSync(from, to);
}

/** Writes beside it first, so that the file is there as a whole or not at all. */
async function beside<T>(full: string, bytes: Buffer, from: string | null, work: (passing: string) => T | Promise<T>): Promise<T> {
  const folder = dirname(full);
  // A crash halfway can have left one.
  for (const name of await readdir(folder)) {
    if (name.startsWith(PASSING) && (await lstat(join(folder, name))).mtimeMs < Date.now() - 60_000) await rm(join(folder, name), { force: true });
  }
  const passing = join(folder, `${PASSING}${randomUUID().slice(0, 8)}`);
  try {
    // A copy has the rights of the old one, and what macOS keeps with it, such as tags.
    if (from) await copyFile(from, passing, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    const file = await open(passing, from ? 'r+' : 'wx');
    try {
      await file.truncate(0);
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    return await work(passing);
  } finally {
    await rm(passing, { force: true });
  }
}

async function makeFile(full: string, bytes: Buffer): Promise<string> {
  if (await lstat(full).catch(() => null)) throw changed(basename(full));
  await beside(full, bytes, null, (passing) => link(passing, full).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') throw changed(basename(full));
    if (error.code !== 'ENOTSUP' && error.code !== 'EPERM') throw error;
    moveNew(passing, full, basename(full)); // This kind of disk knows no second names.
  }));
  return versionOf(bytes);
}

async function replaceFile(full: string, path: string, text: string, version: string): Promise<string> {
  await access(full, constants.W_OK);
  const old = await readFile(full);
  if (versionOf(old) !== version) throw changed(path);
  const was = decode(old);
  if (!was) throw new ProblemError('invalid', `${path} is not a text.`);
  const bytes = encode(withEndsOf(was.text, withPlainEnds(text)), was.encoding);
  if (!Buffer.isBuffer(bytes)) throw new ProblemError('invalid', `${path} is kept as ${was.encoding}, which has no “${bytes.misses}”. Nothing was changed.`, 'Leave that out, or save the file as UTF-8 with another program.');
  await beside(full, bytes, full, (passing) => {
    // In one go: nothing of Puffin can write in between, and another program hardly.
    const now = lstatSync(full, { throwIfNoEntry: false });
    if (!now || versionOf(readFileSync(full)) !== version) throw changed(path);
    renameSync(passing, full);
  });
  return versionOf(bytes);
}

/** Without what git ignores. In a folder without git, everything but what never holds the user's own work. */
async function namesIn(host: Host, folder: string): Promise<string[]> {
  const list = await host.git(folder, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).catch(() => null);
  if (list !== null) return [...new Set(list.split('\0'))].filter((path) => path && !path.endsWith('/'));
  const found: string[] = [];
  const waiting = [''];
  while (waiting.length && found.length < 50_000) {
    const path = waiting.shift()!;
    for (const one of await readdir(join(folder, path), { withFileTypes: true }).catch(() => [])) {
      const inside = path ? `${path}/${one.name}` : one.name;
      if (!one.isDirectory()) found.push(inside);
      else if (one.name !== '.git' && one.name !== 'node_modules') waiting.push(inside);
    }
  }
  return found;
}
