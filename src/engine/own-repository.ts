import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, existsSync, lstatSync, readdirSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { RUNS_PROGRAM } from './folder.ts';
import { git, GitError, lfsStorage, orElse, quoted, settingsOf, type Setting } from './git.ts';
import { largeFilesIn } from './lfs.ts';
import { cloneFolder } from './clone.ts';
import { writeWhole } from './kept.ts';
import { logFault } from './log.ts';
import { isInside, realPath } from './paths.ts';
import { comeBackIn } from './take.ts';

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

/**
 * Makes one in `top`, for the files that are there or still have to come. Without a branch it stands on
 * the commit itself. `kept` is where the other branches of an earlier one are, see `keepOthers`. For the
 * work of others nothing comes along that starts a program of the project.
 */
export async function makeRepository(repository: string, top: string, { branch, head, kept, isOfOthers = false }: { branch: string | null; head: string; kept: string; isOfOthers?: boolean }, signal?: AbortSignal) {
  const own = join(top, '.git');
  const [common, format, refs] = await Promise.all([commonOf(repository), git(repository, ['rev-parse', '--show-object-format']), refsOf(repository)]);
  await mkdir(top, { recursive: true });
  await git(top, ['init', '--quiet', '--template=', `--object-format=${format}`], { env: { GIT_DEFAULT_REF_FORMAT: 'files' } });
  await mkdir(join(own, 'info'), { recursive: true });
  await Promise.all([
    cloneObjects(join(common, 'objects'), join(own, 'objects'), signal),
    ...(isOfOthers ? [] : [cloneHooks(join(common, 'hooks'), join(own, 'hooks'))]),
    ...[['shallow', join(common, 'shallow')], ['info/exclude', join(common, 'info/exclude')], ['info/attributes', join(common, 'info/attributes')], ['info/sparse-checkout', await placeIn(repository, 'info/sparse-checkout')]].map(
      ([name, from]) => copyFile(from!, join(own, name!)).catch(ifMissing),
    ),
  ]);
  await writeSettings(repository, common, top, isOfOthers);
  await cloneLargeFiles(repository, common, top, signal);
  signal?.throwIfAborted();

  const named = [...refs].flatMap(([name, { commit, leadsTo }]): [string, string][] => (leadsTo ? [] : [[name, commit]]));
  await writeFile(join(own, 'puffin-refs'), asLines(new Map(named)));
  const all = new Map(named);
  const others = [...(await refsOf(repository, kept))].map(([name, { commit }]) => [name.slice(kept.length + 1), commit] as const);
  for (const [name, commit] of others) if (!name.startsWith('stash/')) all.set(`refs/${name}`, commit);
  if (branch) all.set(`refs/heads/${branch}`, head);
  await writeFile(join(own, 'packed-refs'), `# pack-refs with: sorted \n${asLines(all)}`);
  for (const [name, { leadsTo }] of refs) {
    if (!leadsTo) continue;
    await mkdir(dirname(join(own, name)), { recursive: true });
    await writeFile(join(own, name), `ref: ${leadsTo}\n`);
  }
  await writeFile(join(own, 'HEAD'), branch ? `ref: refs/heads/${branch}\n` : `${head}\n`);
  await git(top, ['cat-file', '-e', `${head}^{tree}`]);
  const stash = others.filter(([name]) => name.startsWith('stash/')).sort(([a], [b]) => Number(b.slice(6)) - Number(a.slice(6)));
  for (const [, commit] of stash) await git(top, ['stash', 'store', '-m', await git(top, ['log', '-1', '--format=%s', commit]), commit]);
}

export interface Kept {
  /** Such as `feature`, `tag v2` or `stash`. */
  name: string;
  /** Where it is in the repository of the user. */
  ref: string;
}

/**
 * Keeps in the repository of the user what an agent committed on other branches, tagged or stashed in
 * its copy, as hidden refs below `kept`. So it stays when the copy goes, and a new copy has it again.
 */
