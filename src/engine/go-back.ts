import { mkdir, mkdtemp, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { KeptCommit } from '../protocol/index.ts';
import { cloneExactly } from './clone.ts';
import { git, nullIfNone, withOwnSettings } from './git.ts';
import { logFault } from './log.ts';
import { deleteKept, digestOf, isWithin, moveAside, newHeldRef, statOf } from './kept.ts';
import { entriesIn, filesIn, keepStaged, same } from './take.ts';

// Git itself goes back to before a merge or a rebase, and then writes over files and the index. What
// only the user has is copied before that: files, what was staged and differs from the file, and commits.

export interface GoingBack {
  /** The commit that git goes back to. */
  to: string;
  /** What git says that the user changed, from the top. */
  changed: string[];
  what: string;
}

/** Keeps what would go, and does it. When nothing of it went, nothing stays. Returns the commits that no branch has any more. */
export async function keepAndGoBack(top: string, place: string, { to, changed, what }: GoingBack, work: () => Promise<void>): Promise<KeptCommit[]> {
  const [index, head, before] = await Promise.all([indexOf(top), entriesIn(top, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD']), git(top, ['rev-parse', 'HEAD'])]);
  const inFolder = new Set([...changed, ...(await inTheWayOf(top, to))].filter((path) => isWithin(top, path) && statOf(join(top, path))?.isDirectory() === false));
  const differs = await differsFromFolder(top);
  const staged = [...index.entries].filter(([path, entry]) => differs.has(path) && !same(entry, head.get(path) ?? null)).map(([path, from]) => ({ path, from, to: null }));
  const commits = before === to ? [] : await onlyIn(top, to, before);
  if (!inFolder.size && !staged.length && !commits.length) return work().then(() => []);

  await mkdir(place, { recursive: true, mode: 0o700 });
  const held = commits.length ? { repository: top, ref: newHeldRef(), commit: before, commits } : undefined;
  // First it is on the list, so that a crash halfway leaves nothing that nobody knows of.
  const empty = await mkdtemp(join(place, 'copies-'));
  const was = await moveAside(place, empty, { what, kind: 'replaced-by-git', from: top, held }).catch(async (error: unknown) => {
    await rmdir(empty).catch(() => {});
    throw error;
  });
  const folder = join(was, '..');
  try {
    if (held) await git(top, ['update-ref', '--no-deref', held.ref, before, '']);
    await cloneExactly(top, join(was, 'old'), [...inFolder]);
    await keepStaged(top, staged, join(was, 'staged'));
  } catch (error) {
    // Nothing of the user went away yet, so these copies are of no use.
    await deleteKept(place, folder).catch((second: unknown) => logFault('deleting copies that are not needed', second));
    throw error;
  }

  /** Then our copies are not needed. */
  const isAllThere = async () => {
    const now = await indexOf(top);
    if (!staged.every(({ path, from }) => same(from, now.entries.get(path) ?? null))) return false;
    for (const path of inFolder) if (!isWithin(top, path) || (await digestOf(join(top, path))) !== (await digestOf(join(was, 'old', path)))) return false;
    return true;
  };
  try {
    await work();
  } catch (error) {
    if ((await git(top, ['rev-parse', 'HEAD'])) === before && (await indexOf(top)).text === index.text && (await isAllThere())) await deleteKept(place, folder);
    throw error;
  }
  if (!held) {
    if (await isAllThere()) await deleteKept(place, folder);
    return [];
  }
  // Git may have stayed at the user's commits.
  const lost = await onNoBranch(top, commits);
  if (!lost.length && (await isAllThere())) await deleteKept(place, folder);
  return lost;
}

async function indexOf(top: string) {
  const text = await git(top, ['ls-files', '--stage', '-z'], { isWhole: true });
  const entries = new Map(text.split('\0').filter((line) => /^\d+ [0-9a-f]+ 0\t/.test(line)).map((line) => {
    const [mode, oid] = line.split(' ') as [string, string];
    return [line.slice(line.indexOf('\t') + 1), { mode, oid }];
  }));
  return { text, entries };
}

/** What is in the folder where that commit has something that git does not know now, or that git was told not to look at. Git writes over it when it ignores it. */
async function inTheWayOf(top: string, to: string): Promise<string[]> {
  const [target, marks] = await Promise.all([git(top, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', to]), git(top, ['ls-files', '-v', '-z'])]);
  const known = new Map(marks.split('\0').filter(Boolean).map((line) => [line.slice(2), line[0]!]));
  const found = new Set<string>();
  for (const path of target.split('\0').filter(Boolean)) {
    const mark = known.get(path);
    if (mark !== undefined && mark !== 'S' && mark === mark.toUpperCase()) continue;
    const parts = path.split('/');
    for (let count = 1; count <= parts.length; count++) {
      const at = parts.slice(0, count).join('/');
      const stat = statOf(join(top, at));
      if (stat?.isDirectory() && count < parts.length) continue;
      if (stat?.isDirectory()) for (const inside of await filesIn(top, at)) found.add(inside);
      else if (stat) found.add(at);
      break;
    }
  }
  return [...found];
}

const differsFromFolder = (top: string): Promise<Set<string>> =>
  withOwnSettings(top, { filters: true, isReadOnly: true }, async (run) => {
    await run(['update-index', '-q', '--refresh']).catch(() => {}); // It fails when there are changes.
    return new Set((await run(['diff-files', '--name-only', '-z'])).split('\0').filter(Boolean));
  });

/** The commits after `to` whose change that side does not have, and that no branch has. Those that git made again from the user's own have the same change. */
async function onlyIn(top: string, to: string, head: string): Promise<KeptCommit[]> {
  const mine = (await git(top, ['log', '--no-show-signature', '--right-only', '--cherry-pick', '--format=%H%x00%s', `${to}...${head}`, '--'])).split('\n').filter(Boolean).map((line) => ({ id: line.split('\0')[0]!, title: line.split('\0')[1]! }));
  if (!mine.length) return [];
  // The branch that is open goes back too. Before `--branches`, `--exclude` takes its name without `refs/heads/`.
  const open = await git(top, ['symbolic-ref', '--quiet', 'HEAD']).catch(nullIfNone);
  return without(mine, await git(top, ['rev-list', head, '--not', to, ...(open ? [`--exclude=${open.replace(/^refs\/heads\//, '')}`] : []), '--branches', '--tags', '--remotes']));
}
const onNoBranch = async (top: string, commits: KeptCommit[]) => without(commits, await git(top, ['rev-list', ...commits.map(({ id }) => id), '--not', 'HEAD', '--branches', '--tags', '--remotes']));
const without = (commits: KeptCommit[], alone: string) => {
  const ids = new Set(alone.split('\n'));
  return commits.filter(({ id }) => ids.has(id));
};
