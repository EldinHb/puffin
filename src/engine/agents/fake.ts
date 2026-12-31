import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { ProblemError, toProblem, type Agent, type AgentMode, type SafeguardId } from '../../protocol/index.ts';
import { spawnRecorded } from '../leftovers.ts';
import type { ScriptedCopies } from '../scripted-copies.ts';
import { FakeTeam, withoutMarks } from './fake-team.ts';
import { atLimit } from './subscription.ts';
import { ADDRESS_REASON, GO_ON_EARLIER, HAS_OWN_AUTO, MODES, SENDS_REASON, type AgentAdapter, type Answered, type Ask, type Step, type TurnEvents, type TurnInput } from './agent.ts';

/** While a file with this name is in the data folder, where the engine runs, nobody is signed in. */
const SIGNED_OUT = 'signed-out';
/** While a file with this name is there, it lost the memory of every specialist. */
const FORGETS = 'forgets';
/** With this one it only says so, and its turns work. */
const SAYS_SIGNED_OUT = 'says-signed-out';
const notSignedIn = () => new ProblemError('agent-not-signed-in', 'Nobody is signed in to the fake agent.', 'Sign in in a terminal. Then choose Continue.');
/** While a file with this name is there, it is not installed. */
const NOT_INSTALLED = 'not-installed';
/** While a file with this name is there, Fake Codex does not answer, as an agent that takes long to start. */
const LATE = 'late';

/** While a file with this name is there too, the agent stops writing once it wrote the words in it. For tests that need a turn to last. */
const HOLD = 'hold';
const isHeld = (written: string) => {
  try {
    const words = readFileSync(HOLD, 'utf8');
    return words !== '' && written.trimEnd().endsWith(words);
  } catch {
    return false;
  }
};

const efforts = ['Low', 'Medium', 'High'].map((name) => ({ id: name.toLowerCase(), name }));

/** Three agents that can do different things, as the real ones. */
const KINDS = {
  fake: {
    name: 'Fake agent',
    models: [
      { id: 'fake-large', name: 'Fake Large', efforts, defaultEffortId: 'medium', hasPrice: true, withoutModes: [HAS_OWN_AUTO], strength: 'strong' as const },
      { id: 'fake-small', name: 'Fake Small', efforts: [], defaultEffortId: null, hasPrice: false, withoutModes: [{ modeId: 'auto', reason: 'Fake Small cannot judge by itself what is safe.' }], strength: 'everyday' as const },
      { id: 'fake-mini-2', name: 'Fake Mini 2', efforts: [], defaultEffortId: null, hasPrice: false, withoutModes: [HAS_OWN_AUTO] },
      { id: 'fake-mini-1', name: 'Fake Mini 1', efforts: [], defaultEffortId: null, hasPrice: false, withoutModes: [HAS_OWN_AUTO] },
    ],
    modes: MODES,
    defaultModeId: 'edits',
    warnings: [],
    takesMessages: true,
    subscription: { name: 'Max', windows: [{ name: '5 hours', usedPercent: 38 }, { name: 'Week', usedPercent: 91 }] },
  },
  codex: {
    name: 'Fake Codex',
    models: [{ id: 'fake-codex', name: 'Fake Codex Model', efforts, defaultEffortId: 'medium', hasPrice: false, withoutModes: [], strength: 'strong' as const }],
    // Other names for some of it, and no plan or auto.
    modes: [
      { id: 'read-only', name: 'Read only', kind: 'ask', description: 'Reads by itself, and asks before edits and commands.' },
      { id: 'workspace', name: 'Workspace', kind: 'edits', description: 'Changes project files and runs commands in its own sandbox.' },
      { id: 'full', name: 'Full access', kind: 'full', description: 'Asks nothing, also not before a push or a change to your own folder. Only the browser asks, once for each site where you signed in. Use it only where nothing can be lost.' },
    ],
    defaultModeId: 'workspace',
    warnings: [],
    takesMessages: true,
    subscription: { name: null, windows: [{ name: 'Week', usedPercent: 12 }] },
  },
  antigravity: {
    name: 'Fake Antigravity',
    models: [{ id: 'fake-gemini', name: 'Fake Gemini', efforts: [], defaultEffortId: null, hasPrice: true, withoutModes: [HAS_OWN_AUTO], strength: 'everyday' as const }],
    modes: MODES.map((mode) => ({ ...mode, onlyBetweenTurns: mode.id === 'auto' })),
    defaultModeId: 'edits',
    warnings: ['Puffin was not tested with this version.', 'Your own settings allow “npm *” without a question.'],
    takesMessages: false,
    staysOnline: true,
    subscription: undefined, // As the real one, which does not say.
  },
} satisfies Record<string, Pick<Agent, 'name' | 'models' | 'modes' | 'defaultModeId' | 'warnings' | 'takesMessages' | 'staysOnline'> & { subscription: unknown }>;

