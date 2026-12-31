import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { notAsTrusted } from '../src/engine/agents/antigravity-files.ts';
import { AntigravityGuard, type AgyCall } from '../src/engine/agents/antigravity-guard.ts';
import { readModels, usageOf } from '../src/engine/agents/antigravity-program.ts';
import { isAllowed, ruleAbout, userRules } from '../src/engine/agents/antigravity-rules.ts';
import { AntigravityReader } from '../src/engine/agents/antigravity-reader.ts';
import { AntigravityAgent } from '../src/engine/agents/antigravity.ts';
import { UNSTOPPED, type AgentAdapter, type Step, type TurnEvents, type TurnInput } from '../src/engine/agents/agent.ts';
import type { GivenFiles } from '../src/engine/agents/given-files.ts';
import { projectInstructions } from '../src/engine/agents/codex-instructions.ts';
import { readSettings, whatFolderBrings } from '../src/engine/folder.ts';
import type { ProblemError, Usage } from '../src/protocol/index.ts';

// What can be tested without the real `agy`. tests/real has the rest.

let folder: string;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-agy-')));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

const put = (path: string, text: string, mode = 0o644) => {
  mkdirSync(join(folder, path, '..'), { recursive: true });
  writeFileSync(join(folder, path), text, { mode });
};

const LIST = 'Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\ngemini-4-neon-low\tGemini Neon (Low)\ngemini-4-neon-xhigh\tGemini Neon (XHigh)\norchestrator\tOrchestrator (Neon)\n';

test('models and efforts come from its list, with what it does best first', () => {
  expect(readModels(LIST)).toEqual([
    { id: 'gemini-4-neon', name: 'Gemini Neon', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'xhigh', name: 'Extra high' }], defaultEffortId: 'high', hasPrice: true, withoutModes: [] },
    { id: 'orchestrator', name: 'Orchestrator (Neon)', efforts: [], defaultEffortId: null, hasPrice: false, withoutModes: [] },
  ]);
});

test.skipIf(existsSync('/opt/homebrew/bin/agy') || existsSync('/usr/local/bin/agy'))('a missing, old, new or signed-out Antigravity is said, with what to do', async () => {
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${folder}/bin:/usr/bin:/bin`);
  vi.stubEnv('HOME', folder);
  const describe = () => new AntigravityAgent(join(folder, 'data')).describe();
  expect(await describe()).toMatchObject({ problem: { code: 'agent-not-installed', fix: expect.stringContaining('antigravity.google') as string } });
  const standIn = (version: string, models: string) => put('bin/agy', `#!/bin/sh\n[ "$AGY_CLI_DISABLE_AUTO_UPDATE" = 1 ] || exit 3\n[ "$1" = --version ] && echo ${version} && exit\n${models}\n`, 0o755);
  standIn('1.6.4', `printf '${LIST.replaceAll('\n', '\\n').replaceAll('\t', '\\t')}'`);
  expect(await describe()).toMatchObject({ problem: null, warnings: [], defaultModelId: 'gemini-4-neon' });
  standIn('1.8.0', `printf 'a-low\\tA (Low)\\n'`);
  expect(await describe()).toMatchObject({ problem: null, warnings: [expect.stringContaining('1.8.0')] });
  standIn('1.4.0', '');
  expect(await describe()).toMatchObject({ problem: { code: 'agent-unavailable', fix: 'Run `agy update` in a terminal.' } });
  standIn('1.6.4', 'echo "Error: Please sign in to view available models." >&2; exit 1');
  expect(await describe()).toMatchObject({ problem: { code: 'agent-not-signed-in', fix: expect.stringContaining('agy login') as string } });
});

