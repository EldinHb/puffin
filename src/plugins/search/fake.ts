import type { EngineHalf } from '../../plugin-api/index.ts';
import { isIgnored, type FakeFiles } from '../fake-files.ts';
import { manifest, search as contract, type Found } from './contract.ts';

const MOST = 5000;

/** Searches the files that the fake of Files plays, in parts as the real one. */
export const fakeSearch = (all: FakeFiles, pace = 15) => ({
  manifest,
  contract,
  start(): EngineHalf<typeof contract> {
    return {
      calls: {},
      topics: {
        results: ({ places, text, isPattern, matchCase, wholeWord, only }, send) => {
          let pattern: RegExp;
          try {
            const source = isPattern ? text : text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            pattern = new RegExp(wholeWord ? `\\b(?:${source})\\b` : source, matchCase ? 'g' : 'gi');
          } catch (error) {
            send({ type: 'wrong', message: (error as Error).message });
            return () => {};
          }
          const isIn = (path: string) => !only.length || only.some((one) => path.startsWith(one.replace(/\*.*$/, '')));
          const found = places.flatMap((place) =>
            [...all.in(place)].filter(([path, words]) => words !== null && !isIgnored(path) && isIn(path)).flatMap(([path, words]) =>
              words!.split('\n').flatMap((line, index): Found[] => {
                const matches = [...line.matchAll(pattern)].filter(([match]) => match).map((match): [number, number] => [match.index, match.index + match[0].length]);
                return matches.length ? [{ place, path, line: index + 1, text: line, matches }] : [];
              }),
            ),
          );
          let at = 0;
          let timer: NodeJS.Timeout;
          const next = () => {
            const last = Math.min(found.length, MOST);
            if (at < last) send({ type: 'found', found: found.slice(at, Math.min((at += 500), last)) });
            if (at >= last) send({ type: 'done', isCut: found.length > MOST });
            else timer = setTimeout(next, pace);
          };
          timer = setTimeout(next, pace * 5);
          return () => clearTimeout(timer);
        },
      },
      stop: () => {},
    };
  },
});
