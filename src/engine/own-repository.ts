import { createHash } from 'node:crypto';
import { constants, createReadStream, existsSync, lstatSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { git, lfsStorage, quoted, settingsOf, type Setting } from './git.ts';
import { largeFilesIn } from './lfs.ts';
import { logFault } from './log.ts';
import { isInside, realPath } from './paths.ts';

// The repository of a copy. It begins with everything that the user's has, and from then on it is on
// its own: no command in the copy can reach the branches, tags, stash, settings, hooks or staged files
// of the user. A linked worktree would share all of those. The commits themselves are cloned: on most
// Macs that takes no room, and unlike with links the user's stay whole whatever happens to the copy's.
// The engine carries commits from one to the other, and nothing else.

/** Not the stash, and not what Puffin keeps. */
const SHOWN = ['refs/heads', 'refs/remotes', 'refs/tags', 'refs/notes', 'refs/replace'];
/** More objects than this stay together in one file, as git does itself. */
const MOST_LOOSE = 500;
const LARGEST_LOOSE = 16 * 1024 * 1024;

/** True for a setting that is about where the repository is, or that starts something for as long as it is there. */
const isAboutPlace = (name: string) =>
  /^(core\.(bare|worktree|repositoryformatversion|fsmonitor|untrackedcache|splitindex|sharedrepository|hookspath)|extensions\..*|include\.path|includeif\..*|lfs\.storage|maintenance\..*)$/i.test(name);

const commonOf = async (repository: string) => realPath(resolve(repository, await git(repository, ['rev-parse', '--git-common-dir'])));
/** One that a repository has of its own, also when it is a linked worktree. */
const placeIn = async (repository: string, name: string) => resolve(repository, await git(repository, ['rev-parse', '--git-path', name]));

function ifMissing(error: unknown) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

/** Makes one in `top`, for the files that are there or still have to come. Without a branch it stands on the commit itself. */
export async function makeRepository(repository: string, top: string, { branch, head }: { branch: string | null; head: string }) {
  const own = join(top, '.git');
  const [common, format, refs] = await Promise.all([commonOf(repository), git(repository, ['rev-parse', '--show-object-format']), refsOf(repository)]);
  await mkdir(top, { recursive: true });
  await git(top, ['init', '--quiet', '--template=', `--object-format=${format}`], { env: { GIT_DEFAULT_REF_FORMAT: 'files' } });
  await mkdir(join(own, 'info'), { recursive: true });
  await Promise.all([
    cloneObjects(join(common, 'objects'), join(own, 'objects')),
    cloneHooks(join(common, 'hooks'), join(own, 'hooks')),
    ...[['shallow', join(common, 'shallow')], ['info/exclude', join(common, 'info/exclude')], ['info/attributes', join(common, 'info/attributes')], ['info/sparse-checkout', await placeIn(repository, 'info/sparse-checkout')]].map(
      ([name, from]) => copyFile(from!, join(own, name!)).catch(ifMissing),
    ),
  ]);
  await writeSettings(repository, common, top);
  await cloneLargeFiles(repository, common, top);

  const named = [...refs].flatMap(([name, { commit, leadsTo }]): [string, string][] => (leadsTo ? [] : [[name, commit]]));
  await writeFile(join(own, 'puffin-refs'), asLines(new Map(named)));
  const all = new Map(named);
  if (branch) all.set(`refs/heads/${branch}`, head);
  await writeFile(join(own, 'packed-refs'), `# pack-refs with: sorted \n${asLines(all)}`);
  for (const [name, { leadsTo }] of refs) {
    if (!leadsTo) continue;
    await mkdir(dirname(join(own, name)), { recursive: true });
    await writeFile(join(own, name), `ref: ${leadsTo}\n`);
  }
  await writeFile(join(own, 'HEAD'), branch ? `ref: refs/heads/${branch}\n` : `${head}\n`);
  await git(top, ['cat-file', '-e', `${head}^{tree}`]);
}

/**
 * Whether the repository of a copy is one that the engine can write in. Without a sandbox an agent can
 * delete it, or make a part of it lead to the repository of the user.
 */
export async function isSound(top: string, branch: string): Promise<boolean> {
  const own = join(top, '.git');
  const kind = (name: string) => lstatSync(join(own, name), { throwIfNoEntry: false });
  if (!kind('')?.isDirectory() || kind('commondir')) return false;
  const folders = ['logs', 'refs'].flatMap((name) => [name, `${name}/refs`, `${name}/heads`, `${name}/refs/heads`, `${name}/heads/puffin`, `${name}/refs/heads/puffin`]);
  if (['HEAD', 'index', 'config', 'packed-refs', 'objects', 'objects/pack', 'info', 'lfs', 'puffin-refs', ...folders].some((name) => kind(name)?.isSymbolicLink())) return false;
  const place = await git(top, ['rev-parse', '--show-toplevel']).catch(() => null);
  if (place === null || realPath(place) !== realPath(top)) return false;
  for (const name of ['HEAD', `refs/heads/${branch}`]) if (await git(top, ['cat-file', '-e', `${name}^{tree}`]).then(() => true, () => false)) return true;
  return false;
}

interface Ref {
  commit: string;
  /** Another name, for one that only leads there. */
  leadsTo: string;
}

export async function refsOf(repository: string, ...which: string[]): Promise<Map<string, Ref>> {
  const lines = await git(repository, ['for-each-ref', '--format=%(objectname) %(refname) %(symref)', ...(which.length ? which : SHOWN)]);
  return new Map(lines.split('\n').filter(Boolean).map((line) => {
    const [commit, name, leadsTo] = line.split(' ') as [string, string, string];
    return [name, { commit, leadsTo }];
  }));
}

const asLines = (refs: Map<string, string>) => [...refs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, commit]) => `${commit} ${name}\n`).join('');