test.skipIf(existsSync('/opt/homebrew/bin/agy') || existsSync('/usr/local/bin/agy'))('only what is about signing in counts as signed out, and a refusal before the message leaves the message with Puffin', async () => {
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${folder}/bin:/usr/bin:/bin`);
  vi.stubEnv('HOME', folder);
  put('work/a.txt', 'a\n');
  const work = join(folder, 'work');
  /** Refuses one kind of request with this message, always with the same number. */
  const turnWith = async (method: string, message: string, ignores = 0) => {
    put('bin/agy', `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('1.6.4'); process.exit(); }
const looksAt = () => {
  const [{ PreInvocation }] = Object.values(JSON.parse(require('node:fs').readFileSync(process.argv.at(-1) + '/.agents/hooks.json', 'utf8')));
  require('node:child_process').spawnSync('/bin/sh', ['-c', PreInvocation[0].command], { input: JSON.stringify({ hookEventName: 'PreInvocation', conversationId: 'talk', rootConversationId: 'talk' }) });
};
let prompts = 0;
let rest = '';
process.stdin.on('end', () => process.exit()).on('data', (some) => {
  const lines = (rest + some).split('\\n');
  rest = lines.pop();
  for (const line of lines) {
    const { id, method } = JSON.parse(line);
    if (id === undefined) continue;
    if (method === 'session/prompt' && ++prompts > ${ignores}) looksAt();
    const answer = method === ${JSON.stringify(method)} ? { error: { code: -32000, message: ${JSON.stringify(message)} } }
      : { result: method === 'session/new' ? { sessionId: 'talk', modes: { availableModes: [{ id: 'default' }] } } : method === 'session/prompt' ? { stopReason: 'end_turn' } : {} };
    console.log(JSON.stringify({ jsonrpc: '2.0', id, ...answer }));
  }
});
`, 0o755);
    const sessions: (string | null)[] = [];
    const nothing = () => {};
    const events = { onMode: nothing, onNow: nothing, chosenModel: nothing, process: nothing, findStarted: () => Promise.resolve(), takeMessages: () => [], got: nothing, session: (id: string | null) => sessions.push(id) } as unknown as TurnEvents;
    const one = { id: 'one', name: 'one', access: 'change' as const, folder: work, origin: work, repository: null, hasCheckpoint: true, sandbox: false, settings: [], servers: [], allowRules: [] };
    const turn: TurnInput = { prompt: 'Hello', repositories: [one], about: null, notes: null, innerProjects: [], modelId: 'gemini-4-neon', effortId: 'low', modeId: 'ask', session: null, isRewound: false, team: null, signal: new AbortController().signal };
    const problem = await new AntigravityAgent(join(folder, 'data')).run(turn, events).then(() => null, (error: ProblemError) => error.problem);
    return { code: problem?.code ?? null, message: problem?.message, sessions };
  };
  expect(await turnWith('nothing', '')).toMatchObject({ code: null, sessions: ['talk', 'talk'] });
  // It can say that it is done without having looked at the message. That gets one more chance, and is never an answer.
  expect(await turnWith('nothing', '', 1)).toMatchObject({ code: null, sessions: ['talk', 'talk'] });
  expect(await turnWith('nothing', '', 2)).toMatchObject({ code: 'agent-failed', message: 'Antigravity ended without looking at your message.', sessions: [] }); // So Continue sends it again.
  expect(await turnWith('session/new', 'Authentication required')).toMatchObject({ code: 'agent-not-signed-in', sessions: [] });
  expect(await turnWith('session/set_config_option', 'Authentication required')).toMatchObject({ code: 'agent-not-signed-in', sessions: [] });
  expect(await turnWith('session/set_mode', 'The mode is not there')).toEqual({ code: 'agent-failed', message: 'Antigravity stopped: The mode is not there', sessions: [] });
});

test.skipIf(existsSync('/opt/homebrew/bin/agy') || existsSync('/usr/local/bin/agy')).each([
  ['a step', "hook('PreToolUse', { toolCall: { id: '1', name: 'read_file', args: { Path: 'a.txt' } } })", 1],
  ['new text', "hook('Stop', { fullyIdle: true }); text('step-1')", 1],
  ['a step of a helper', "hook('PreToolUse', { conversationId: 'helper', toolCall: { id: '1', name: 'read_file', args: { Path: 'a.txt' } } })", 2],
  ['only its end', "hook('Stop', { fullyIdle: true })", 2],
])('when its hook before the model does not reach Puffin, %s tells whether it read the message', async (_, does, times) => {
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${folder}/bin:/usr/bin:/bin`);
  vi.stubEnv('HOME', folder);
  put('work/a.txt', 'a\n');
  const work = join(folder, 'work');
  put('bin/agy', `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
if (process.argv.includes('--version')) { console.log('1.6.4'); process.exit(); }
const say = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const hook = (hookEventName, more) => {
  const hooks = Object.values(JSON.parse(readFileSync(process.argv.at(-1) + '/.agents/hooks.json', 'utf8')))[0];
  require('node:child_process').spawnSync('/bin/sh', ['-c', hooks.Stop[0].command], { input: JSON.stringify({ hookEventName, conversationId: 'talk', rootConversationId: 'talk', ...more }) });
};
const text = (messageId) => say({ method: 'session/update', params: { sessionId: 'talk', update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: 'Hi.' } } } });
let rest = '';
process.stdin.on('end', () => process.exit()).on('data', (some) => {
  const lines = (rest + some).split('\\n');
  rest = lines.pop();
  for (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    if (method === 'session/prompt') {
      appendFileSync(${JSON.stringify(join(folder, 'prompts'))}, params.prompt[0].text + '\\n');
      ${does};
    }
    say({ id, result: method === 'session/new' ? { sessionId: 'talk', modes: { availableModes: [{ id: 'default' }] } } : method === 'session/prompt' ? { stopReason: 'end_turn' } : {} });
  }
});
`, 0o755);
  const nothing = () => {};
  const sessions: (string | null)[] = [];
  const got: string[] = [];
  const events = { onMode: nothing, onNow: nothing, chosenModel: nothing, process: nothing, session: (id: string | null) => sessions.push(id), got: (text: string) => got.push(text), step: nothing, text: nothing, alive: nothing, findStarted: () => Promise.resolve(), takeMessages: () => [] } as unknown as TurnEvents;
  const one = { id: 'one', name: 'one', access: 'change' as const, folder: work, origin: work, repository: null, hasCheckpoint: true, sandbox: false, settings: [], servers: [], allowRules: [] };
  const turn: TurnInput = { prompt: 'Hello', repositories: [one], about: null, notes: null, innerProjects: [], modelId: 'gemini-4-neon', effortId: 'low', modeId: 'ask', session: null, isRewound: false, team: null, signal: new AbortController().signal };
  const problem = await new AntigravityAgent(join(folder, 'data')).run(turn, events).then(() => null, (error: ProblemError) => error.problem.message);
  expect(problem).toBe(times === 1 ? null : 'Antigravity ended without looking at your message.');
  expect(readFileSync(join(folder, 'prompts'), 'utf8')).toBe('Hello\n'.repeat(times));
  expect(got).toEqual(times === 1 ? ['Hello'] : []);
  // The next turn goes on in the conversation that has the message.
  expect(sessions.at(-1)?.split('@')[0]).toBe(does.includes('PreToolUse') || times === 1 ? 'talk' : undefined);
});

