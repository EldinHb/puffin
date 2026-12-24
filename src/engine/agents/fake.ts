import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProblemError, type Agent } from '../../protocol/index.ts';
import type { AgentAdapter, Step, TurnEvents, TurnInput } from './agent.ts';

/** While a file with this name is in the data folder, where the engine runs, nobody is signed in. */
const SIGNED_OUT = 'signed-out';

/**
 * An agent that follows a script, for development and tests. It costs nothing and touches no files.
 * A word in the message chooses what it does; docs/development.md lists them.
 */
export class FakeAgent implements AgentAdapter {
  /** The time between two words, in milliseconds. */
  constructor(private readonly pace = 15) {}

  describe(): Promise<Agent> {
    const efforts = ['Low', 'Medium', 'High'].map((name) => ({ id: name.toLowerCase(), name }));
    return Promise.resolve({
      id: 'fake',
      name: 'Fake agent',
      models: [
        { id: 'fake-large', name: 'Fake Large', efforts, defaultEffortId: 'medium' },
        { id: 'fake-small', name: 'Fake Small', efforts: [], defaultEffortId: null },
      ],
      defaultModelId: 'fake-large',
      problem: existsSync(SIGNED_OUT)
        ? { code: 'agent-not-signed-in', message: 'Nobody is signed in to the fake agent.', fix: 'Sign in in a terminal. Puffin notices it by itself.' }
        : null,
    });
  }

  async run({ prompt, folder, modelId, effortId, signal }: TurnInput, events: TurnEvents) {
    if (!existsSync(folder)) {
      throw new ProblemError('folder-missing', `The folder ${folder} is gone.`, 'Put it back, then choose Continue.');
    }

    let count = 0;
    let words = 0;
    const report = () => {
      const inputTokens = 12_000 + words * 2;
      // The small model has no known price, so that the window can show that too.
      const dollars = modelId === 'fake-large' ? (inputTokens + words * 5) / 1_000_000 : null;
      events.usage({ inputTokens, cachedTokens: 10_000, outputTokens: words, dollars });
    };
    const say = async (text: string) => {
      const key = `text-${count++}`;
      for (const word of text.split(/(?<=\s)/)) {
        await sleep(this.pace, undefined, { signal });
        events.text(key, word);
        words++;
      }
      report();
    };
    const step = async (doing: Pick<Step, 'action' | 'title' | 'detail'>, output: string | null, ok = true) => {
      const key = `step-${count++}`;
      events.step(key, { ...doing, output: null, state: 'working' });
      await sleep(this.pace * 30, undefined, { signal });
      events.step(key, { ...doing, output, state: ok ? 'done' : 'failed' });
      for (const message of events.takeMessages()) await say(`You also wrote: “${message}”. I take that along.`);
    };

    if (prompt === null) return say('I picked up where I was. Everything is finished now.');
    const asks = (word: string) => prompt.toLowerCase().includes(word);

    if (asks('approval')) {
      await say('I need one more package for this.');
      const command = asks('long') ? LONG_COMMAND : 'npm install date-fns';
      const allowed = await events.approve({ title: 'Run a command', detail: command, reason: 'It downloads from the internet.', note: 'I need this to compare dates.' });
      if (!allowed) return say('Then I leave it out. Nothing was installed.');
      await step({ action: 'command', title: 'Run a command', detail: command }, 'added 1 package in 2s');
      return say('Installed. You can use it now.');
    }

    if (asks('push')) {
      const detail = 'git push origin main\n\nTo: https://example.com/garden-planner.git\nBranch: main\nCommits:\n  3f2c1aa Use the day of the garden\n  9fa0b1c Test for gardens in the east';
      const allowed = await events.approve({ title: 'Push 2 commits', detail, reason: 'Others can see these commits after this.' });
      return say(allowed ? 'Pushed. That is, it would be with a real agent.' : 'Then I leave the commits here.');
    }

    if (asks('question')) {
      const { choices, text } = await events.ask({
        question: 'Which days should the warning cover?',
        options: [
          { label: 'Tonight', description: 'One line, only when it matters.' },
          { label: 'The whole week', description: 'More to read, but you can plan.' },
        ],
        multiple: false,
      });
      return say(`Clear, I go with this: ${[...choices, text].filter(Boolean).join(', ')}.`);
    }

    if (asks('error')) {
      await say('Let me look at that.');
      await step({ action: 'command', title: 'Run the tests', detail: 'npm test' }, 'Error: connection reset', false);
      throw new ProblemError('agent-failed', 'The fake agent lost its connection.', 'Choose Continue to go on.');
    }

    if (asks('long')) return say(LONG_REPLY);

    await say('I will look at the code first.');
    await step({ action: 'search', title: 'Search', detail: 'frostWarning' }, 'src/frost/warning.ts\nsrc/frost/FrostBanner.tsx');
    await step({ action: 'read', title: 'Read a file', detail: 'src/frost/warning.ts' }, null);
    await step({ action: 'edit', title: 'Change a file', detail: 'src/frost/warning.ts' }, null);
    await step({ action: 'command', title: 'Run the tests', detail: 'npm test' }, '43 tests passed');
    await say(
      `Fixed. The warning used the date of the server; it now uses the time zone of the garden.\n\nYou asked: “${prompt}”. This was ${modelId}${effortId ? `, effort ${effortId}` : ''}.`,
    );
    events.result([
      { path: 'src/frost/warning.ts', added: 6, removed: 1 },
      { path: 'src/frost/warning.test.ts', added: 7, removed: 1 },
    ]);
  }
}

/** About eight seconds at the normal pace. The last line shows that nothing is missing. */
export const LONG_REPLY = [
  '# A long reply\n\nThis has **bold**, `code`, a [link](https://example.com) and a list:\n\n- one\n- two\n- three\n',
  '```ts\nexport function dayIn(timeZone: string, now: Date) {\n  return new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);\n}\n```\n',
  '| Zone | Day |\n| --- | --- |\n| Paris | Tuesday |\n| Tokyo | Wednesday |\n',
  ...Array.from(
    { length: 20 },
    (_, index) =>
      `Paragraph ${index + 1}. The garden is in one place and the server in another, so midnight does not come at the same moment for both of them.\n`,
  ),
  'This is the end of the long reply.',
].join('\n');

/** Too long to see at once, and with a character that turns the text after it around. */
const LONG_COMMAND = [
  "cat > notes.txt <<'END'",
  ...Array.from({ length: 40 }, (_, index) => `Line ${index + 1} of a long command.`),
  'END',
  'open report\u202Efdp.sh',
].join('\n');