/**
 * The branches and tags that the user moved since the last time move in the copy too, as in a second
 * folder of the same repository. Not one that the agent moved itself, or works on.
 */
export async function bringRefs(repository: string, top: string) {
  const own = join(top, '.git');
  const file = join(own, 'puffin-refs');
  const known = new Map((await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => [line.slice(line.indexOf(' ') + 1), line.slice(0, line.indexOf(' '))]));
  const theirs = new Map([...(await refsOf(repository))].flatMap(([name, { commit, leadsTo }]): [string, string][] => (leadsTo ? [] : [[name, commit]])));
  const moved = [...new Set([...known.keys(), ...theirs.keys()])].filter((name) => known.get(name) !== theirs.get(name));
  if (!moved.length) return;
  const here = await refsOf(top);
  const open = new Set((await git(top, ['worktree', 'list', '--porcelain', '-z'])).split('\0').flatMap((line) => (line.startsWith('branch ') ? [line.slice('branch '.length)] : [])));
  const free = moved.filter((name) => here.get(name)?.commit === known.get(name) && !here.get(name)?.leadsTo && !open.has(name));
  await bring(repository, top, free.flatMap((name) => theirs.get(name) ?? []));
  const none = '0'.repeat([...theirs.values(), ...known.values()][0]!.length);
  // First what goes: `a` has to go before `a/b` can come.
  for (const list of [free.filter((name) => !theirs.has(name)), free.filter((name) => theirs.has(name))]) {
    if (list.length) await git(top, ['update-ref', '--no-deref', '--stdin'], { input: list.map((name) => `update ${name} ${theirs.get(name) ?? none} ${known.get(name) ?? none}\n`).join('') });
  }
  for (const name of moved) {
    const now = theirs.get(name);
    // One that the agent has at the same place by itself follows the user again from here.
    if (!free.includes(name) && here.get(name)?.commit !== now) continue;
    if (now) known.set(name, now);
    else known.delete(name);
  }
  await writeFile(`${file}-new`, asLines(known));
  await rename(`${file}-new`, file);
}

/** Carries commits with all that they need from one repository to the other. `known` are commits that both may have. */
export async function bring(from: string, to: string, commits: string[], known: string[] = []) {
  const wanted = [...new Set(commits)];
  if (!wanted.length || (await isWhole(to, wanted))) return;
  const settings = await settingsOf(from);
  const tips = [...known, ...[...(await refsOf(to, 'refs/heads', 'refs/remotes')).values()].map(({ commit }) => commit)];
  const both = await onesIn(from, tips);
  const room = await mkdtemp(join(tmpdir(), 'puffin-bring-'));
  try {
    const isPartial = settings.some(({ name }) => /^remote\..*\.promisor$/.test(name));
    const input = [...wanted, ...both.map((one) => `^${one}`)].map((one) => `${one}\n`).join('');
    const number = await git(from, ['pack-objects', '--quiet', '--revs', ...(isPartial ? ['--missing=allow-promisor'] : []), join(room, 'new')], { input, settings: [['pack.packSizeLimit', '0']] });
    // The large files first, so that no commit is ever there without them.
    await bringLargeFiles(from, to, [...wanted, ...both.map((one) => `^${one}`)], settings);
    await takeIn(to, join(room, `new-${number}`));
  } finally {
    await rm(room, { recursive: true, force: true });
  }
  await git(to, ['rev-parse', '--verify', '--quiet', `${wanted[0]}^{object}`]);
}