test.skipIf(existsSync('/opt/homebrew/bin/agy') || existsSync('/usr/local/bin/agy')).each(['reaches it', 'is stopped', 'goes again when nobody looked at it', 'goes again with the first when nobody looked at either'])('a message whose files are still being read while only a server is left %s', async (what) => {
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${folder}/bin:/usr/bin:/bin`);
  vi.stubEnv('HOME', folder);
  put('work/a.txt', 'a\n');
  const work = join(folder, 'work');
  // Its first turn only ends for the second message, because of its server. It says its last word while that is on its way.
  put('bin/agy', `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
if (process.argv.includes('--version')) { console.log('1.6.4'); process.exit(); }
const say = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const hook = (hookEventName, more) => {
  const hooks = Object.values(JSON.parse(readFileSync(process.argv.at(-1) + '/.agents/hooks.json', 'utf8')))[0];
  spawnSync('/bin/sh', ['-c', hooks.Stop[0].command], { input: JSON.stringify({ hookEventName, conversationId: 'talk', rootConversationId: 'talk', ...more }) });
};
let rest = '';
let first;
let ignores = ${what.startsWith('goes again')};
const ignoresFirst = ${what.includes('with the first')};
process.stdin.on('end', () => process.exit()).on('data', (some) => {
  const lines = (rest + some).split('\\n');
  rest = lines.pop();
  for (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    if (method !== 'session/prompt') { say({ id, result: method === 'session/new' ? { sessionId: 'talk', modes: { availableModes: [{ id: 'default' }] } } : {} }); continue; }
    appendFileSync(${JSON.stringify(join(folder, 'prompts'))}, params.prompt[0].text + '\\n');
    if (first === undefined) {
      first = id;
      if (!ignoresFirst) hook('PreInvocation');
      hook('PostToolUse', { toolCall: { id: '1', name: 'run_command', args: {} } });
      hook('Stop', { fullyIdle: false });
    } else (ignores ? (ignores = false) : hook('PreInvocation')), [first, id].forEach((one) => say({ id: one, result: { stopReason: 'end_turn' } }));
  }
});
`, 0o755);
  const nothing = () => {};
  const stopped = new AbortController();
  const waiting = ['See /beds.png'];
  const got: string[] = [];
  const events = { onMode: nothing, onNow: nothing, chosenModel: nothing, process: nothing, session: nothing, got: (text: string) => got.push(text), findStarted: () => Promise.resolve(), staysFor: () => Promise.resolve(true), takeMessages: () => waiting.splice(0) } as unknown as TurnEvents;
  const files = {
    namedIn: async (text: string) => {
      if (text !== 'Hello') {
        if (what === 'is stopped') stopped.abort();
        // Longer than Puffin takes to see that only a server is left, or shorter than it lets a stopped agent live.
        await new Promise((done) => setTimeout(done, what === 'is stopped' ? 300 : 2500));
      }
      return [];
    },
  } as unknown as TurnInput['files'];
  const one = { id: 'one', name: 'one', access: 'change' as const, folder: work, origin: work, repository: null, hasCheckpoint: true, sandbox: false, settings: [], servers: [], allowRules: [] };
  const turn: TurnInput = { prompt: 'Hello', repositories: [one], about: null, notes: null, innerProjects: [], modelId: 'gemini-4-neon', effortId: 'low', modeId: 'ask', session: null, isRewound: false, team: null, signal: stopped.signal, files };
  const problem = await new AntigravityAgent(join(folder, 'data')).run(turn, events).then(() => null, (error: ProblemError) => error.problem.code);
  expect(problem).toBe(what === 'is stopped' ? 'agent-failed' : null);
  expect(got).toEqual(what === 'is stopped' ? ['Hello'] : ['Hello', 'See /beds.png']);
  expect(readFileSync(join(folder, 'prompts'), 'utf8')).toBe({ 'is stopped': 'Hello\n', 'reaches it': 'Hello\nSee /beds.png\n', 'goes again with the first when nobody looked at either': 'Hello\nSee /beds.png\nHello\n\nSee /beds.png\n' }[what] ?? 'Hello\nSee /beds.png\nSee /beds.png\n');
});

test.skipIf(existsSync('/opt/homebrew/bin/agy') || existsSync('/usr/local/bin/agy')).each([
  // It only waits, so it is cancelled, and the message goes with what tells that nobody stopped it. Nothing new begins meanwhile.
  ['sleep 600', ['Hello', 'cancel', 'deny', `One\n\nTwo\n\n${UNSTOPPED}`]],
  // It writes. A cancel would leave that half done, so the messages only join the queue of Antigravity.
  ['npm run build', ['Hello', 'One\n\nTwo']],
  ['git status', ['Hello', 'One\n\nTwo']],
])('what the user does not want to wait with, while %s runs', async (command, expected) => {
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${folder}/bin:/usr/bin:/bin`);
  vi.stubEnv('HOME', folder);
  put('work/a.txt', 'a\n');
  const work = join(folder, 'work');
  const log = join(folder, 'log');
  put('bin/agy', `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
if (process.argv.includes('--version')) { console.log('1.6.4'); process.exit(); }
const note = (what) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(what) + '\\n');
const say = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const hook = (hookEventName, more) => {
  const hooks = Object.values(JSON.parse(readFileSync(process.argv.at(-1) + '/.agents/hooks.json', 'utf8')))[0];
  const command = hookEventName === 'PreToolUse' ? hooks.PreToolUse[0].hooks[0].command : hooks.Stop[0].command;
  return spawnSync('/bin/sh', ['-c', command], { input: JSON.stringify({ hookEventName, conversationId: 'talk', rootConversationId: 'talk', cwd: ${JSON.stringify(work)}, ...more }) }).stdout.toString();
};
const run = (id, CommandLine) => ({ toolCall: { id, name: 'run_command', args: { CommandLine } } });
let rest = '';
let first;
process.stdin.on('end', () => process.exit()).on('data', (some) => {
  const lines = (rest + some).split('\\n');
  rest = lines.pop();
  for (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (method === 'session/cancel') {
      note('cancel');
      note(JSON.parse(hook('PreToolUse', run('2', 'echo more > a.txt'))).decision);
      say({ id: first, result: { stopReason: 'cancelled' } });
    }
    if (id === undefined) continue;
    if (method !== 'session/prompt') { say({ id, result: method === 'session/new' ? { sessionId: 'talk', modes: { availableModes: [{ id: 'default' }] } } : {} }); continue; }
    note(params.prompt[0].text);
    hook('PreInvocation');
    if (first === undefined) {
      first = id;
      hook('PreToolUse', run('1', ${JSON.stringify(command)}));
      appendFileSync(${JSON.stringify(join(folder, 'at-work'))}, 'x');
    } else for (const one of [first, id]) say({ id: one, result: { stopReason: 'end_turn' } });
  }
});
`, 0o755);
  const nothing = () => {};
  const got: string[] = [];
  const waiting: string[] = [];
  let send: Parameters<TurnEvents['onNow']>[0]['send'] | undefined;
  const events = { onMode: nothing, onNow: (now: Parameters<TurnEvents['onNow']>[0]) => (send = now.send), chosenModel: nothing, process: nothing, session: nothing, step: nothing, text: nothing, alive: nothing, got: (text: string) => got.push(text), findStarted: () => Promise.resolve(), approve: () => Promise.resolve(true), takeMessages: () => waiting.splice(0) } as unknown as TurnEvents;
  const one = { id: 'one', name: 'one', access: 'change' as const, folder: work, origin: work, repository: null, hasCheckpoint: true, sandbox: false, settings: [], servers: [], allowRules: [] };
  const turn: TurnInput = { prompt: 'Hello', repositories: [one], about: null, notes: null, innerProjects: [], modelId: 'gemini-4-neon', effortId: 'low', modeId: 'ask', session: null, isRewound: false, team: null, signal: new AbortController().signal };
  const running = new AntigravityAgent(join(folder, 'data')).run(turn, events);
  await vi.waitFor(() => expect(existsSync(join(folder, 'at-work'))).toBe(true), { timeout: 20_000 });
  waiting.push('One', 'Two');
  send!('command'); // Whatever the engine saw, the adapter looks for itself.
  await running;
  expect(readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string)).toEqual(expected);
  expect(got).toEqual(['Hello', 'One', 'Two']);
});