export async function keepOthers(top: string, repository: string, branch: string, kept: string): Promise<Kept[]> {
  const [here, theirs, before, known] = await Promise.all([refsOf(top, 'refs/heads', 'refs/tags', 'refs/stash'), refsOf(repository), refsOf(repository, kept), knownRefs(top)]);
  const tip = here.get('refs/stash')?.commit;
  here.delete('refs/stash');
  // Without a stash there is no such ref. With one a failure is no answer, or what is kept of it would go.
  let stash = tip ? (await git(top, ['rev-list', '--walk-reflogs', 'refs/stash'])).split('\n').filter(Boolean) : [];
  // Git says nothing about a list that is gone or that it cannot read. Then the ones that it had stay.
  if (tip && !stash.length) stash = [tip, ...[...before].flatMap(([ref, { commit }]) => (ref.startsWith(`${kept}/stash/`) && commit !== tip ? [commit] : []))];
  const tips = new Set([...theirs.values()].map(({ commit }) => commit));
  const now = new Map(stash.map((commit, index) => [`${kept}/stash/${index}`, commit]));
  for (const [name, { commit, leadsTo, isTag }] of here) {
    if (leadsTo || name === `refs/heads/${branch}` || tips.has(commit) || known.get(name) === commit) continue;
    // A tag can have words of its own, also on a commit that the user has.
    if (isTag) now.set(`${kept}/${name.slice('refs/'.length)}`, commit);
    // The user has it when it is below one of theirs. It fails when they do not know it at all.
    else if ((await git(repository, ['rev-list', '--max-count=1', commit, '--not', '--branches', '--tags', '--remotes']).catch(orElse(commit))) !== '') now.set(`${kept}/${name.slice('refs/'.length)}`, commit);
  }
  const changed = [...now].filter(([ref, commit]) => before.get(ref)?.commit !== commit);
  await bring(top, repository, changed.map(([, commit]) => commit));
  const gone = [...before.keys()].filter((ref) => !now.has(ref));
  // First what goes: `a` has to go before `a/b` can come.
  for (const lines of [gone.map((ref) => `delete ${ref}\n`), changed.map(([ref, commit]) => `update ${ref} ${commit}\n`)]) {
    if (lines.length) await git(repository, ['update-ref', '--no-deref', '--stdin'], { input: lines.join('') });
  }
  return [...now.keys()].map((ref) => ({ ref, name: ref.slice(kept.length + 1).replace(/^heads\//, '').replace(/^tags\//, 'tag ').replace(/^stash\/0$/, 'stash').replace(/^stash\//, 'stash ') }));
}

/**
 * Whether the repository of a copy is one that the engine can write in. Without a sandbox an agent can
 * delete it, begin another one there, or make a part of it lead to the repository of the user. `known`
 * is a commit that it had.
 */
/** Git and Puffin write in here, and through a link that would end up elsewhere. Puffin makes none itself, except to hooks, where neither writes. */
function hasLinks(folder: string, name = ''): boolean {
  return readdirSync(join(folder, name), { withFileTypes: true }).some((one) => one.isSymbolicLink() || (one.isDirectory() && join(name, one.name) !== 'hooks' && hasLinks(folder, join(name, one.name))));
}

export async function isSound(top: string, branch: string, known: string | null): Promise<boolean> {
  const own = join(top, '.git');
  const kind = (name: string) => lstatSync(join(own, name), { throwIfNoEntry: false });
  if (!kind('')?.isDirectory() || kind('commondir')) return false;
  if (hasLinks(own)) return false;
  // Only what git itself says of it counts. When it could not look, nobody knows.
  const ask = (...args: string[]) => git(top, args).catch((error: unknown) => {
    if (error instanceof GitError && error.isBroken) return null;
    throw error;
  });
  const place = await ask('rev-parse', '--show-toplevel');
  if (place === null || realPath(place) !== realPath(top)) return false;
  if (known && (await ask('cat-file', '-e', `${known}^{commit}`)) === null) return false;
  for (const name of ['HEAD', `refs/heads/${branch}`]) if ((await ask('cat-file', '-e', `${name}^{tree}`)) !== null) return true;
  return false;
}

interface Ref {
  commit: string;
  /** Another name, for one that only leads there. */
  leadsTo: string;
  /** A tag with words of its own, and not only a name for a commit. */
  isTag: boolean;
}

export async function refsOf(repository: string, ...which: string[]): Promise<Map<string, Ref>> {
  const lines = await git(repository, ['for-each-ref', '--format=%(objectname) %(objecttype) %(refname) %(symref)', ...(which.length ? which : SHOWN)]);
  return new Map(lines.split('\n').filter(Boolean).map((line) => {
    const [commit, kind, name, leadsTo] = line.split(' ') as [string, string, string, string];
    return [name, { commit, leadsTo, isTag: kind === 'tag' }];
  }));
}

const asLines = (refs: Map<string, string>) => [...refs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, commit]) => `${commit} ${name}\n`).join('');

/** Where the branches and tags of the user were when they last came in. */
const knownRefs = async (top: string) =>
  new Map((await readFile(join(top, '.git/puffin-refs'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => [line.slice(line.indexOf(' ') + 1), line.slice(0, line.indexOf(' '))]));

/**
 * The branches and tags that the user moved since the last time move in the copy too, as in a second
 * folder of the same repository. Not one that the agent moved itself, or works on.
 */
export async function bringRefs(repository: string, top: string) {
  const own = join(top, '.git');
  const file = join(own, 'puffin-refs');
  const known = await knownRefs(top);
  const theirs = new Map([...(await refsOf(repository))].flatMap(([name, { commit, leadsTo }]): [string, string][] => (leadsTo ? [] : [[name, commit]])));
  const moved = [...new Set([...known.keys(), ...theirs.keys()])].filter((name) => known.get(name) !== theirs.get(name));
  if (!moved.length) return;
  const here = await refsOf(top);
  const open = new Set((await git(top, ['worktree', 'list', '--porcelain', '-z'])).split('\0').flatMap((line) => (line.startsWith('branch ') ? [line.slice('branch '.length)] : [])).concat(await comeBackIn(own)));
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
  await writeWhole(file, asLines(known));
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
    const passing = join(objects, `tmp_puffin_${randomUUID()}.${end}`);
    await copyFile(`${pack}.${end}`, passing, constants.COPYFILE_EXCL);
    await chmod(passing, 0o444);
    await rename(passing, join(objects, `${name}.${end}`));
  }
}

/** Without what git was still writing. Returns whether nothing went away meanwhile. */
const cloneOfGit = async (from: string, to: string, skip: string[], signal?: AbortSignal) =>
  (await cloneFolder(from, to, { signal, wants: (name, isTop) => !(isTop && skip.includes(name)) && !/^(tmp_|incoming-|.*\.lock$)/.test(name) })).length === 0;

/**
 * The user may work on, and git may tidy up at the same time: it first writes a new file with many
 * objects, and then deletes them where they were. So what is alone comes first, and the lists of what
 * is together are read until nothing was missing.
 */
async function cloneObjects(from: string, to: string, signal?: AbortSignal, depth = 0) {
  await cloneOfGit(from, to, ['pack', 'info'], signal);
  for (let left = 5; !(await cloneOfGit(join(from, 'pack'), join(to, 'pack'), [], signal)) && left; left--);
  // It can borrow from another repository, named by where that is from here. The copy gets those too, or they would go with their owner.
  const others = await readFile(join(from, 'info/alternates'), 'utf8').catch(() => '');
  for (const line of others.split('\n').filter((one) => one && !one.startsWith('#'))) {
    const other = resolve(from, line.startsWith('"') ? (JSON.parse(line) as string) : line);
    if (depth < 5 && existsSync(other)) await cloneObjects(other, to, signal, depth + 1);
  }
}

async function cloneHooks(from: string, to: string) {
  const names = (await readdir(from).catch(() => [])).filter((name) => !name.endsWith('.sample'));
  if (names.length) await cloneOfGit(from, to, []);
}

/** Files that git reads by a name, seen from the top of the repository. */
const NAMED_FILES = /^(core\.(excludesfile|attributesfile)|commit\.template|blame\.ignorerevsfile|mailmap\.file|gpg\.ssh\.(allowedsignersfile|revocationfile))$/i;

/** Writes what counts in the repository of the user, also the settings of their own that only count in its place. */
async function writeSettings(repository: string, common: string, top: string, isOfOthers: boolean) {
  const file = join(top, '.git/config');
  const begin = await readFile(file, 'utf8');
  const all = (await settingsOf(repository)).filter(({ name }) => !isOfOthers || !(RUNS_PROGRAM.test(name) || /^filter\./i.test(name)));
  const isOwn = ({ scope }: Setting) => scope === 'local' || scope === 'worktree';
  const isShort = (address: string) => all.some(({ name, value }) => /^url\..*\.(push)?insteadof$/i.test(name) && value !== '' && address.startsWith(value));
  const lines = all.filter((one) => isOwn(one) && !isAboutPlace(one.name)).map((one) => settingLine(isShort(one.value) ? one : placed(one, repository)));
  const partial = all.find(({ name }) => /^extensions\.partialclone$/i.test(name));
  if (partial) lines.push('[core]\n\trepositoryformatversion = 1\n', settingLine(partial));
  for (const one of all) if (isOwn(one) && NAMED_FILES.test(one.name)) lines.push(...(await ownFile(one, repository, top)));
  await writeFile(file, `${begin}${lines.join('')}`);

  // Such as another address for everything in ~/Work. All values of that name, because the last one counts.
  const theirs = all.filter((one) => ['system', 'global'].includes(one.scope) && !isAboutPlace(one.name));
  const here = (await settingsOf(top)).filter((one) => !isOwn(one));
  const valuesOf = (list: Setting[], name: string) => list.flatMap((one) => (one.name === name ? [one.value] : []));
  const only = theirs.filter(({ name }) => !isDeepStrictEqual(valuesOf(theirs, name), valuesOf(here, name)));
  const hooks = isOfOthers ? settingLine({ name: 'core.hooksPath', value: join(top, '.git/hooks'), hasValue: true }) : await hooksLine(repository, common, top, all.findLast(({ name, scope }) => scope !== 'command' && /^core\.hookspath$/i.test(name)));
  // An empty one first makes that a list of programs begins again.
  const lists = [...new Set(only.map(({ name }) => name))].filter((name) => /^credential\.(.*\.)?helper$/i.test(name));
  const first = [...lists.map((name) => ({ name, value: '', hasValue: true })), ...only].map(settingLine);
  await writeFile(file, `${begin}${first.join('')}${lines.join('')}${hooks}`);
}

/** Hooks in the project itself come from the copy. The copy gets its own of all others, so that nobody changes those of the user in it. */
async function hooksLine(repository: string, common: string, top: string, given: Setting | undefined): Promise<string> {
  if (!given) return '';
  const folder = realPath(resolve(repository, given.value.replace(/^~(?=\/)/, homedir())));
  const line = (value: string) => settingLine({ name: 'core.hooksPath', value, hasValue: true });
  // From a linked worktree it can name the main one.
  const around = [realPath(repository), dirname(common)].find((one) => isInside(one, folder) && !isInside(common, folder));
  if (around !== undefined) return line(relative(around, folder) || '.');
  const own = join(top, '.git/hooks');
  if (folder !== join(common, 'hooks')) {
    await rm(own, { recursive: true, force: true });
    if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) await cloneHooks(folder, own);
  }
  return line(own);
}

/** One that git does not have is not in the copy, so it gets the file as it is now. */
async function ownFile({ name, value }: Setting, repository: string, top: string): Promise<string[]> {
  if (!value || isAbsolute(value) || value.startsWith('~')) return [];
  if (await git(repository, ['ls-files', '--', value])) return [];
  const to = join(top, '.git/info', `puffin-${name.toLowerCase()}`);
  const isThere = await copyFile(resolve(repository, value), to).then(() => true, () => false);
  return isThere ? [settingLine({ name, value: to, hasValue: true })] : [];
}

/**
 * The address of a remote on this computer can be written as it is seen from the user's folder. One
 * inside that folder, or that folder itself, is the copy here: nothing in it may lead back.
 */
function placed(one: Setting, repository: string): Setting {
  if (!/^remote\..*\.(push)?url$/i.test(one.name) || one.value === '') return one;
  const path = one.value.replace(/^file:\/\/(?=\/)/i, '');
  if (/^[^/]+:/.test(path)) return one;
  const target = resolve(repository, path);
  if (isInside(realPath(repository), realPath(target))) return { ...one, value: relative(realPath(repository), realPath(target)) || '.' };
  return isAbsolute(path) ? one : { ...one, value: target };
}

function settingLine({ name, value, hasValue }: Pick<Setting, 'name' | 'value' | 'hasValue'>): string {
  const [first, last] = [name.indexOf('.'), name.lastIndexOf('.')];
  const middle = first < last ? ` "${name.slice(first + 1, last).replace(/[\\"]/g, '\\$&')}"` : '';
  return `[${name.slice(0, first)}${middle}]\n\t${name.slice(last + 1)}${hasValue ? ` = ${quoted(value)}` : ''}\n`;
}

const usesLargeFiles = (settings: Setting[]) => settings.some(({ name }) => /^filter\.lfs\.(clean|process)$/.test(name));
const largeFilesOf = (repository: string, common: string, settings: Setting[]) => join(lfsStorage(repository, common, settings), 'objects');

async function cloneLargeFiles(repository: string, common: string, top: string, signal?: AbortSignal) {
  const settings = await settingsOf(repository);
  if (!usesLargeFiles(settings)) return;
  const [from, to] = [largeFilesOf(repository, common, settings), largeFilesOf(top, join(top, '.git'), await settingsOf(top))];
  if (from !== to && existsSync(from)) await cloneOfGit(from, to, [], signal);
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
    const passing = join(target, `${name}.${randomUUID()}`);
    await copyFile(join(source, name), passing, constants.COPYFILE_EXCL);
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