/** Whether these commits are there with everything below them. After a crash one can be there alone. */
const isWhole = (repository: string, commits: string[]) =>
  git(repository, ['rev-list', '--objects', '--quiet', '--stdin', '--not', '--all'], { input: commits.map((one) => `${one}\n`).join('') }).then(() => true, () => false);

async function onesIn(repository: string, commits: string[]): Promise<string[]> {
  if (!commits.length) return [];
  const lines = await git(repository, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: [...new Set(commits)].map((one) => `${one}\n`).join('') });
  return lines.split('\n').flatMap((line) => (/ (commit|tag)$/.test(line) ? [line.slice(0, line.indexOf(' '))] : []));
}

/** Git reads all of it again here, and gives each object the name of what is really in it. */
async function takeIn(repository: string, pack: string) {
  const file = await open(`${pack}.pack`);
  const { size } = await file.stat();
  const head = Buffer.alloc(12);
  await file.read(head, 0, 12, 0);
  await file.close();
  const count = head.readUInt32BE(8);
  if (!count) return;
  if (count <= MOST_LOOSE && size <= LARGEST_LOOSE) {
    await git(repository, ['unpack-objects', '-q'], { input: await readFile(`${pack}.pack`) });
    return;
  }
  await rm(`${pack}.idx`, { force: true });
  await git(repository, ['index-pack', `${pack}.pack`]);
  const objects = join(await commonOf(repository), 'objects/pack');
  const name = `pack-${createHash('sha1').update(pack).digest('hex')}`;
  // Git sees it when the index is there, so that comes last.
  for (const end of ['pack', 'idx']) {
    const passing = join(objects, `tmp_puffin_${name}.${end}`);
    await copyFile(`${pack}.${end}`, passing, constants.COPYFILE_FICLONE);
    await chmod(passing, 0o444);
    await rename(passing, join(objects, `${name}.${end}`));
  }
}

/** Without what git was still writing. */
async function cloneFolder(from: string, to: string, skip: string[] = []): Promise<boolean> {
  await mkdir(to, { recursive: true });
  const inside = await readdir(from, { withFileTypes: true }).catch((error: unknown) => (ifMissing(error), []));
  const all = await Promise.all(inside.filter(({ name }) => !skip.includes(name) && !/^(tmp_|incoming-|.*\.lock$)/.test(name)).map((one) => {
    const [source, target] = [join(from, one.name), join(to, one.name)];
    if (one.isDirectory()) return cloneFolder(source, target);
    return copyFile(source, target, constants.COPYFILE_FICLONE).then(() => true, (error: unknown) => (ifMissing(error), false));
  }));
  return all.every(Boolean);
}

/**
 * The user may work on, and git may tidy up at the same time: it first writes a new file with many
 * objects, and then deletes them where they were. So what is alone comes first, and the lists of what
 * is together are read until nothing was missing.
 */
async function cloneObjects(from: string, to: string) {
  await cloneFolder(from, to, ['pack', 'info']);
  for (let left = 5; !(await cloneFolder(join(from, 'pack'), join(to, 'pack'))) && left; left--);
  // It can borrow from another repository, named by where that is from here.
  const others = await readFile(join(from, 'info/alternates'), 'utf8').catch(() => '');
  const lines = others.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => (isAbsolute(line) || line.startsWith('"') ? line : join(from, line)));
  await mkdir(join(to, 'info'), { recursive: true });
  if (lines.length) await writeFile(join(to, 'info/alternates'), `${lines.join('\n')}\n`);
}

async function cloneHooks(from: string, to: string) {
  const names = (await readdir(from).catch(() => [])).filter((name) => !name.endsWith('.sample'));
  if (names.length) await cloneFolder(from, to);
}