/**
 * An agent that follows a script, for development and tests. It costs nothing and touches no files.
 * A word in the message chooses what it does; docs/development.md lists them.
 */
export class FakeAgent implements AgentAdapter {
  private readonly team = new FakeTeam();

  /** The time between two words, in milliseconds. */
  constructor(
    private readonly pace = 15,
    readonly id: keyof typeof KINDS = 'fake',
    private readonly copies?: ScriptedCopies,
  ) {}

  /** As the real one, Fake Antigravity cannot. */
  get worksAlone() {
    return this.id !== 'antigravity';
  }

  readonly onlyLooks = true;

  get takesNow() {
    return KINDS[this.id].takesMessages;
  }

  /** As the real ones: only the first can be closed off. */
  get cannotAnswer() {
    return this.id === 'fake' ? undefined : 'always gives its model tools';
  }

  /** Plays the answer to a panel, by a word in the text: "slow" waits until it is stopped, and "limit" is at its limit. */
  get answer() {
    if (this.id !== 'fake') return undefined;
    return async ({ text, modelId, most, signal }: Ask): Promise<Answered> => {
      await sleep(text.includes('slow') ? 10 * 60_000 : this.pace * 20, undefined, { signal });
      if (text.includes('limit')) throw atLimit(KINDS.fake.name, 'You reached your limit.', Date.now() + 90 * 60_000);
      const words = `The fake agent read ${text.length} characters, and has nothing to add.`;
      return { text: words.slice(0, most), usage: { inputTokens: 400, cachedTokens: 0, outputTokens: 20, dollars: modelId === 'fake-large' ? 0.01 : null } };
    };
  }

  get mixesVoices() {
    return this.id === 'antigravity';
  }

  async describe(): Promise<Agent> {
    const { models, subscription } = KINDS[this.id];
    const now = Date.now();
    while (this.id === 'codex' && existsSync(LATE)) await sleep(50);
    return {
      id: this.id,
      ...KINDS[this.id],
      subscription: subscription && { ...subscription, windows: subscription.windows.map((one) => ({ ...one, resetsAt: now + (one.name === 'Week' ? 3 * 24 : 2) * 60 * 60 * 1000 })), readAt: now },
      defaultModelId: models[0]!.id,
      problem: existsSync(NOT_INSTALLED)
        ? { code: 'agent-not-installed', message: 'The fake agent is not installed.', fix: 'Install it. Puffin notices it by itself.' }
        : existsSync(SIGNED_OUT) || existsSync(SAYS_SIGNED_OUT) ? toProblem(notSignedIn()) : null,
    };
  }

  commands() {
    return Promise.resolve(this.id === 'antigravity' ? [] : [
      { name: 'review', description: 'Reviews the changes in this folder.', text: '/review' },
      { name: 'frost-notes', description: 'Writes notes for the next release. A skill of this project.', text: '/frost-notes' },
    ]);
  }

