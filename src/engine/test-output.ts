import { stripVTControlCharacters } from 'node:util';

// Compares what two runs of the same tests printed, to see whether the second one fails in another way.

/** What differs from run to run, or says how many passed. Small numbers stay: they can be what a test expected. */
const DIFFERS: [RegExp, string][] = [
  [/\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?/g, '#'],
  [/\b\d{1,2}:\d\d:\d\d(?:[.,]\d+)?\b/g, '#'],
  [/(?:\b[a-z]+:\/\/|(?<![\w.)\]]))\/(?:[^\s/:'"()]+\/)+/gi, ''], // The folder of a file.
  [/(?<=\w):\d+(?::\d+)?\b/g, ''], // A line, or a port.
  [/\bline \d+/gi, 'line'],
  [/\b\d+(?:[.,]\d+)?\s?(?:ms|µs|us|ns|s|sec|secs|seconds?|m|min|mins|minutes?)\b/gi, '#'],
  [/\b0x[\da-f]+\b/gi, '#'],
  [/\b(?=[\da-f-]*\d)[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, '#'],
  [/\b\d+(?:\.\d+)?\s(?=(?:tests?\s)?(?:pass(?:ed|es|ing)?|ok|tests?|total|suites?|files?|assertions?|examples?|skipped|todo)\b)/gi, '# '],
  [/\b(pass|passed|tests|total|ran|duration_ms)(:?\s+)\d+(?:\.\d+)?\b(?!\s+(?:fail|error))/gi, '$1$2#'],
  [/\(\d+\)/g, '(#)'],
  [/\[\s*\d+(?:\/\d+|%)\s*\]/g, '[#]'],
  [/\bnot ok \d+/g, 'not ok'],
  [/\b\d{5,}\b/g, '#'], // A process, a time, a port.
  [/\s+/g, ' '],
];
/** Lines about a test that passed. */
const PASSED = /^\s*(?:[✓✔√]|ok\b|pass(?:ed)?\b|--- pass\b)|^(?!.*\d (?:failed|errors?)\b).*(?:\.\.\.\s*ok|\bpassed)\s*(?:\[\s*\d+%\s*\]\s*)?$/i;

/** The lines of `output` that say something that `before` does not say, as they were printed. */
export function newIn(output: string, before: string): string[] {
  const known = new Set(linesOf(before).map(([, bare]) => bare));
  return linesOf(output).flatMap(([line, bare]) => (known.has(bare) ? [] : [line]));
}

const linesOf = (output: string): [string, string][] =>
  output.split(/\r?\n|\r/).flatMap((line): [string, string][] => {
    const plain = stripVTControlCharacters(line).trimEnd();
    const bare = DIFFERS.reduce((text, [what, instead]) => text.replace(what, instead), plain).trim();
    return bare && !PASSED.test(plain) ? [[plain, bare]] : [];
  });