test('the price counts the cache apart, and is not guessed', () => {
  const tokens = { inputTokens: 1000, outputTokens: 10, cachedReadTokens: 400, cachedWriteTokens: 100 };
  expect(usageOf('gemini-4-neon', tokens)).toEqual({ inputTokens: 1500, cachedTokens: 400, outputTokens: 10, dollars: expect.closeTo((1100 * 3 + 400 * 0.15 + 10 * 15) / 1e6, 12) as number });
  expect(usageOf('claude-opus-5-5', tokens).dollars).toBeNull();
  expect(usageOf('toString', tokens).dollars).toBeNull();
});

function reader() {
  const said: string[] = [];
  const steps = new Map<string, Step>();
  const uses: Usage[] = [];
  const events = { text: (_: string, piece: string) => said.push(piece), step: (key: string, step: Step) => steps.set(key, step), usage: (usage: Usage) => uses.push(usage), model: () => {}, alive: () => {}, chosenModel: () => {} };
  return { reader: new AntigravityReader(folder, [], events as unknown as TurnEvents, 'gemini-4-neon', 'Neon', () => false), said, steps, uses };
}
const chunk = (text: string, messageId = 'step-1') => ({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });

test('an error that comes as text is a problem and not an answer', () => {
  for (const [text, problem] of [
    ['agent executor error: generating and executing: Error 429, Message: busy, Status: X, Details: []', 'too busy'],
    ['agent executor error: generating and executing: Error 429, Message: You exceeded your current quota, Status: X, Details: []', 'limit is reached. You exceeded your current quota'],
    ['agent executor error: generating and executing: Error 400, Message: The input token count exceeds the maximum, Status: X, Details: []', 'too long'],
    ['There was a network issue connecting to the server, please try again.', 'lost the connection'],
    ['agent executor error: generating and executing: Error 401, Message: API key not valid, Status: X, Details: []', 'Nobody is signed in'],
    ['agent executor error: the MCP server tickets: Error 401, it wants a token', 'Antigravity stopped: the MCP server tickets'],
    ['The page answered Error 401 to the tool.', 'Antigravity stopped: The page answered Error 401'],
    ['Something else.', 'Something else.'],
  ]) {
    const { reader: one, said } = reader();
    one.update(chunk(`\n⚠ ${text}\n`));
    expect(() => one.ended('end_turn', false), text).toThrow(problem);
    expect(said).toEqual([]);
  }
  const { reader: full } = reader();
  full.update(chunk('\n⚠ agent executor error: generating and executing: Error 429, Message: You have reached your quota. Resets in 2h., Status: X, Details: []\n'));
  const before = Date.now();
  let problem: ProblemError['problem'] | undefined;
  try {
    full.ended('end_turn', false);
  } catch (error) {
    problem = (error as ProblemError).problem;
  }
  expect(problem?.code).toBe('agent-at-limit');
  expect(problem!.until! - before).toBeGreaterThanOrEqual(2 * 60 * 60_000);
  const { reader: one, said } = reader();
  one.update(chunk('⚠ Careful with this.'));
  one.ended('end_turn', false);
  expect(said).toEqual(['⚠ Careful with this.']);
  expect(() => one.ended('cancelled', false)).toThrow('stopped in the middle');
});

