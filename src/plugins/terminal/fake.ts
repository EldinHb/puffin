import type { EngineHalf, Host } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import { Followers } from '../followers.ts';
import { manifest, terminal as contract, type Terminal } from './contract.ts';

const PROMPT = '\x1b[32mgarden\x1b[0m % ';
/** Characters that may wait to be drawn, as the contract says. */
const MOST = 500_000;

interface Running {
  about: Terminal;
  columns: number;
  rows: number;
  /** All it showed. */
  text: string;
  line: string;
  /** Shown and not drawn yet. */
  waiting: number;
  /** What a program still has to say. */
  rest: string[];
  followers: Set<(value: { type: 'more'; text: string } | { type: 'ended'; code: number } | { type: 'size'; columns: number; rows: number; by: string }) => void>;
}

/** Plays a shell that says back what is typed. It knows `serve` (goes on until Control C), `flood` (3 MB) and `exit`. */
export const fakeTerminal = () => ({
  manifest,
  contract,
  start(host: Host): EngineHalf<typeof contract> {
    const open = new Map<string, Running>();
    let count = 0;
    const all = new Followers(() => ({ terminals: [...open.values()].map(({ about }) => about) }));
    const changed = () => {
      all.changed();
      host.changed();
    };
    const find = (id: string) => {
      const one = open.get(id);
      if (!one) throw new ProblemError('not-found', 'This terminal is closed.');
      return one;
    };
    const say = (one: Running, text: string) => {
      one.text += text;
      one.waiting += text.length;
      for (const send of one.followers) send({ type: 'more', text });
    };
    const goOn = (one: Running) => {
      while (one.rest.length && one.waiting < MOST) say(one, one.rest.shift()!);
    };
    const program = (one: Running, name: string | null) => {
      one.about = { ...one.about, program: name };
      changed();
    };
    const run = (one: Running, line: string) => {
      if (line === 'exit') {
        one.about = { ...one.about, endedWith: 0 };
        for (const send of one.followers) send({ type: 'ended', code: 0 });
        return changed();
      }
      if (line === 'serve') {
        say(one, 'Listening on http://localhost:5173\r\n');
        return program(one, 'serve');
      }
      if (line === 'flood') {
        one.rest = [...Array.from({ length: 300 }, (_, part) => `${part} ${'water '.repeat(1_660)}\r\n`), PROMPT];
        return goOn(one);
      }
      say(one, `${line && `You typed: ${line}\r\n`}${PROMPT}`);
    };

    return {
      calls: {
        open: ({ place, columns, rows }) => {
          const about: Terminal = { id: `terminal-${++count}`, place, startedAt: Date.now(), program: null, endedWith: null };
          open.set(about.id, { about, columns, rows, text: PROMPT, line: '', waiting: 0, rest: [], followers: new Set() });
          changed();
          return about;
        },
        write: ({ terminalId, text }) => {
          const one = find(terminalId);
          for (const key of one.about.endedWith === null ? text : '') {
            if (key === '\x03') {
              one.line = '';
              one.rest = [];
              say(one, `^C\r\n${PROMPT}`);
              if (one.about.program) program(one, null);
            } else if (one.about.program) say(one, key);
            else if (key === '\r') {
              const { line } = one;
              one.line = '';
              say(one, '\r\n');
              run(one, line.trim());
            } else if (key === '\x7f') {
              if (one.line) say(one, '\b \b');
              one.line = one.line.slice(0, -1);
            } else {
              one.line += key;
              say(one, key);
            }
          }
          return {};
        },
        resize: ({ terminalId, columns, rows, by }) => {
          const one = find(terminalId);
          Object.assign(one, { columns, rows });
          if (by !== undefined) for (const send of one.followers) send({ type: 'size', columns, rows, by });
          return {};
        },
        drawn: ({ terminalId, characters }) => {
          const one = find(terminalId);
          one.waiting = Math.max(0, one.waiting - characters);
          goOn(one);
          return {};
        },
        close: ({ terminalId }) => {
          find(terminalId);
          open.delete(terminalId);
          changed();
          return {};
        },
      },
      topics: {
        all: all.topic,
        screen: ({ terminalId }, send) => {
          const one = find(terminalId);
          // Whoever starts to look draws from here on; what an earlier window did not draw does not count any more.
          one.waiting = one.text.length > MOST ? MOST : one.text.length;
          send({ type: 'all', text: one.text.slice(-MOST), columns: one.columns, rows: one.rows, alone: one.followers.size === 0 });
          if (one.about.endedWith !== null) send({ type: 'ended', code: one.about.endedWith });
          one.followers.add(send);
          return () => void one.followers.delete(send);
        },
      },
      running: () => {
        const busy = [...open.values()].filter(({ about }) => about.program !== null).length;
        return busy ? [busy === 1 ? 'a program in a terminal' : `programs in ${busy} terminals`] : [];
      },
      stop: () => open.clear(),
    };
  },
});
