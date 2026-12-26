import type { EngineHalf, GitFailure, Host } from '../../plugin-api/index.ts';
import type { Place } from '../../protocol/index.ts';
import { manifest, search as contract, type Found, type Question } from './contract.ts';

/** Lines that are shown. */
const MOST = 5000;
/** Characters that git may print. A few very long lines can be more than all the rest. */
const MOST_TEXT = 64 * 1024 * 1024;
/** Characters of one line, and how many of them stand before the first match. */
const LINE = 400;
const BEFORE = 80;

// Git marks each match with this colour, which no file will have by itself.
const COLOUR = '#fe0123 ul';
const START = '\x1b[4;38;2;254;1;35m';
const END = '\x1b[m';

const SETTINGS = ['-c', `color.grep.match=${COLOUR}`, ...['filename', 'separator', 'lineNumber', 'column', 'selected', 'context', 'function'].flatMap((one) => ['-c', `color.grep.${one}=normal`])];

/** Searches with `git grep`, which is in every git, knows what is ignored, and starts nothing of the project. */
export const searchPlugin = {
  manifest,
  contract,
  start(host: Host): EngineHalf<typeof contract> {
    return {
      calls: {},
      topics: {
        results: (question, send, refuse) => {
          const wrong = whatIsWrong(question);
          if (wrong) {
            send({ type: 'wrong', message: wrong });
            return () => {};
          }
          const ending = new AbortController();
          void (async () => {
            let room = MOST;
            for (const place of question.places) {
              const outcome = await searchIn(host, place, question, room, ending.signal, (found) => {
                room -= found.length;
                send({ type: 'found', found });
              });
              if (ending.signal.aborted) return;
              if (typeof outcome === 'object') return send({ type: 'wrong', message: outcome.wrong });
              if (outcome === 'cut') return send({ type: 'done', isCut: true });
            }
            send({ type: 'done', isCut: false });
          })().catch((error: unknown) => ending.signal.aborted || refuse(error));
          return () => ending.abort();
        },
      },
      stop: () => {},
    };
  },
};

function whatIsWrong({ text, only }: Question): string | null {
  if (/[\n\r\0]/.test(text)) return 'A search is for one line.';
  const outside = only.find((one) => one.replace(/^!/, '').split('/').includes('..') || /^!?\//.test(one));
  return outside === undefined ? null : `“${outside}” is not in this folder.`;
}

async function searchIn(host: Host, place: Place, question: Question, room: number, ended: AbortSignal, tell: (found: Found[]) => void): Promise<'all' | 'cut' | { wrong: string }> {
  const { folder } = await host.folderOf(place);
  const isInGit = await host.git(folder, ['rev-parse', '--git-dir']).then(() => true, () => false);
  const stopping = new AbortController();
  const signal = AbortSignal.any([ended, stopping.signal]);
  signal.throwIfAborted();

  let rest = '';
  let characters = 0;
  const saw = (text: string) => {
    if (signal.aborted) return;
    characters += text.length;
    const end = text.lastIndexOf('\n');
    const lines = end < 0 ? [] : (rest + text.slice(0, end)).split('\n');
    rest = end < 0 ? rest + text : text.slice(end + 1);
    const found = lines.flatMap((line) => foundIn(place, line) ?? []);
    if (found.length) tell(found.slice(0, room));
    room -= found.length;
    if (room < 0 || characters > MOST_TEXT) stopping.abort();
  };
  try {
    await host.git(folder, [...SETTINGS, 'grep', ...optionsFor(question, isInGit)], { isUtf8: true, signal, onText: saw });
  } catch (error) {
    if (stopping.signal.aborted) return 'cut';
    const { exitCode, said } = error as GitFailure;
    if (exitCode === 1) return 'all'; // Nothing was found.
    if (exitCode === 128 && question.isPattern && said.includes(question.text)) return { wrong: said.trim().replace(/^fatal: [^']*'.*': /, '') };
    throw error;
  }
  return room < 0 ? 'cut' : 'all';
}

function optionsFor({ text, isPattern, matchCase, wholeWord, only }: Question, isInGit: boolean): string[] {
  const [not, yes] = [only.filter((one) => one.startsWith('!')).map((one) => one.slice(1)), only.filter((one) => !one.startsWith('!'))];
  return [
    ...(isInGit ? ['--untracked'] : ['--no-index']),
    '--exclude-standard', '--no-textconv', '-I', '-n', '-z', '--color=always',
    '--no-column', '--no-full-name', // The settings of the user can have these on.
    isPattern ? '-P' : '-F', ...(matchCase ? [] : ['-i']), ...(wholeWord ? ['-w'] : []),
    '-e', text, '--',
    ...(yes.length ? yes.map((one) => `:()${one}`) : ['.']),
    ...not.map((one) => `:(exclude)${one}`),
    ...(isInGit ? [] : [':(exclude)*node_modules/*']),
  ];
}

/** From `path`, line number and text, with a zero between them. */
function foundIn(place: Place, line: string): Found | null {
  const [path, number, ...words] = line.split('\0');
  if (!path || !number || !words.length) return null;
  const pieces = words.join('\0').replace(/\r$/, '').split(START);
  let text = pieces.shift()!;
  const matches: Found['matches'] = [];
  for (const piece of pieces) {
    const end = piece.indexOf(END);
    matches.push([text.length, text.length + end]);
    text += piece.slice(0, end) + piece.slice(end + END.length);
  }
  if (!matches.length) return null; // The pattern is true for nothing, as in “a*”.
  const from = text.length > LINE ? Math.max(0, Math.min(matches[0]![0] - BEFORE, text.length - LINE)) : 0;
  const shown = text.slice(from, from + LINE);
  return {
    place, path, line: Number(number), text: shown,
    matches: matches.map(([start, end]): [number, number] => [start - from, Math.min(end - from, shown.length)]).filter(([start, end]) => start >= 0 && start < end),
  };
}
