import { stripVTControlCharacters } from 'node:util';
import type { Ran } from './run-command.ts';

// Compares two runs of the same tests in one copy, to see whether the second one fails in another way. When that
// is not certain it counts as new: a worker that looks for nothing costs less than a failure that nobody hears of.

/** What differs from run to run, or says how many passed. Small numbers stay: they can be what a test expected. */
const DIFFERS: [RegExp, string][] = [
  [/\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?/g, '#'],
  [/\b\d{1,2}:\d\d:\d\d(?:[.,]\d+)?\b/g, '#'],
  [/\b(localhost|127\.0\.0\.1|\[::1?\]|0\.0\.0\.0):\d+\b/g, '$1'], // A port.
  [/(?<![\w.)\]])\/(?:private\/)?(?:tmp|var\/folders)\/(?:[^\s/:'"()]+\/)+/g, ''], // Of the test itself.
  [/\b\d+(?:[.,]\d+)?\s?(?:ms|µs|us|ns|s|sec|secs|seconds?|m|min|mins|minutes?)\b/gi, '#'],
  [/\b0x[\da-f]+\b/gi, '#'],
  [/\b(?=[\da-f-]*\d)[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, '#'],
  [/\b\d+(?:\.\d+)?\s(?=(?:tests?\s)?(?:pass(?:ed|es|ing)?|ok|tests?|total|suites?|files?|assertions?|examples?|skipped|todo)\b)/gi, '# '],
  [/\b(pass|passed|tests|total|ran|duration_ms)(:?\s+)\d+(?:\.\d+)?\b(?!\s+(?:fail|error))/gi, '$1$2#'],
  [/\(\d+\)/g, '(#)'],
  [/\[\s*\d+(?:\/\d+|%)\s*\]/g, '[#]'],
  [/\bnot ok \d+/g, 'not ok'],
  [/\b(pid|process|port)(\W{1,2})\d+\b/gi, '$1$2#'],
  [/\b1[5-9]\d{8}(?:\d{3})?\b/g, '#'], // A time in seconds or milliseconds.
  [/\s+/g, ' '],
];
/** Lines about a test that passed. Never one that also names a failure. */
const PASSED = /^\s*(?:[✓✔√]|ok\b|pass(?:ed)?\b|--- pass\b)|(?:\.\.\.\s*ok|\bpassed)\s*(?:\[\s*\d+%\s*\]\s*)?$/i;
const FAILED = /\b(?:fail(?:ed|s|ures?|ing)?|errors?|broken|crashed|panic(?:ked)?|not ok)\b/i;
/** Such as "0 failed". */
const NONE = /\b(?:0|no) (?:fail(?:ed|ures?|ing)?|errors?)\b|\b(?:fail(?:ed|ures?|ing)?|errors?):? 0\b/gi;

/** What the run of `now` says that `before` does not say, as it was printed. */
export function newIn(now: Pick<Ran, 'output' | 'end'>, before: Pick<Ran, 'output' | 'end'>): string[] {
  const known = new Map<string, number>();
  for (const [, bare] of linesOf(before.output)) known.set(bare, (known.get(bare) ?? 0) + 1);
  const lines = linesOf(now.output);
  const added = lines.flatMap(([line, bare]) => {
    const left = known.get(bare) ?? 0;
    known.set(bare, left - 1);
    return left > 0 ? [] : [line];
  });
  if (!lines.length) added.push('The tests ended without saying why.');
  if (now.end !== before.end) added.push(`The tests ended with ${now.end ?? 'nothing known'}, and without your work with ${before.end ?? 'nothing known'}.`);
  return added;
}

const linesOf = (output: string): [string, string][] =>
  output.split(/\r?\n|\r/).flatMap((line): [string, string][] => {
    const plain = stripVTControlCharacters(line).trimEnd();
    const bare = DIFFERS.reduce((text, [what, instead]) => text.replace(what, instead), plain).trim();
    return bare && (!PASSED.test(plain) || FAILED.test(plain.replace(NONE, ''))) ? [[plain, bare]] : [];
  });
