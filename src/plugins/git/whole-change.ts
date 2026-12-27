import type { Host } from '../../plugin-api/index.ts';
import type { WholeChange } from './contract.ts';
import { hunksIn } from './diff-lines.ts';
import { filesRead } from './read-facts.ts';
import { hiddenIn, kindOf } from './rules.ts';

// All that a commit of someone else brings, for the card on which the user says yes to it. It is there whole or
// not at all: a part of it, or one that looks like something else, is worse than none.

const MOST_LINES = 100;
/** In characters. A longer line hides what is at its end. */
const LONGEST_LINE = 400;
/** In characters, with the lines around what changed. */
const LONGEST = 20_000;
const MOST_FILES = 30;
const PLAIN = '100644';
const RUNS = '100755';
const NONE = '000000';

type Known = Pick<WholeChange, 'files' | 'not'>;
const not = (why: NonNullable<WholeChange['not']>): Known => ({ files: null, not: why });

/** `base` is the only place where the commit left its target. */
export async function wholeChange(host: Host, top: string, base: string, commit: string): Promise<Known> {
  const files = await filesRead(host, top, base, commit);
  if (!files || files.length > MOST_FILES) return not('too-long');
  if (files.some(({ added, isInLfs, mode, oldMode }) => added === null || isInLfs || ![mode, oldMode].every((one) => [PLAIN, RUNS, NONE].includes(one)))) return not('binary');
  if (files.some(({ path, oldPath }) => path !== oldPath)) return not('renamed');
  // Whether a file can be run is not in its lines.
  if (files.some(({ path, mode, oldMode }) => hiddenIn(path, 'code') || (mode !== NONE && mode !== (oldMode === NONE ? PLAIN : oldMode)))) return not('hidden');
  if (files.reduce((sum, { added, removed }) => sum + added! + removed!, 0) > MOST_LINES) return not('too-long');
  if (files.some(({ sign }) => sign === 'unread')) return not('not-read');

  const text = await host.git(top, ['diff-tree', '-r', '-p', '-M', '--text', '--no-commit-id', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3', '--inter-hunk-context=0', base, commit]);
  if (text.length > LONGEST) return not('too-long');
  const parts = hunksIn(text);
  const whole = files.map(({ path, mode, oldMode }, index) => ({ path, change: oldMode === NONE ? ('added' as const) : mode === NONE ? ('deleted' as const) : ('changed' as const), hunks: parts[index] ?? [] }));
  const lines = whole.flatMap(({ path, hunks }) => hunks.flat().map((line) => ({ ...line, path })));
  // Two answers of git have to say the same.
  const isWhole = parts.length === files.length && files.every(({ added, removed }, index) => {
    const of = whole[index]!.hunks.flat();
    return of.filter(({ kind }) => kind === 'added').length === added && of.filter(({ kind }) => kind === 'removed').length === removed;
  });
  if (!isWhole) return not('not-read');
  if (lines.some(({ text: one }) => one.length > LONGEST_LINE)) return not('too-long');
  // Also in what goes and in what is around it, because it can change how the rest looks. The end of a line can be the change itself. What some languages need is hidden too.
  if (lines.some(({ path, text: one }) => one.includes('\r') || hiddenIn(one, 'docs') || hiddenIn(one, kindOf(path)))) return not('hidden');
  return { files: whole, not: null };
}
