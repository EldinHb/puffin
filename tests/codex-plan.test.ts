import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import type { TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { CodexAgent } from '../src/engine/agents/codex.ts';

// The settings with which Puffin starts Codex when a plan is carried out in another mode, with a stand-in for `codex app-server`.

vi.mock('../src/engine/agents/hook-check.ts', async (original) => ({ ...(await original()), checkHook: () => Promise.resolve() }));

let folder: string;
beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'puffin-codex-plan-')));
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', join(folder, 'web')]);
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/** Writes down what it is asked, and gives a plan in the first turn of all. */
const standIn = (log: string, isSteered = false, refusesFirst = false) => `#!${process.execPath}
const fs = require('node:fs');
if (process.argv[2] === '--version') { console.log('codex-cli 0.177.4'); process.exit(); }
const command = JSON.parse(/command=("(?:[^"\\\\]|\\\\.)*")/.exec(process.argv.join(' '))[1]);
const hooks = ['preToolUse', 'postToolUse'].map((eventName) => ({ key: eventName, eventName, source: 'sessionFlags', command, currentHash: 'h', trustStatus: 'trusted', enabled: true }));
const send = (message) => console.log(JSON.stringify(message));
const log = ${JSON.stringify(log)};
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const isFirst = !fs.existsSync(log) || !fs.readFileSync(log, 'utf8').includes('"turn/start"');
  fs.appendFileSync(log, JSON.stringify({ method, params }) + '\\n');
  const started = { thread: { id: 'T1' }, activePermissionProfile: { id: 'puffin' } };
  const results = { 'config/read': { config: {} }, 'hooks/list': { data: [{ hooks }] }, 'thread/start': started, 'thread/resume': started, 'turn/start': { turn: { id: 'U1' } } };
  const isRefused = ${refusesFirst} && method === 'turn/steer' && fs.readFileSync(log, 'utf8').split('"turn/steer"').length === 2;
  send(isRefused ? { id, error: { code: -1, message: 'Not now.' } } : { id, result: results[method] ?? {} });
  // It refuses the first message, and its turn goes on for a moment.
  if (isRefused) return setTimeout(() => send({ method: 'turn/completed', params: { threadId: 'T1', turn: { id: 'U1', status: 'completed' } } }), 500);
  if (${isSteered}) {
    const steers = fs.readFileSync(log, 'utf8').split('"turn/steer"').length - 1;
    // The next turn is for what it did not show to have.
    if ((method === 'turn/steer' && steers === 2) || (method === 'turn/start' && !isFirst)) send({ method: 'turn/completed', params: { threadId: 'T1', turn: { id: 'U1', status: 'completed' } } });
    return;
  }
  if (method !== 'turn/start') return;
  if (isFirst) send({ method: 'item/completed', params: { threadId: 'T1', item: { type: 'plan', id: 'p', text: 'The plan' } } });
  send({ method: 'turn/completed', params: { threadId: 'T1', turn: { id: 'U1', status: 'completed' } } });
}).on('close', () => process.exit());
`;

/** A stand-in in a folder of its own, and what a turn with it takes. `asked` is all that it was asked. */
function standInAs(name: string, { sandbox = false, isSteered = false, refusesFirst = false, more = {} }: { sandbox?: boolean; isSteered?: boolean; refusesFirst?: boolean; more?: Partial<TurnEvents> } = {}) {
  const bin = join(folder, name);
  mkdirSync(bin);
  const log = join(bin, 'asked');
  writeFileSync(join(bin, 'codex'), standIn(log, isSteered, refusesFirst), { mode: 0o755 });
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
  vi.stubEnv('HOME', folder);
  const web = join(folder, 'web');
  // Each one by name: the adapter copies them into an object of its own.
  const quiet = ['alive', 'text', 'step', 'ownStep', 'mode', 'onMode', 'onNow', 'session', 'process', 'result', 'usage', 'subscription', 'model', 'chosenModel', 'got', 'commitMessage'];
  const events = {
    ...Object.fromEntries(quiet.map((name) => [name, () => {}])),
    takeMessages: () => [],
    staysFor: () => Promise.resolve(false),
    findStarted: () => Promise.resolve(),
    ...more,
  } as unknown as TurnEvents;
  const input: TurnInput = {
    repositories: [{ id: 'one', name: 'web', access: 'change', folder: web, origin: web, repository: web, hasCheckpoint: true, sandbox, settings: [], servers: [], allowRules: [] }],
    innerProjects: [],
    about: '',
    notes: null,
    team: null,
    tools: [{ name: 'browser_click', description: 'Clicks.', input: {}, call: () => Promise.resolve('Clicked.') }],
    prompt: 'Make a plan.',
    modelId: 'small',
    effortId: null,
    modeId: 'plan',
    session: null,
    isRewound: false,
    signal: new AbortController().signal,
  };
  const asked = () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { method: string; params: Record<string, never> });
  return { input, events, asked, run: (given = input) => new CodexAgent(join(folder, 'data')).run(given, events) };
}

