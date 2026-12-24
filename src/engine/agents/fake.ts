import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProblemError, type Agent } from '../../protocol/index.ts';
import type { ScriptedCopies } from '../scripted-copies.ts';
import { ADDRESS_REASON, type AgentAdapter, type Step, type TurnEvents, type TurnInput } from './agent.ts';

/** While a file with this name is in the data folder, where the engine runs, nobody is signed in. */
const SIGNED_OUT = 'signed-out';

const efforts = ['Low', 'Medium', 'High'].map((name) => ({ id: name.toLowerCase(), name }));

/** Three agents that can do different things, as the real ones. */
const KINDS = {
  fake: {
    name: 'Fake agent',
    models: [
      { id: 'fake-large', name: 'Fake Large', efforts, defaultEffortId: 'medium', hasPrice: true },
      { id: 'fake-small', name: 'Fake Small', efforts: [], defaultEffortId: null, hasPrice: false },
      { id: 'fake-mini-2', name: 'Fake Mini 2', efforts: [], defaultEffortId: null, hasPrice: false },
      { id: 'fake-mini-1', name: 'Fake Mini 1', efforts: [], defaultEffortId: null, hasPrice: false },
    ],
    warnings: [],
    takesMessages: true,
  },
  codex: {
    name: 'Fake Codex',
    models: [{ id: 'fake-codex', name: 'Fake Codex Model', efforts, defaultEffortId: 'medium', hasPrice: false }],
    warnings: [],
    takesMessages: true,
  },
  antigravity: {
    name: 'Fake Antigravity',
    models: [{ id: 'fake-gemini', name: 'Fake Gemini', efforts: [], defaultEffortId: null, hasPrice: true }],
    warnings: ['Puffin was not tested with this version.', 'Your own settings allow “npm *” without a question.'],
    takesMessages: false,
  },
} satisfies Record<string, Pick<Agent, 'name' | 'models' | 'warnings' | 'takesMessages'>>;

/**
 * An agent that follows a script, for development and tests. It costs nothing and touches no files.
 * A word in the message chooses what it does; docs/development.md lists them.
 */
export class FakeAgent implements AgentAdapter {
  /** The time between two words, in milliseconds. */
  constructor(
    private readonly pace = 15,
    private readonly id: keyof typeof KINDS = 'fake',
    private readonly copies?: ScriptedCopies,
  ) {}

  describe(): Promise<Agent> {
    const { models } = KINDS[this.id];
    return Promise.resolve({
      id: this.id,
      ...KINDS[this.id],
      defaultModelId: models[0]!.id,
      problem: existsSync(SIGNED_OUT)
        ? { code: 'agent-not-signed-in', message: 'Nobody is signed in to the fake agent.', fix: 'Sign in in a terminal. Puffin notices it by itself.' }
        : null,
    });
  }

  async run({ prompt, folder, modelId, effortId, signal }: TurnInput, events: TurnEvents) {
    const { models, takesMessages } = KINDS[this.id];
    const hasPrice = models.find((model) => model.id === modelId)?.hasPrice;
    let spent = 0;
    this.copies?.heard(folder, prompt ?? '');
    let count = 0;
    let words = 0;
    const report = () => {
      const inputTokens = 12_000 + words * 2;
      const dollars = hasPrice ? spent + (inputTokens + words * 5) / 1_000_000 : null;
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
    const step = async (doing: Pick<Step, 'action' | 'title' | 'detail' | 'note' | 'helper'>, output: string | null, ok = true) => {
      const key = `step-${count++}`;
      events.step(key, { ...doing, output: null, state: 'working' });
      await sleep(this.pace * 30, undefined, { signal });
      events.step(key, { ...doing, output, state: ok ? 'done' : 'failed' });
      for (const message of takesMessages ? events.takeMessages() : []) await say(`You also wrote: “${message}”. I take that along.`);
    };

    if (prompt === null) return say('I picked up where I was. Everything is finished now.');
    const asks = (word: string) => prompt.toLowerCase().includes(word);

    if (asks('helper')) {
      const ask = { action: 'other' as const, title: 'Ask the helper agent Explore', detail: 'Find where the time zone is set.', note: 'Find the time zone', output: null };
      events.step('helper', { ...ask, state: 'working' });
      await step({ action: 'search', title: 'Search the code', detail: 'timeZone', helper: 'Explore' }, 'src/garden.ts');
      await step({ action: 'read', title: 'Read a file', detail: 'src/garden.ts', helper: 'Explore' }, null);
      if (asks('approval')) await events.approve({ title: 'Run a command', detail: 'rm .env', reason: 'It deletes a file that no checkpoint has.', helper: 'Explore' });
      events.step('helper', { ...ask, output: 'It is set in src/garden.ts.', state: 'done' });
      return say('The helper found it in src/garden.ts.');
    }

    if (asks('approval')) {
      await say('I need one more package for this.');
      const command = asks('long') ? LONG_COMMAND : 'npm install date-fns';
      const allowed = await events.approve({ title: 'Run a command', detail: command, reason: 'It downloads from the internet.', note: 'I need this to compare dates.' });
      if (!allowed) return say('Then I leave it out. Nothing was installed.');
      await step({ action: 'command', title: 'Run a command', detail: command }, 'added 1 package in 2s');
      return say('Installed. You can use it now.');
    }

    if (asks('push')) {
      return say(await events.push({ branch: null, remote: null, force: asks('force') }));
    }

    if (asks('network')) {
      const ask = { title: 'Connect to a network address', detail: 'registry.npmjs.org', address: 'registry.npmjs.org', reason: ADDRESS_REASON };
      return say((await events.approve(ask)) ? 'I can reach it.' : 'Then I do it without.');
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

    if (asks('expensive')) {
      for (const part of ['first', 'second', 'third', 'last']) {
        await step({ action: 'command', title: 'Match plant names', detail: `the ${part} 700 rows` }, '700 rows matched');
        spent += 2;
        report();
      }
      return say('All rows are in.');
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
      { path: 'src/frost/warning.ts', added: 6, removed: 1, change: 'changed' },
      { path: 'src/frost/warning.test.ts', added: 7, removed: 1, change: 'changed' },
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