test('what was used adds up over the messages of a turn', () => {
  const { reader: one, uses } = reader();
  const use = (inputTokens: number) => one.update({ sessionUpdate: 'usage_update', _meta: { antigravity: { turnUsage: { inputTokens, outputTokens: 1, cachedReadTokens: 0, cachedWriteTokens: 0 } } } });
  use(100);
  use(250);
  one.ended('end_turn', false);
  use(300);
  use(100); // A message during the work begins again without an end.
  expect(uses.map((usage) => usage.inputTokens)).toEqual([100, 250, 550, 650]);
});

test('a command that Antigravity itself puts in the background has no known end', () => {
  const known: (boolean | undefined)[] = [];
  const events = { step: (_: string, { state }: Step, isEndKnown?: boolean) => state === 'done' && known.push(isEndKnown), alive: () => {}, chosenModel: () => {} };
  const one = new AntigravityReader(folder, [], events as unknown as TurnEvents, 'gemini-4-neon', 'Neon', () => false);
  for (const [id, rawOutput] of [['a', { output: 'Command exited with code 0.', exit_code: 0 }], ['b', { output: 'It goes on.' }], ['c', 'It goes on.']] as const) {
    one.start({ id, name: 'run_command', args: { CommandLine: 'git push' }, cwd: folder, helper: null });
    one.update({ sessionUpdate: 'tool_call_update', toolCallId: `x:${id}`, status: 'completed', rawOutput });
  }
  expect(known).toEqual([true, false, false]);
});

test('the output of a command is what the command said', () => {
  const { reader: one, steps } = reader();
  const command = (id: string, output: string, exit_code: number) => {
    one.start({ id, name: 'run_command', args: { CommandLine: id }, cwd: folder, helper: null });
    one.update({ sessionUpdate: 'tool_call_update', toolCallId: `x:${id}`, status: 'completed', rawOutput: { output, exit_code } });
    return steps.get(id);
  };
  expect(command('a', 'A pre-tool hook changed the arguments of this tool call before it ran. Changed: BypassSandbox.\n\nCommand exited with code 0.\n\nCommand output:\n10%\r100%\r\ndone\r\n', 0)).toMatchObject({ state: 'done', output: '100%\ndone\n' });
  expect(command('b', 'Command exited with code 1.\n\nNo output from the command.', 1)).toMatchObject({ state: 'failed', output: null });
});

function guard(modeId: string, answer = false, allow: 'none' | 'count' | 'rewritten' = 'none', rules: { allow?: string[]; deny?: string[]; denyElsewhere?: string[]; ask?: string[] } = {}, more: { isLook?: boolean; files?: GivenFiles } = {}) {
  const asked: string[] = [];
  const turn = { repositories: [{ id: 'one', name: 'one', access: 'change' as const, folder, origin: '/user/one', repository: null, hasCheckpoint: false, allowRules: [] }], sandbox: false, hookScripts: [], hasToken: false, places: { worktrees: [], closed: [] }, ...more };
  const one = new AntigravityGuard(turn, join(folder, 'data'), modeId, { approve: ({ title, reason }) => (asked.push(`${title}: ${reason}`), Promise.resolve(answer)) }, allow, { allow: [], deny: [], denyElsewhere: [], ask: [], ...rules }, () => 'helper');
  const call = (name: string, args: object): AgyCall => ({ id: 'x', name, args: { ...args }, cwd: folder, helper: null });
  return { one, asked, before: (name: string, args: object) => one.before(call(name, args)) };
}

