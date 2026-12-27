import type { Host } from '../../plugin-api/index.ts';
import type { DiffLine } from './contract.ts';

export interface Line {
  /** Its number in the new file, or in the old one. */
  line: number;
  side: 'new' | 'old';
  text: string;
}

/** The lines beside which GitHub takes a comment, by the path of the file: what changed, and three lines around it. */
export async function linesIn(host: Host, top: string, base: string, commit: string): Promise<Map<string, Line[]>> {
  const range = ['--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '--diff-algorithm=myers', '--no-indent-heuristic', '--no-relative', '--ignore-submodules=none', base, commit, '--'];
  // Names can hold anything, so they come from a list of their own, in the same order.
  const names = (await host.git(top, ['diff', '--name-status', '-z', ...range])).split('\0').filter(Boolean);
  const paths: string[] = [];
  for (let at = 0; at < names.length; at += 2) {
    if (/^[RC]/.test(names[at]!)) at++;
    paths.push(names[at + 1]!);
  }
  const text = await host.git(top, ['diff', '--unified=3', '--inter-hunk-context=0', '--src-prefix=a/', '--dst-prefix=b/', ...range]);
  return new Map(hunksIn(text).map((hunks, index) => [paths[index]!, hunks.flat().map((one): Line => (one.kind === 'removed' ? { line: one.old!, side: 'old', text: one.text } : { line: one.new!, side: 'new', text: one.text }))]));
}

/** What git wrote about each file, in its order. */
export function hunksIn(diff: string): DiffLine[][][] {
  const files: DiffLine[][][] = [];
  let [old, now, oldLeft, newLeft] = [0, 0, 0, 0];
  for (const text of diff.split('\n')) {
    const last = files.at(-1)?.at(-1);
    if (text.startsWith('\\')) {
      if (last?.length) last.at(-1)!.hasNoEnd = true; // "No newline at end of file"
    } else if (oldLeft > 0 || newLeft > 0) {
      const kind = text[0] === '-' ? 'removed' : text[0] === '+' ? 'added' : 'same';
      last!.push({ kind, old: kind === 'added' ? null : old, new: kind === 'removed' ? null : now, text: text.slice(1) });
      if (kind !== 'added') [old, oldLeft] = [old + 1, oldLeft - 1];
      if (kind !== 'removed') [now, newLeft] = [now + 1, newLeft - 1];
    } else if (text.startsWith('diff --git ')) files.push([]);
    else {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
      if (!hunk) continue;
      files.at(-1)!.push([]);
      [old, oldLeft, now, newLeft] = [Number(hunk[1]), Number(hunk[2] ?? 1), Number(hunk[3]), Number(hunk[4] ?? 1)];
    }
  }
  return files;
}