/** Writes what counts in the repository of the user, also the settings of their own that only count in its place. */
async function writeSettings(repository: string, common: string, top: string) {
  const file = join(top, '.git/config');
  const begin = await readFile(file, 'utf8');
  const all = await settingsOf(repository);
  const isOwn = ({ scope }: Setting) => scope === 'local' || scope === 'worktree';
  const lines = all.filter((one) => isOwn(one) && !isAboutPlace(one.name)).map((one) => settingLine(placed(one, repository)));
  const hooks = all.findLast((one) => isOwn(one) && /^core\.hookspath$/i.test(one.name));
  const folder = hooks && resolve(repository, hooks.value.replace(/^~(?=\/)/, homedir()));
  if (folder && folder !== join(common, 'hooks')) lines.push(settingLine({ name: 'core.hooksPath', value: isInside(repository, folder) ? relative(repository, folder) || '.' : folder, hasValue: true }));
  const partial = all.find(({ name }) => /^extensions\.partialclone$/i.test(name));
  if (partial) lines.push('[core]\n\trepositoryformatversion = 1\n', settingLine(partial));
  await writeFile(file, `${begin}${lines.join('')}`);

  // Such as another address for everything in ~/Work.
  const here = (await settingsOf(top)).filter((one) => !isOwn(one)).map(({ name, value }) => `${name}\n${value}`);
  const only = all.filter((one) => {
    if (!['system', 'global'].includes(one.scope) || isAboutPlace(one.name)) return false;
    const at = here.indexOf(`${one.name}\n${one.value}`);
    if (at >= 0) here.splice(at, 1);
    return at < 0;
  });
  if (only.length) await writeFile(file, `${begin}${only.map(settingLine).join('')}${lines.join('')}`);
}

/** The address of a remote on this computer can be written as it is seen from the user's folder. */
function placed(one: Setting, repository: string): Setting {
  const isPath = /^remote\..*\.(push)?url$/i.test(one.name) && !/^[^/]+:/.test(one.value) && !isAbsolute(one.value) && one.value !== '';
  return isPath ? { ...one, value: resolve(repository, one.value) } : one;
}

function settingLine({ name, value, hasValue }: Pick<Setting, 'name' | 'value' | 'hasValue'>): string {
  const [first, last] = [name.indexOf('.'), name.lastIndexOf('.')];
  const middle = first < last ? ` "${name.slice(first + 1, last).replace(/[\\"]/g, '\\$&')}"` : '';
  return `[${name.slice(0, first)}${middle}]\n\t${name.slice(last + 1)}${hasValue ? ` = ${quoted(value)}` : ''}\n`;
}

const usesLargeFiles = (settings: Setting[]) => settings.some(({ name }) => /^filter\.lfs\.(clean|process)$/.test(name));
const largeFilesOf = (repository: string, common: string, settings: Setting[]) => join(lfsStorage(repository, common, settings), 'objects');

async function cloneLargeFiles(repository: string, common: string, top: string) {
  const settings = await settingsOf(repository);
  if (!usesLargeFiles(settings)) return;
  const [from, to] = [largeFilesOf(repository, common, settings), largeFilesOf(top, join(top, '.git'), await settingsOf(top))];
  if (from !== to && existsSync(from)) await cloneFolder(from, to);
}

/** Each is only taken when it is what its name says. */
async function bringLargeFiles(from: string, to: string, range: string[], settings: Setting[]) {
  if (!usesLargeFiles(settings)) return;
  const [source, target] = [largeFilesOf(from, await commonOf(from), settings), largeFilesOf(to, await commonOf(to), await settingsOf(to))];
  if (source === target) return;
  for (const { oid } of await largeFilesIn(from, range)) {
    const name = join(oid.slice(0, 2), oid.slice(2, 4), oid);
    if (existsSync(join(target, name)) || !existsSync(join(source, name))) continue; // It was never fetched: then the file is a pointer everywhere.
    await mkdir(dirname(join(target, name)), { recursive: true });
    const passing = join(target, `${name}.puffin`);
    await copyFile(join(source, name), passing, constants.COPYFILE_FICLONE);
    if ((await numberOf(passing)) === oid) await rename(passing, join(target, name));
    else {
      await rm(passing, { force: true });
      logFault('bringing a large file', new Error('Its content is not what its name says.'));
    }
  }
}

async function numberOf(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part as Buffer);
  return hash.digest('hex');
}
