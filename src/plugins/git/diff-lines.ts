import type { Host } from '../../plugin-api/index.ts';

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
  const files = new Map<string, Line[]>();
  let index = -1;
  let lines: Line[] = [];
  let [old, now, oldLeft, newLeft] = [0, 0, 0, 0];
  for (const text of (await host.git(top, ['diff', '--unified=3', '--inter-hunk-context=0', '--src-prefix=a/', '--dst-prefix=b/', ...range])).split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      const [kind, rest] = [text[0], text.slice(1)];
      if (kind === '\\') continue; // No line end at the end of the file.
      lines.push(kind === '-' ? { line: old, side: 'old', text: rest } : { line: now, side: 'new', text: rest });
      if (kind !== '+') [old, oldLeft] = [old + 1, oldLeft - 1];
      if (kind !== '-') [now, newLeft] = [now + 1, newLeft - 1];
      continue;
    }
    if (text.startsWith('diff --git ')) files.set(paths[++index]!, (lines = []));
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) [old, oldLeft, now, newLeft] = [Number(hunk[1]), Number(hunk[2] ?? 1), Number(hunk[3]), Number(hunk[4] ?? 1)];
  }
  return files;
}