test('while it looks, only reading goes on, and nobody is asked', async () => {
  const files = { folder: join(folder, 'all/mine'), all: join(folder, 'all'), namedIn: () => Promise.resolve([]) };
  for (const modeId of ['edits', 'full', 'auto']) {
    const { before, asked } = guard(modeId, true, 'count', { allow: ['command(*)', 'write_file(*)'] }, { isLook: true, files });
    const answers = async (calls: [string, object][]) => (await Promise.all(calls.map(([name, args]) => before(name, args)))).map((answer) => answer.do);
    const command = (CommandLine: string): [string, object] => ['run_command', { CommandLine }];
    const mcp = (ToolName: string): [string, object] => ['call_mcp_tool', { ServerName: 'puffin', ToolName, Arguments: {} }];
    expect(await answers([['read_file', { Path: join(folder, 'a.txt') }], ['read_file', { Path: join(files.folder, 'x.png') }], command('git diff'), command('git status && cat a.txt | head -3'), mcp('propose_answer'), ['update_steps', {}]]), modeId).not.toContain('refuse');
    const no: [string, object][] = [
      command('touch x'), command('git commit -am x'), command('git push'), command('curl http://example.com'), command('node x.js'), command('cat a.txt > b.txt'), ['run_command', { CommandLine: { a: 1 } }], ['read_file', { Path: join(files.all, 'other/x.png') }],
      ['write_file', { Path: join(folder, 'a.txt'), Content: 'x' }], ['edit_file', { Path: join(folder, 'a.txt'), Target: 'a', Replacement: 'b' }], ['search_web', { query: 'x' }], ['invoke_subagent', { Prompt: 'x' }], ['run_workflow', {}], ['schedule', {}], ['anything_new', {}], mcp('other'), ['call_mcp_tool', { ServerName: 'mine', ToolName: 'post', Arguments: {} }],
    ];
    for (const one of no) expect(await answers([one]), `${modeId} ${JSON.stringify(one)}`).toEqual(['refuse']);
    expect(asked).toEqual([]);
  }
});

test('a command or file name that cannot be read asks in every mode, and an empty command does not', async () => {
  for (const modeId of ['ask', 'edits', 'plan', 'auto', 'guarded', 'full']) {
    const { before, asked } = guard(modeId);
    for (const [name, args] of [['run_command', { CommandLine: { a: 'git push' } }], ['run_command', {}], ['write_file', { Path: ['x'], Content: 'x' }], ['read_file', { Path: null }]] as const) {
      expect(await before(name, args), `${modeId} ${name}`).toMatchObject({ do: 'refuse' });
      expect(asked.splice(0), modeId).toEqual([expect.stringContaining('cannot read what this does')]);
    }
    expect(await before('run_command', { CommandLine: '' }), modeId).not.toMatchObject({ do: 'refuse' });
    expect(asked).toEqual([]);
    if (modeId === 'ask' || modeId === 'edits' || modeId === 'plan') expect(await before('run_command', { CommandLine: ['git', 'push'] }), modeId).toMatchObject({ do: 'refuse' });
    asked.splice(0);
  }
});

test('a search on the web does not ask, as the texts of the modes say', async () => {
  for (const modeId of ['ask', 'plan']) {
    const { before, asked } = guard(modeId);
    expect(await before('search_web', { query: 'tide times' })).toEqual({ do: 'ask' });
    expect(asked).toEqual([]);
  }
});

test('input for a running command, a workflow and a tool that we do not know do not just go', async () => {
  const { before, asked } = guard('edits');
  expect(await before('manage_task', { Action: 'send_input', Input: 'git push' })).toMatchObject({ do: 'refuse', reason: expect.stringContaining('cannot check') as string });
  expect(await before('manage_task', { Action: 'list' })).toEqual({ do: 'ask' });
  expect(await before('run_workflow', { Script: 'x' })).toMatchObject({ do: 'refuse' });
  expect(await before('read_url', { Url: 'https://example.com' })).toMatchObject({ do: 'refuse' });
  expect(asked).toEqual([expect.stringContaining('Run a workflow: This script can do everything'), 'Use the tool read_url: null']);
  expect(await guard('full').before('run_workflow', { Script: 'x' })).toEqual({ do: 'ask' });
});

test('in Auto Puffin asks nothing, also not before a push: all is for the model that judges, and what it hands over is shown', async () => {
  const { one, before, asked } = guard('auto', true);
  // git does not work in the sandbox of Antigravity, so it runs outside, where the same model judges it.
  expect(await before('run_command', { CommandLine: 'git push' })).toEqual({ do: 'judge', outside: true });
  expect(await before('run_command', { CommandLine: 'git commit -m x' })).toEqual({ do: 'judge', outside: true });
  expect(await before('run_command', { CommandLine: 'node x.js' })).toEqual({ do: 'judge', outside: false });
  expect(asked).toEqual([]);
  expect(await one.onAsk('x', { CommandLine: 'node x.js', BypassSandbox: true })).toBe(true);
  expect(asked).toEqual(['Run a command: null']);
});

test('with a hook of the project everything comes past us again, and a question of a call that nobody saw is refused', async () => {
  const { one, before, asked } = guard('edits', false, 'rewritten');
  expect(await before('run_command', { CommandLine: 'ls' })).toEqual({ do: 'force_ask' });
  expect(await one.onAsk('x', { CommandLine: 'ls' })).toBe(true);
  expect(await one.onAsk('x', { CommandLine: 'git push' })).toBe(false);
  expect(asked).toHaveLength(1);
  expect(await one.onAsk('y', { CommandLine: 'ls' })).toBe(false);
});

test('files from which Antigravity starts things are named, and asked again when they change; skills are not', async () => {
  put('.git/HEAD', 'ref: refs/heads/main\n');
  put('.agents/skills/a/x.json', '{}');
  put('.agents/rules/a.md', 'x');
  const before = readSettings(folder).digest;
  put('.agents/hooks.json', '{}');
  put('.agents/plugins/p/mcp_config.json', '{}');
  put('.agents/agents/helper.md', 'x');
  expect(await whatFolderBrings(folder)).toMatchObject(['.agents/agents/helper.md', '.agents/hooks.json', '.agents/plugins/p/mcp_config.json'].map((name) => ({ kind: 'antigravity-settings', name })));
  const trusted = readSettings(folder).digest;
  expect(trusted).not.toBe(before);
  put('.agents/skills/a/x.json', '{"a":1}');
  expect(readSettings(folder).digest).toBe(trusted);
  put('.agents/hooks.json', '{ }');
  expect(readSettings(folder).digest).not.toBe(trusted);
});