  /** Plays a specialist, by a word in the question. */
  private async look(question: string, tools: TurnInput['tools'] = [], say: (text: string) => Promise<void>, step: (doing: Pick<Step, 'action' | 'title' | 'detail'>, output: string | null) => Promise<void>) {
    await say('I look at the code first.');
    await step({ action: 'read', title: 'Read a file', detail: 'src/garden.ts' }, null);
    if (question.includes('slow')) for (let at = 0; at < 200; at++) await step({ action: 'read', title: 'Read a file', detail: 'src/readings.ts' }, null);
    if (question.includes('fails')) throw atLimit(KINDS[this.id].name, 'You reached your limit.', Date.now() + 90 * 60_000);
    if (question.includes('without the tool')) return say('It is clear.');
    const tool = tools.find(({ name }) => name === 'propose_answer')!;
    const isClear = question.includes('all is well');
    await tool.call(z.object(tool.input).parse({ answer: isClear ? 'It is clear.' : '', remarks: isClear ? [] : ['The button says “OK”. Write “Share this garden”.', 'After a click nothing happens. Show “Copied”.'] }) as never);
    await say('That was all.');
  }

  async run({ prompt: given, repositories, tools = [], modelId, effortId, modeId, team, signal, isLook, session, isSafeguardOn = () => true }: TurnInput, events: TurnEvents) {
    // Only who works for a lead: the others go on without a memory, as before.
    if (isLook || team?.role === 'worker' || team?.role === 'reviewer') {
      if (session !== null && existsSync(FORGETS)) {
        events.session(null);
        throw new ProblemError('agent-failed', `${KINDS[this.id].name} no longer has the memory of this chat.`, 'Choose Continue to go on without it.');
      }
      events.session(randomUUID());
    }
    const [{ folder, sandbox, allowRules }] = repositories;
    const { models, modes, takesMessages } = KINDS[this.id];
    let prompt = given;
    const hasPrice = models.find((model) => model.id === modelId)?.hasPrice;
    let spent = 0;
    if (existsSync(SIGNED_OUT)) throw notSignedIn();
    this.copies?.heard(folder, withoutMarks(given ?? ''));
    let mode = modeId;
    events.onMode((next) => {
      const chosen: AgentMode | undefined = modes.find(({ id }) => id === next);
      // The mode that the turn is in already is no change, also not Auto.
      if (chosen?.onlyBetweenTurns && next !== mode) return Promise.reject(new ProblemError('agent-failed', `${KINDS[this.id].name} can only go to ${chosen.name} between two turns.`, 'Wait until it is done, or stop it, and choose it then.'));
      mode = next;
      return Promise.resolve();
    });
    /** Asks, unless the mode of this moment says yes by itself. With Puffin's safeguards only for what one of them is about. */
    const approve = (ask: Parameters<TurnEvents['approve']>[0], safeguard?: SafeguardId) => {
      const isFree = mode === 'full' || mode === 'auto' || (mode === 'guarded' && !ask.address && !(safeguard && isSafeguardOn(safeguard)));
      return isFree ? Promise.resolve(true) : events.approve({ ...ask, inAuto: !ask.address });
    };
    events.chosenModel(modelId === 'fake-large' ? 'Fake Large' : 'Fake Small');
    // As Claude Code does with its smallest one.
    events.model(modelId === 'fake-large' || mode === 'plan' ? 'Fake Large' : 'Fake Small');
    let count = 0;
    let words = 0;
    /** The user wants what they wrote to be there now. It stops what it says or does, takes that, and goes on. */
    let isHurried = false;
    const report = () => {
      const inputTokens = 12_000 + words * 2;
      const dollars = hasPrice ? spent + (inputTokens + words * 5) / 1_000_000 : null;
      events.usage({ inputTokens, cachedTokens: 10_000, outputTokens: words, dollars });
    };
    const say = async (text: string) => {
      const key = `text-${count++}`;
      let written = '';
      for (const word of text.split(/(?<=\s)/)) {
        do await sleep(this.pace, undefined, { signal });
        while (isHeld(written) && !isHurried);
        if (isHurried) break;
        events.text(key, word);
        written += word;
        words++;
      }
      report();
      if (isHurried) await take();
    };
    const take = async () => {
      isHurried = false;
      for (const message of takesMessages ? events.takeMessages() : []) {
        events.got(message);
        await say(message.startsWith('<teammate-message>') ? `I take along what ${withoutMarks(message)}` : `You also wrote: “${message}”. I take that along.`);
      }
    };
    /** Something that takes a while: at least as long as `hold` has its words. Says whether the user did not want to wait for it. */
    const lasts = async (what: string) => {
      const until = Date.now() + this.pace * 500;
      while (!isHurried && (Date.now() < until || isHeld(what))) await sleep(this.pace, undefined, { signal });
      return isHurried;
    };
    // As the real ones: each can be given a message at once, but Fake Antigravity takes none during a turn.
    if (takesMessages) events.onNow({ stopsHelper: this.id === 'fake', send: () => void (isHurried = true) });
    const step = async (doing: Pick<Step, 'action' | 'title' | 'detail' | 'note' | 'helper'>, output: string | null, ok = true) => {
      const key = `step-${count++}`;
      events.step(key, { ...doing, output: null, state: 'working' });
      await sleep(this.pace * 30, undefined, { signal });
      events.step(key, { ...doing, output, state: ok ? 'done' : 'failed' });
      await take();
    };

    if (prompt === null && team?.role === 'worker') prompt = 'Go on with your task.';
    if (prompt === null) return say('I picked up where I was. Everything is finished now.');
    if (prompt.includes(GO_ON_EARLIER)) return say('I go on with what was stopped earlier. Everything is finished now.');
    if (prompt.startsWith('The user answers your question:')) return say('Then I change that now.');
    const asks = (word: string) => prompt.toLowerCase().includes(word);

    if (isLook && !team) return this.look(prompt.toLowerCase(), tools, say, step);

    // "ask Designer: Is it clear?" on a line of its own asks a specialist; several lines ask at the same time. "in your words: …" goes with it.
    const looks = [...prompt.matchAll(/^ask ([^:\n]+): (.+)$/gm)];
    if (looks.length) {
      await say('I ask first.');
      const tool = tools.find(({ name }) => name === 'ask_specialist');
      if (!tool) return say('There is nobody to ask.');
      const heard = await Promise.all(looks.map(([, specialist, question]) =>
        tool.call(z.object(tool.input).parse({ specialist, question, why: 'Another eye sees more.', user_words: /^in your words: (.+)$/m.exec(prompt)?.[1] ?? null }) as never).then((answer) => withoutMarks(typeof answer === 'string' ? answer : answer.text), (error: unknown) => {
          signal.throwIfAborted();
          return (error as Error).message;
        })));
      return say(`I heard: ${heard.join(' And: ')}`);
    }

    if (team && (await this.team.play(folder, withoutMarks(prompt), team, { say, step, approve, ask: (question) => events.ask(question) }))) return;

    // "browser: click 3" and other lines use the tools of the browser; without them it looks at a page and clicks.
    if (asks('browser')) {
      const lines = prompt.split('\n').flatMap((line) => /^browser: (\w+) ?(.*)$/.exec(line)?.slice(1, 3) ?? []);
      const asked = lines.length ? lines : ['open', '{"address":"http://localhost:3000/garden"}', 'click', '{"number":1}'];
      for (let at = 0; at < asked.length; at += 2) {
        const tool = tools.find(({ name }) => name === `browser_${asked[at]}`);
        if (!tool) return say('There is no browser here.');
        const answer = await tool.call(z.object(tool.input).parse(JSON.parse(asked[at + 1] || '{}')) as never).catch((error: unknown) => {
          signal.throwIfAborted();
          return (error as Error).message;
        });
        events.text(`browser ${at}`, `${typeof answer === 'string' ? answer : answer.text}${typeof answer !== 'string' && answer.picture ? '\n(with a picture)' : ''}`);
      }
      return;
    }

    // "plugin: moss_find {}" uses a tool of a plugin, and "plugin: ?" says which there are. The same for "studio: check".
    if (/^(plugin|studio): /m.test(prompt)) {
      for (const [, of, name, given] of prompt.matchAll(/^(plugin|studio): (\S+) ?(.*)$/gm)) {
        const tool = tools.find((one) => one.name === `${of}_${name}`);
        if (!tool) {
          await say(tools.flatMap((one) => (one.name.startsWith(`${of}_`) ? [one.name] : [])).join(', ') || `There is no tool of a ${of} here.`);
          continue;
        }
        const answer = await tool.call(z.object(tool.input).parse(JSON.parse(given || '{}')) as never).catch((error: unknown) => {
          signal.throwIfAborted();
          return (error as Error).message;
        });
        await say(typeof answer === 'string' ? answer : answer.text);
      }
      return;
    }

    // "call the branch fix/frost" proposes that name, and goes on as otherwise.
    const [, branch] = /call the branch (\S+)/i.exec(prompt) ?? [];
    if (branch) events.commitMessage('Warn about frost on the day of the garden', undefined, branch);

    if (mode === 'plan') {
      await say('I look around first, and change nothing.');
      await step({ action: 'read', title: 'Read a file', detail: 'src/frost/warning.ts' }, null);
      for (let wish = ''; ;) {
        const answer = await events.plan({ text: PLAN + (wish && `\n\nChanged as you asked: ${wish}`) });
        if (answer.text) events.got(answer.text);
        if (answer.modeId !== null) {
          mode = answer.modeId;
          await say(answer.text ? `I start, and keep this in mind: ${answer.text}` : 'I start with the plan.');
          break;
        }
        wish = answer.text ?? 'nothing yet';
        await say('I change the plan.');
      }
    }

    if (asks('repository')) {
      await say('The server is in another repository, so I need that one too.');
      const own = folder.replace(/-copies\/.*$/, ''); // Beside the user's folder, not beside the copy.
      const added = await events.repository({ folder: join(dirname(own), 'greenhouse-api'), access: asks('only read') ? 'read' : 'change', note: 'The API that gives the time zone is there.' });
      return say(added ? `I can work in ${added.name} now${added.access === 'read' ? ', and only read there' : ''}.` : 'Then I stay in this one.');
    }

    // Each takes a while, for messages that are sent meanwhile. A build writes, so nobody can end it halfway; a wait only waits.
    if (asks('long build') || asks('long wait')) {
      const detail = asks('long build') ? 'npm run build' : 'sleep 600';
      const doing = { action: 'command' as const, title: 'Run a command', detail };
      events.step('long', { ...doing, output: null, state: 'working' });
      const isCut = await lasts(detail);
      events.step('long', { ...doing, output: isCut ? 'Ended to give the agent your message.' : 'Done.', state: isCut ? 'failed' : 'done' });
      await take();
      return say('That command is over.');
    }
    if (asks('long thought')) {
      await lasts('long thought');
      await take();
      return say('I thought it over.');
    }
    if (asks('long helper')) {
      const ask = { action: 'other' as const, title: 'Ask the helper agent Explore', detail: 'Read every file.', note: 'Read every file', isHelper: true };
      const doing = { action: 'read' as const, title: 'Read a file', detail: 'src/readings.ts', helper: 'Explore' };
      events.step('helper', { ...ask, output: null, state: 'working' });
      events.step('helped', { ...doing, output: null, state: 'working' });
      const isCut = await lasts('long helper');
      events.step('helped', { ...doing, output: null, state: isCut ? 'failed' : 'done' });
      events.step('helper', { ...ask, output: isCut ? 'The helper agent ended before it was done.' : 'It read them all.', state: isCut ? 'failed' : 'done' });
      await take();
      return say('The helper is over.');
    }

    if (asks('helper')) {
      const ask = { action: 'other' as const, title: 'Ask the helper agent Explore', detail: 'Find where the time zone is set.', note: 'Find the time zone', output: null };
      events.step('helper', { ...ask, state: 'working' });
      await step({ action: 'search', title: 'Search the code', detail: 'timeZone', helper: 'Explore' }, 'src/garden.ts');
      await step({ action: 'read', title: 'Read a file', detail: 'src/garden.ts', helper: 'Explore' }, null);
      if (asks('approval')) await approve({ title: 'Run a command', detail: 'rm .env', reason: 'It deletes a file that no checkpoint has.', helper: 'Explore' }, 'lost');
      events.step('helper', { ...ask, output: 'It is set in src/garden.ts.', state: 'done' });
      return say('The helper found it in src/garden.ts.');
    }

    // "leave running: npm run dev" starts that for real, in the background. Without a command it is a server on a free port.
    if (asks('leave running')) {
      const commands = [...prompt.matchAll(/^leave running: (.+)$/gm)].map(([, command]) => command!);
      const shell = spawnRecorded('/bin/sh', [], { cwd: existsSync(folder) ? folder : tmpdir() }, (pid) => events.process(pid));
      shell.stdin.on('error', () => {}); // It was stopped.
      const gone = once(shell, 'exit');
      for (const [at, command] of (commands.length ? commands : [SERVER]).entries()) {
        const doing = { action: 'command' as const, title: 'Run a command', detail: `${command} &`, output: null };
        events.step(`program-${at}`, { ...doing, state: 'working' });
        shell.stdin.write(`${command} > /dev/null 2>&1 < /dev/null &\n`);
        await sleep(300, undefined, { signal });
        events.step(`program-${at}`, { ...doing, state: 'done' });
      }
      await events.findStarted();
      shell.stdin.end();
      await gone;
      return say('It is running.');
    }

    if (asks('approvals')) {
      for (const detail of [LONG_COMMAND, 'cd /Users/someone/Projects/garden-planner/packages/website && npm run build', 'cat > notes.txt <<EOF\nThe day of the garden\nEOF']) {
        if (!(await approve({ title: 'Run a command', detail, reason: null }))) await say('Then I go on without it.');
      }
      return say('That was all.');
    }

    if (asks('approval')) {
      await say('I need one more package for this.');
      const command = asks('long') ? LONG_COMMAND : 'npm install date-fns';
      const rules = ['npm install *'];
      const always = asks('long') ? undefined : { rule: 'any single `npm install …` command, in this project', rules, onChosen: () => {} };
      const isKnown = always && rules.every((rule) => allowRules.includes(rule));
      const allowed = isKnown || await approve({ title: 'Run a command', detail: command, reason: 'It downloads from the internet.', note: 'I need this to compare dates.', always });
      if (!allowed) return say('Then I leave it out. Nothing was installed.');
      await step({ action: 'command', title: 'Run a command', detail: command }, 'added 1 package in 2s');
      return say('Installed. You can use it now.');
    }

    if (asks('push') && !sandbox) {
      const branch = asks('own branch') ? 'frost' : 'main';
      const detail = `git push${asks('force') ? ' --force' : ''} origin ${branch}`;
      const { chatRules } = repositories[0];
      const rules = ['push https://example.com/acme/garden'];
      const forChat = chatRules && mode === 'guarded' && branch !== 'main' && !asks('force') ? { rule: 'pushes to acme/garden', rules, onChosen: () => void chatRules.push(...rules) } : undefined;
      const isChosen = forChat !== undefined && rules.every((rule) => chatRules!.includes(rule));
      if (!isChosen && !(await approve({ title: 'Run a command', detail, reason: `It pushes to a remote. ${SENDS_REASON}`, forChat }, 'push'))) return say('Then I do not push.');
      await step({ action: 'command', title: 'Run a command', detail }, `To example.com:garden.git\n   1a2b3c4..5d6e7f8  ${branch} -> ${branch}`);
      return say('Pushed.');
    }
    if (asks('push')) {
      return say(await events.push({ branch: null, remote: null, force: asks('force') }));
    }

    if (asks('network')) {
      const ask = { title: 'Connect to a network address', detail: 'registry.npmjs.org', address: 'registry.npmjs.org', reason: ADDRESS_REASON };
      return say((await approve(ask)) ? 'I can reach it.' : 'Then I do it without.');
    }

    // "ask later" asks without waiting, and works on; with "slowly" long enough to answer meanwhile. "take back <id>" takes one back.
    const later = async (name: string, given: object) => {
      const tool = tools.find((one) => one.name === name);
      if (!tool) return 'I cannot ask here.';
      return await tool.call(z.object(tool.input).parse(given) as never).then((answer) => (typeof answer === 'string' ? answer : answer.text), (error: unknown) => (error as Error).message);
    };
    // "clean up branches" asks to remove three old ones, and with ": a, b" those; with "here" or "remote" before the colon only there. "list branches" says which there are.
    const cleanUp = /^clean up branches(?: (here|remote))?(?:: (.+))?$/im.exec(prompt);
    if (cleanUp) {
      const [, where = 'both', names = 'fix/old-day, tidy-beds, try/drip-lines'] = cleanUp;
      await say('I look at your branches first.');
      return say(await later('remove_branches', { branches: names.split(',').map((name) => name.trim()), where: where.toLowerCase() }));
    }
    if (asks('list branches')) return say(await later('list_branches', {}));
    const [, taken] = /^take back (\S+)/m.exec(prompt) ?? [];
    if (taken) return say(await later('take_back_question', { id: taken, reason: 'You already said it in other words.' }));
    if (asks('ask later')) {
      await say('I look at the old readings.');
      const heard = await later('ask_without_waiting', {
        question: asks('second') ? 'Which unit should the export use?' : 'How long should old readings stay?',
        options: asks('second') ? [{ label: 'Celsius' }, { label: 'Fahrenheit' }] : [{ label: '30 days', description: 'Small, and enough for a month.' }, { label: 'A year', description: 'You can compare seasons.' }],
        multiple: false,
        meanwhile: asks('second') ? 'I write Celsius.' : 'I keep them for 30 days.',
      });
      for (let at = 0; at < (asks('slowly') ? 40 : 1); at++) await step({ action: 'read', title: 'Read a file', detail: 'src/readings.ts' }, null);
      return say(heard.startsWith('The user sees') ? 'They go after 30 days now.' : heard);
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

    // "use up the limit" ends at the limit of the subscription, for two hours; with "shortly" for two seconds, and with "for good" without an end.
    if (asks('use up the limit')) {
      await say('Let me look at that.');
      throw atLimit(KINDS[this.id].name, '', asks('for good') ? null : Date.now() + (asks('shortly') ? 2000 : 2 * 60 * 60_000));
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
    if (mode === 'ask' && !(await approve({ title: 'Change a file', detail: 'src/frost/warning.ts\n\n- const zone = server.zone;\n+ const zone = garden.zone;', reason: null }))) {
      return say('Then I leave the file as it is.');
    }
    await step({ action: 'edit', title: 'Change a file', detail: 'src/frost/warning.ts' }, null);
    if (mode === 'ask' && !(await approve({ title: 'Run a command', detail: 'npm test', reason: null, byAgent: true }))) return say('Fixed, but not tested.');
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

const SERVER = `node -e "require('http').createServer((_, answer) => answer.end('Hello garden')).listen(0, '127.0.0.1')"`;

const PLAN = `## Use the time zone of the garden

1. Change \`dayIn\` in \`src/frost/warning.ts\`, so that it takes the zone of the garden.
2. Add a test with a garden in Tokyo.
3. Run all tests.`;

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