/** A turn in Plan mode, of which the plan is agreed to with this mode. Returns all that Codex was asked. */
async function carriedOutIn(modeId: string, { sandbox = false } = {}) {
  const { run, asked } = standInAs(`${modeId}-${sandbox}`, { sandbox, more: { plan: () => Promise.resolve({ modeId, text: 'And test it.' }) } });
  await run();
  return asked();
}

test('a message with a picture that takes a moment still arrives before the one written after it', async () => {
  let picture: () => void = () => {};
  const read = new Promise<void>((resolve) => (picture = resolve));
  const waiting: string[] = [];
  let send: ((stops: null) => void) | undefined;
  const turn = standInAs('steered', { isSteered: true, more: { onNow: (now) => (send = now.send), takeMessages: () => waiting.splice(0) } });
  const files = { namedIn: async (text: string) => (text.startsWith('first') ? read.then(() => []) : []) };
  const done = turn.run({ ...turn.input, modeId: 'edits', files: files as unknown as TurnInput['files'] });
  /** It takes what waits as soon as its turn has begun. */
  const tell = (message: string) => {
    waiting.push(message);
    return vi.waitFor(() => {
      send!(null);
      expect(waiting).toEqual([]);
    });
  };
  await tell('first, with a picture');
  await tell('second');
  // The second has nothing to wait for of its own.
  await new Promise((resolve) => setTimeout(resolve, 200));
  picture();
  await done;
  const steered = turn.asked().filter(({ method }) => method === 'turn/steer').map(({ params }) => (params as unknown as { input: { text: string }[] }).input[0]!.text);
  expect(steered).toEqual(['first, with a picture', 'second']);
});

test.each([false, true])('a message that Codex refuses during its turn still comes before the one written after it, also when that one waits for a picture: %s', async (hasPicture) => {
  const waiting: string[] = [];
  let send: ((stops: null) => void) | undefined;
  const turn = standInAs(`refuses-${hasPicture}`, { isSteered: true, refusesFirst: true, more: { onNow: (now) => (send = now.send), takeMessages: () => waiting.splice(0) } });
  let isRead = false;
  // The picture is still being read when the turn of Codex ends.
  const files = { namedIn: (text: string) => (hasPicture && text === 'second' && !isRead ? ((isRead = true), new Promise(() => {})) : Promise.resolve([])) };
  const done = turn.run({ ...turn.input, modeId: 'edits', files: files as unknown as TurnInput['files'] });
  for (const message of ['first', 'second']) {
    waiting.push(message);
    await vi.waitFor(() => {
      send!(null);
      expect(waiting).toEqual([]);
    });
  }
  await done;
  const asked = turn.asked();
  expect(asked.filter(({ method }) => method === 'turn/steer')).toHaveLength(1);
  expect(turns(asked)[1]!.input[0]!.text).toMatch(/first[\s\S]*second/);
});

type Config = { config: { mcp_servers: { puffin: { tools?: object } } } };
const reviewed = (asked: Awaited<ReturnType<typeof carriedOutIn>>, method: string) => asked.filter((one) => one.method === method).map(({ params }) => (params as unknown as Config).config.mcp_servers.puffin.tools);
const turns = (asked: Awaited<ReturnType<typeof carriedOutIn>>) => asked.filter((one) => one.method === 'turn/start').map(({ params }) => params as unknown as { approvalsReviewer: string; input: { text: string }[] });

test('a plan that is carried out in Auto starts Codex again, so that its check also judges the tools of Puffin', async () => {
  const asked = await carriedOutIn('auto');
  expect(reviewed(asked, 'thread/start')).toEqual([undefined]);
  expect(reviewed(asked, 'thread/resume')).toEqual([{ browser_click: { approval_mode: 'auto' } }]);
  const [planned, carried] = turns(asked);
  expect(planned!.approvalsReviewer).toBe('user');
  expect(carried!.approvalsReviewer).toBe('auto_review');
  expect(carried!.input[0]!.text).toBe('I agree with the plan. Carry it out.\n\nAnd test it.');
});

test.each(['edits', 'full'])('a plan that is carried out in “%s” goes on in the same thread', async (modeId) => {
  const asked = await carriedOutIn(modeId);
  expect(asked.filter((one) => one.method === 'thread/resume')).toEqual([]);
  expect(turns(asked)).toHaveLength(2);
});

test('with a sandbox the thread is ready for Auto from the start, and goes on', async () => {
  const asked = await carriedOutIn('auto', { sandbox: true });
  expect(reviewed(asked, 'thread/start')).toEqual([{ browser_click: { approval_mode: 'auto' } }]);
  expect(asked.filter((one) => one.method === 'thread/resume')).toEqual([]);
});