test('a copy may lack such a file, but not have another one', () => {
  put('user/.git/HEAD', '');
  put('copy/.git', 'gitdir: x');
  put('user/.agents/hooks.json', '{}');
  const changed = () => notAsTrusted(join(folder, 'copy'), join(folder, 'user'));
  expect(changed()).toBeUndefined();
  put('copy/.agents/hooks.json', '{}');
  expect(changed()).toBeUndefined();
  put('copy/.agents/mcp_config.json', '{}');
  expect(changed()).toBe('.agents/mcp_config.json');
});

test('only the instructions that a copy lacks are passed on, because it reads the others itself', () => {
  put('user/AGENTS.md', 'in both');
  put('copy/AGENTS.md', 'in both');
  put('user/GEMINI.md', 'ignored by git');
  const copy = { folder: join(folder, 'copy'), repository: join(folder, 'copy'), origin: join(folder, 'user') };
  const text = projectInstructions(copy, { names: ['GEMINI.md'], isOnlyLeftOut: true });
  expect(text).toContain('ignored by git');
  expect(text).not.toContain('in both');
});

test('a deny rule of the user is about what the command starts, however it is written, and never about more', () => {
  const about = (rule: string, command: string) => ruleAbout([rule], { name: 'run_command', args: { CommandLine: command }, cwd: folder }, [])?.isCertain;
  for (const command of ['npm -v', 'npm', 'cd . && npm -v', 'A=1 npm -v', 'echo $(npm -v)', 'bash -c "npm -v"', 'env npm -v', '/opt/homebrew/bin/npm -v', '"npm" -v', 'n"p"m -v', 'ls | npm -v', 'xargs npm < x']) expect(about('command(npm)', command), command).toBe(true);
  for (const command of ['node -v', 'npmx -v', 'ls npm', 'echo npm']) expect(about('command(npm)', command), command).toBeUndefined();
  for (const command of ['$TOOL -v', 'echo "']) expect(about('command(npm)', command), command).toBe(false);
  expect([about('command(git log)', 'git  "log" -1'), about('command(git log)', 'git status'), about('command(*)', 'ls'), about('unsandboxed(npm)', 'npm -v')]).toEqual([true, undefined, true, true]);
  const pattern = 'command(regex:npm run (build|lint))';
  expect(['npm run build', 'cd x && npm run lint --fix', 'npm run test', 'npm run builds'].map((command) => about(pattern, command))).toEqual([true, true, undefined, undefined]);
  expect(about('command(regex:(?P<a>x))', 'ls')).toBe(false);
});

test('an allow rule counts only when it covers all of a command, as it is written', async () => {
  const allows = (rule: string, command: string) => isAllowed([rule], { name: 'run_command', args: { CommandLine: command }, cwd: folder }, []);
  for (const command of ['npm -v', '"npm" -v', 'npm test && npm run build', 'npm test | npm x', 'npm test 2>/dev/null']) expect(allows('command(npm)', command), command).toBe(true);
  for (const command of ['', 'node x', 'npm test && node x', 'npm test; $X', 'npm $(node x)', 'npm test > ~/.zshrc', 'A=1 npm test', 'sh -c "npm test"', 'env npm test', 'npmx', 'npm "']) expect(allows('command(npm)', command), command).toBe(false);
  expect([allows('command(*)', 'a; $B'), allows('command(npm test)', 'npm run x'), allows('command(regex:npm run (build|lint))', 'npm run lint'), allows('command(regex:npm run (build|lint))', 'npm run lint -- --fix'), allows('unsandboxed(npm)', 'npm x')]).toEqual([true, false, true, false, false]);
  const file = (rule: string, name: string) => isAllowed([rule], { name, args: { Path: 'src/a.txt' }, cwd: folder }, [{ folder, origin: folder }]);
  expect([file('write_file(src)', 'edit_file'), file('read_file(src)', 'read_file'), file('read_file(src)', 'write_file'), file('write_file(docs)', 'write_file')]).toEqual([true, true, false, false]);
  const { before, asked } = guard('ask', false, 'count', { allow: ['command(npm)'] });
  expect(await before('run_command', { CommandLine: 'npm test' })).toEqual({ do: 'ask' });
  expect(asked).toEqual([]);
  // Never in a plan, and not for a push.
  expect(await guard('plan', false, 'count', { allow: ['command(npm)'] }).before('run_command', { CommandLine: 'npm test' })).toMatchObject({ do: 'refuse' });
  expect(await guard('edits', false, 'count', { allow: ['command(git push)'] }).before('run_command', { CommandLine: 'git push' })).toMatchObject({ do: 'refuse' });
});

