import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import type { ResultItem } from '../src/protocol/index.ts';
import { git, idOf, open, reset, resultIn } from './two-homes.ts';

// A chat with two repositories that goes on after an Accept into a new branch.

export const FIRST = 'fix/one';
export type Opened = ReturnType<typeof open>;
export const targetsIn = ({ store }: Opened) => store.chat('c')!.repositories.map(({ worktree }) => worktree!.target);
export const lastResult = ({ store }: Opened) => store.lastItems('c').findLast((item): item is ResultItem => item.kind === 'result')!;
export const copiesIn = ({ store }: Opened) => store.chat('c')!.repositories.map(({ worktree }) => worktree!.folder);
export const placesTo = ({ store }: Opened, branch: string | null) => store.chat('c')!.repositories.map(({ repositoryId }) => ({ repositoryId, branch }));
export const subjectsOf = (folder: string, range: string) => git(folder, 'log', '--format=%s', range).split('\n').filter(Boolean);

/** Another turn, in which the agent does this in each copy. */
export async function nextTurn(one: Opened, work: (copy: string) => void) {
  const last = one.store.turns('c').at(-1)!;
  const id = `t${last.number + 1}`;
  const targets = one.store.chat('c')!.repositories.map(({ repositoryId, worktree }) => ({ repositoryId, branch: worktree!.target }));
  const turn = { ...last, id, number: last.number + 1, checkpointId: id, targets };
  one.store.putTurn(turn);
  await one.copies.begin(one.store.chat('c')!, turn);
  copiesIn(one).forEach(work);
  await one.results.show(turn, { messages: new Map(), branch: null }, (item) => one.store.putItem({ id: `r-${id}`, chatId: 'c', turnId: id, number: one.store.nextItemNumber('c'), createdAt: turn.number, ...item }));
  return turn;
}

/** The first work is accepted into a new branch. */
export async function acceptedOnce(home: string) {
  reset(home);
  const one = open(home);
  await one.results.accept({ ...idOf(resultIn(one.store)), newBranch: FIRST });
  return one;
}

const places: string[] = [];
afterAll(() => {
  for (const place of places) rmSync(place, { recursive: true, force: true });
});

/** A remote for one repository, with the branches that it has, and a folder of somebody else. */
export function withRemote(folder: string, ...branches: string[]) {
  const base = join(import.meta.dirname, '../.test-work');
  mkdirSync(base, { recursive: true });
  const place = realpathSync.native(mkdtempSync(join(base, 'g-'))); // Not in the temporary folder, where Puffin does not push.
  places.push(place);
  const remote = join(place, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  git(folder, 'remote', 'add', 'origin', remote);
  git(folder, 'push', '-q', '-u', 'origin', ...branches);
  git(folder, 'remote', 'set-head', 'origin', 'main');
  execFileSync('git', ['clone', '-q', remote, join(place, 'other')]);
  return join(place, 'other');
}

export function theyPush(other: string, branch: string, file: string, text = 'theirs\n') {
  git(other, 'fetch', '-q');
  git(other, 'switch', '-q', '-C', branch, `origin/${branch}`);
  writeFileSync(join(other, file), text);
  git(other, 'add', '.');
  git(other, 'commit', '-qm', `theirs in ${file}`);
  git(other, 'push', '-q', 'origin', branch);
}