test('a deny rule about a file counts in the copy too, and one about reading also for writing', () => {
  const places = [{ folder, origin: '/user/one' }];
  const about = (rule: string, name: string, args: object) => ruleAbout([rule], { name, args: { ...args }, cwd: folder }, places)?.isCertain;
  for (const rule of ['read_file(secret)', 'read_file(/user/one/secret)', `read_file(${folder}/secret)`, 'read_file(*)']) for (const name of ['read_file', 'write_file', 'edit_file']) expect(about(rule, name, { Path: 'secret/a.txt' }), `${rule} ${name}`).toBe(true);
  expect([about('read_file(secret)', 'read_file', { Path: 'secrets.txt' }), about('write_file(secret)', 'read_file', { Path: 'secret/a.txt' })]).toEqual([undefined, undefined]);
  expect([about('mcp(shop/buy)', 'call_mcp_tool', { ServerName: 'shop', ToolName: 'buy' }), about('mcp(shop/*)', 'call_mcp_tool', { ServerName: 'shop', ToolName: 'buy' }), about('mcp(shop/buy)', 'call_mcp_tool', { ServerName: 'shop', ToolName: 'see' })]).toEqual([true, true, undefined]);
  expect([about('read_url(example.com)', 'read_url_content', { Url: 'https://www.example.com/a' }), about('read_url(example.com)', 'read_url_content', { Url: 'https://example.org' }), about('execute_url(example.com)', 'browser_subagent', { Task: 'look' })]).toEqual([true, undefined, false]);
});

test.each(['ask', 'edits', 'plan'])('in %s the deny and ask rules of the user hold, also where a hook of the project can change a command', async (mode) => {
  const { before, asked } = guard(mode, true, 'rewritten', { deny: ['command(npm)', 'command(regex:(?P<a>x))'], ask: ['command(git log)'] });
  expect(await before('run_command', { CommandLine: 'npm test' })).toMatchObject({ do: 'refuse', reason: expect.stringContaining('command(npm)') as string });
  expect(asked).toEqual([]);
  expect(await before('run_command', { CommandLine: 'ls' })).toEqual({ do: 'force_ask' });
  expect(asked).toEqual([expect.stringContaining('cannot be certain')]);
  const other = guard(mode, false, 'count', { ask: ['command(git log)'], deny: ['command(regex:(?P<a>x))'] });
  expect(await other.before('run_command', { CommandLine: 'git log' })).toMatchObject({ do: 'refuse' });
  expect(other.asked).toEqual(['Run a command: Your Antigravity settings ask about command(git log).']);
  // Nothing in its rules allows this one, and in Ask and Accept edits Puffin asks for that itself.
  expect(await other.before('run_command', { CommandLine: 'node x.js' })).toMatchObject({ do: 'refuse' });
  expect(other.asked).toHaveLength(2);
});

test('a deny rule holds in Auto and Full access too, also for a push that the user would be asked about', async () => {
  for (const mode of ['auto', 'full']) {
    const { before, asked } = guard(mode, true, 'none', { deny: ['command(git push)'] });
    expect(await before('run_command', { CommandLine: 'git push origin main' })).toMatchObject({ do: 'refuse' });
    expect(asked).toEqual([]);
  }
});

test('the rules come from all places where Antigravity keeps them', () => {
  put('antigravity-cli/settings.json', JSON.stringify({ permissions: { deny: ['command(a)'], ask: ['command(q)', 3] } }));
  put('config/config.json', JSON.stringify({ userSettings: { globalPermissionGrants: { deny: ['command(b)'] } } }));
  expect(userRules(folder)).toEqual({ hasAllow: false, allow: [], deny: ['command(a)', 'command(b)'], denyElsewhere: [], ask: ['command(q)'] });
  put('config/projects/default-cli-project.json', JSON.stringify({ permission_grants: { permission_grants: { allow: ['command(x)'], deny: ['command(c)'] } } }));
  put('config/projects/other.json', JSON.stringify({ permissionGrants: { permissionGrants: { deny: ['command(d)'] } } }));
  put('config/projects/broken.json', '{');
  expect(userRules(folder)).toEqual({ hasAllow: true, allow: ['command(x)'], deny: ['command(a)', 'command(b)', 'command(c)'], denyElsewhere: ['command(d)'], ask: ['command(q)'] });
  expect(userRules(join(folder, 'nothing'))).toEqual({ hasAllow: false, allow: [], deny: [], denyElsewhere: [], ask: [] });
});

test('no plugin can ask it something, because its model always has all its tools', () => {
  const agent: AgentAdapter = new AntigravityAgent(folder);
  expect(agent.answer).toBeUndefined();
  expect(agent.cannotAnswer).toContain('all its tools');
});

test('the tools about old branches do not ask here: one changes nothing, and the other asks by itself', async () => {
  for (const modeId of ['ask', 'edits', 'plan', 'auto', 'guarded']) {
    const { one, before, asked } = guard(modeId);
    for (const ToolName of ['list_branches', 'remove_branches']) {
      expect(await before('call_mcp_tool', { ServerName: 'puffin', ToolName, Arguments: {} }), `${modeId} ${ToolName}`).not.toMatchObject({ do: 'refuse' });
      expect(await one.onAsk('x', { ServerName: 'puffin', ToolName, Arguments: {} }), `${modeId} ${ToolName}`).toBe(true);
    }
    expect(asked).toEqual([]);
  }
});

test('the steps of the tools about old branches can be read', () => {
  const { reader: one, steps } = reader();
  one.start({ id: 'a', name: 'call_mcp_tool', args: { ServerName: 'puffin', ToolName: 'remove_branches', Arguments: { branches: ['fix/a'], where: 'remote' } }, cwd: folder, helper: null });
  expect(steps.get('a')).toMatchObject({ title: 'Ask to remove branches', detail: 'fix/a · remote' });
});
