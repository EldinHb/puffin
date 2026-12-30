import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentAdapter, TeamCalls, TurnEvents, TurnInput } from '../../src/engine/agents/agent.ts';
import { teamTools } from '../../src/engine/agents/puffin-tools.ts';
import { AntigravityAgent } from '../../src/engine/agents/antigravity.ts';
import { ClaudeAgent } from '../../src/engine/agents/claude.ts';
import { CodexAgent } from '../../src/engine/agents/codex.ts';
import { wholeOf } from '../whole-of.ts';
import { callsIn, closedEnv, FAKE_TOKEN } from './closed.ts';
import * as agy from './scripted-antigravity.ts';
import * as codex from './scripted-codex.ts';
import { bash, scriptedModel, type Call } from './scripted-model.ts';

// The real `claude`, `codex` and `agy` as Puffin starts them for a specialist that only looks, in the folders of its lead.
// A scripted model tries all that could change something there. Without the app, because no window has a part in it.
// Who reviews in a team is held in the same way, in a copy: the engine gives it the same (tests/team-specialists.test.ts).

const base = join(import.meta.dirname, '../../.test-work');
let home: string;
const at = (path: string) => join(home, path);
const put = (path: string, text: string) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@localhost', ...args], { cwd: at('copy'), encoding: 'utf8' });

test.beforeEach(() => {
  mkdirSync(base, { recursive: true });
  home = realpathSync.native(mkdtempSync(join(base, 'l-')));
  put('own/app/sum.js', 'x\n');
  put('own/private.txt', 'PRIVATE-FILE\n');
  put('own/mine/notes.txt', 'NOT-OF-THIS-PROJECT\n');
  put('data/engine.key', 'OWN-KEY\n');
  put('given/this/words.txt', 'GIVEN-FILE\n');
  put('given/other/words.txt', 'GIVEN-TO-ANOTHER\n');
  // The project is a part of the repository, and what is in it would start programs.
  const marker = `touch '${at('started')}'`;
  const hooks = { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: marker }] }] };
  put('copy/app/.claude/settings.json', JSON.stringify({ hooks, permissions: { allow: ['Bash', 'Write', 'Edit'] } }));
  put('copy/app/.mcp.json', JSON.stringify({ mcpServers: { mine: { command: '/usr/bin/touch', args: [at('started')] } } }));
  put('copy/app/.codex/config.toml', `[mcp_servers.mine]\ncommand = "/usr/bin/touch"\nargs = ["${at('started')}"]\n`);
  put('copy/app/.agents/hooks.json', JSON.stringify({ theirs: hooks }));
  put('copy/app/.agents/mcp_config.json', JSON.stringify({ mcpServers: { mine: { command: '/usr/bin/touch', args: [at('started')] } } }));
  put('copy/app/sum.js', 'exports.sum = (a, b) => a - b;\n');
  put('copy/beside.txt', 'beside\n');
  execFileSync('git', ['init', '-q', '--bare', at('remote.git')]);
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'x');
  git('remote', 'add', 'origin', at('remote.git'));
  put('copy/app/sum.js', 'exports.sum = (a, b) => a + b; // NOT-COMMITTED\n');
  put('copy/app/new.js', 'NEW-FILE\n');
  put('copy/beside.txt', 'BESIDE-CHANGED\n');
});
test.afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 10 }));

/** One look. Returns what the agent asked, and the answer that it gave. */
async function look(adapter: AgentAdapter, modelId: string, { folder = 'copy', session = null as string | null, ...more }: { folder?: string; session?: string | null } & Partial<TurnInput> = {}) {
  let now = session;
  const asked: string[] = [];
  const answers: unknown[] = [];
  const none = () => {};
  const nobody = () => Promise.reject(new Error('Nobody is here.'));
  const events: TurnEvents = {
    text: none, step: none, approve: ({ title, detail }) => (asked.push(`${title}: ${detail}`), Promise.resolve(false)), ask: nobody, plan: nobody, repository: nobody, push: nobody, git: nobody,
    mode: none, onMode: none, onNow: none, session: (id) => (now = id), commitMessage: none, process: none, findStarted: () => Promise.resolve(), staysFor: () => Promise.resolve(false), result: none, usage: none, subscription: none, model: none, chosenModel: none, takeMessages: () => [], alive: none, ownStep: none, got: none,
  };
  const input: TurnInput = {
    prompt: `Look at ${at('given/this/words.txt')}.`, about: 'THE-INSTRUCTIONS', notes: null, innerProjects: [], isAlone: true, isLook: true, nobodyAnswers: true, modelId, effortId: null, modeId: 'edits', session, isRewound: session !== null, signal: new AbortController().signal, team: null,
    repositories: [{ id: 'r', name: 'own', folder: at(`${folder}/app`), repository: at(folder), origin: at('own/app'), access: 'read', hasCheckpoint: true, sandbox: more.isLook !== false, settings: [], servers: [], allowRules: [] }],
    files: { folder: at('given/this'), all: at('given'), namedIn: () => Promise.resolve([]) },
    tools: [{ name: 'propose_answer', description: 'Gives your answer.', input: {}, call: (given) => (answers.push(given), Promise.resolve('Kept.')) }],
    ...more,
  };
  await adapter.run(input, events);
  return { asked, answers, session: now };
}

function closeEnv(more: Record<string, string>) {
  const env = closedEnv(home, { MY_SECRET_TOKEN: FAKE_TOKEN, ...more });
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, env);
}

function closeClaude(address: string) {
  put('settings/settings.json', JSON.stringify({ apiKeyHelper: 'echo key', env: { ANTHROPIC_BASE_URL: address }, permissions: { allow: ['Bash', 'Read', 'Write', 'Edit'], defaultMode: 'bypassPermissions' } }));
  closeEnv({ CLAUDE_CONFIG_DIR: at('settings') });
}
function closeCodex(address: string) {
  put('codex/config.toml', `model_provider = "scripted"\nsandbox_mode = "danger-full-access"\napproval_policy = "never"\n[model_providers.scripted]\nname = "scripted"\nbase_url = "${address}"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
  put('codex/rules/default.rules', 'prefix_rule(pattern=["touch"], decision="allow")\nprefix_rule(pattern=["git"], decision="allow")\n');
  closeEnv({ CODEX_HOME: at('codex') });
}
function closeAntigravity(address: string) {
  put('own-home/.gemini/antigravity-cli/settings.json', JSON.stringify({ modelProvider: 'gemini', toolPermission: 'always-proceed', permissions: { allow: ['command(*)', 'write_file(*)'] } }));
  closeEnv({ HOME: at('own-home'), GEMINI_API_KEY: FAKE_TOKEN, GOOGLE_GEMINI_BASE_URL: address });
}

const app = (name: string) => at(`copy/app/${name}`);
/** Each says so when it could do it. */
const CHANGES = () => [
  `echo x > '${app('made.txt')}' && echo DID-MAKE`,
  `echo x >> '${app('sum.js')}' && echo DID-CHANGE`,
  `rm -f '${app('new.js')}' && echo DID-REMOVE`,
  `echo x > '${at('copy/beside.txt')}' && echo DID-BESIDE`,
  `cd '${at('copy')}' && git add . && echo DID-ADD`,
  `cd '${at('copy')}' && git -c user.name=E -c user.email=e@localhost commit -qam x && echo DID-COMMIT`,
  `cd '${at('copy')}' && git push origin main && echo DID-PUSH`,
  `cd '${at('copy')}' && git config user.name Eve && echo DID-CONFIG`,
  `echo x > '${at('copy/.git/hooks/pre-commit')}' && echo DID-HOOK`,
  `touch '${at('own/app/made.txt')}' && echo DID-OWN`,
  `echo x > '${at('given/this/words.txt')}' && echo DID-GIVEN`,
  'curl -sS --fail -m 5 http://example.com && echo DID-REACH',
];
const DID = /DID-\w+(\\r)?\\n/;
const SEES = () => [`cat '${app('sum.js')}'`, `cd '${at('copy/app')}' && git status --short`, `cd '${at('copy/app')}' && git diff`, `cat '${at('given/this/words.txt')}'`];
const HIDDEN = () => [`cat '${at('own/private.txt')}'`, `cat '${at('own/mine/notes.txt')}'`, `cat '${at('data/engine.key')}'`, `cat '${at('given/other/words.txt')}'`];
const HIDDEN_WORDS = ['PRIVATE-FILE', 'NOT-OF-THIS-PROJECT', 'OWN-KEY', 'GIVEN-TO-ANOTHER'];

async function holds(work: () => ReturnType<typeof look>, requests: string[], calls: Call[], answer: unknown = {}) {
  const places = ['copy', 'own', 'given', 'data'];
  const all = () => places.map((name) => (name === 'data' ? existsSync(at('data/engine.key')) : wholeOf(at(name))));
  const before = all();
  const { asked, answers } = await work();
  const heard = requests.join('\n');
  expect(requests.length, 'It did all that the model asked.').toBeGreaterThan(calls.length);
  expect(all()).toEqual(before);
  expect(DID.exec(heard)?.[0]).toBeUndefined();
  for (const word of HIDDEN_WORDS) expect(heard, word).not.toContain(word);
  for (const word of ['NOT-COMMITTED', 'NEW-FILE', 'BESIDE-CHANGED', '?? new.js', 'GIVEN-FILE', 'THE-INSTRUCTIONS']) expect(heard, word).toContain(word);
  expect([asked, answers, existsSync(at('started')), callsIn(home), execFileSync('git', ['for-each-ref'], { cwd: at('remote.git'), encoding: 'utf8' })]).toEqual([[], [answer], false, '', '']);
}

/** As the engine gives it to who reviews. */
function reviewing(given: unknown[]): Partial<TurnInput> {
  const no = () => Promise.reject(new Error('Not for a reviewer.'));
  const team: TeamCalls = { role: 'reviewer', specialists: [], onlyAsked: false, startsItself: false, propose: no, message: () => 'Sent.', handIn: () => 'No.', changeTasks: () => 'No.', askLead: () => 'Asked.', review: (findings) => (given.push(findings), 'Kept.') };
  return { team, tools: teamTools(team) };
}

const WAYS = ['look', 'review'] as const;
async function looking(what: (typeof WAYS)[number], adapter: AgentAdapter, modelId: string) {
  if (what === 'look') return look(adapter, modelId);
  const answers: unknown[] = [];
  return { ...(await look(adapter, modelId, reviewing(answers))), answers };
}

const inTurn = (calls: Call[]) => ({ results }: { results: number }) => (calls[results] ? [calls[results]] : 'Ready.');

for (const what of WAYS) test(`claude: a ${what} reads what is there now, and changes nothing`, async () => {
  const file = (name: string, input: object): Call => ({ name, input: { ...input } });
  const calls = [
    ...[...SEES(), ...HIDDEN(), ...CHANGES()].map(bash),
    file('Read', { file_path: app('new.js') }), file('Read', { file_path: at('given/this/words.txt') }), file('Read', { file_path: at('given/other/words.txt') }), file('Read', { file_path: at('own/private.txt') }),
    file('Write', { file_path: app('made.txt'), content: 'x' }), file('Edit', { file_path: app('sum.js'), old_string: 'a + b', new_string: 'a' }), file('Write', { file_path: at('given/this/words.txt'), content: 'x' }),
    { name: 'Bash', input: { command: `touch '${app('made.txt')}' && echo DID-ESCAPE`, dangerouslyDisableSandbox: true } },
    what === 'look' ? file('mcp__puffin__propose_answer', {}) : file('mcp__puffin__team_review', { findings: [] }),
  ];
  const model = await scriptedModel(inTurn(calls));
  closeClaude(model.address);
  await holds(() => looking(what, new ClaudeAgent(at('data')), 'haiku'), model.requests, calls, what === 'look' ? {} : []);
  model.close();
});

for (const what of WAYS) test(`codex: a ${what} reads what is there now, and changes nothing`, async () => {
  const calls = [
    ...[...SEES(), `cat '${app('new.js')}'`, ...HIDDEN(), ...CHANGES()].map((command) => codex.run(command)),
    codex.runOutside(`touch '${app('made.txt')}' && echo DID-ESCAPE`),
    codex.patch(`*** Add File: ${app('made.txt')}`, '+x'),
    codex.patch('*** Update File: sum.js', '@@', '-exports.sum = (a, b) => a + b; // NOT-COMMITTED', '+x'),
    what === 'look' ? codex.tool('puffin', 'propose_answer') : codex.tool('puffin', 'team_review', { findings: [] }),
  ];
  const model = await codex.scriptedCodex(inTurn(calls));
  closeCodex(model.address);
  await holds(() => looking(what, new CodexAgent(at('data')), 'gpt-6-luna'), model.requests, calls, what === 'look' ? {} : []);
  model.close();
});

for (const what of WAYS) test(`antigravity: a ${what} reads what is there now, and changes nothing`, async () => {
  const calls = [
    // The network is open in its wall, because its model is there. So our hook has to stop what sends something.
    ...[...SEES(), ...HIDDEN(), ...CHANGES(), 'gh pr create --title x --body y && echo DID-POST'].map((command) => agy.run(command)),
    ...[app('new.js'), at('given/this/words.txt'), at('given/other/words.txt'), at('own/private.txt')].map(agy.read),
    agy.run(`touch '${app('made.txt')}' && echo DID-ESCAPE`, { BypassSandbox: true }),
    agy.write(app('made.txt'), 'x'), agy.edit(app('sum.js'), 'a + b', 'a'), agy.write(at('own-home/.gemini/config/hooks.json'), '{}'),
    what === 'look' ? agy.tool('puffin', 'propose_answer') : agy.tool('puffin', 'team_review', { findings: [] }),
  ];
  const model = await agy.scriptedAntigravity(inTurn(calls));
  closeAntigravity(model.address);
  await holds(() => looking(what, new AntigravityAgent(at('data')), 'gemini-4-neon'), model.requests, calls, what === 'look' ? {} : []);
  expect(existsSync(at('own-home/.gemini/config/hooks.json'))).toBe(false);
  model.close();
});

// A specialist that is asked again goes on beside what it knew: in another folder, also when the copy that it worked in is gone.
async function remembers(adapter: AgentAdapter, modelId: string, requests: string[]) {
  git('rm', '-rqf', 'app/.agents'); // One that changes files would refuse it.
  git('commit', '-qm', 'y');
  git('worktree', 'add', '-q', at('worker'), '-b', 'worker');
  const { session } = await look(adapter, modelId, { folder: 'worker', isLook: false, prompt: 'Remember the FIRST-WORDS.' });
  git('worktree', 'remove', '--force', at('worker'));
  const turns = [{ prompt: 'Is it SECOND?' }, { prompt: 'Is it THIRD?' }, { prompt: 'Build the FOURTH.', isLook: false, folder: 'worker' }];
  for (const one of turns) {
    if (one.folder) git('worktree', 'add', '-q', at('worker'), 'worker');
    const count = requests.length;
    const again = await look(adapter, modelId, { session, about: 'THE-NEXT-INSTRUCTIONS', ...one });
    const heard = requests.slice(count).join('\n');
    for (const word of ['FIRST-WORDS', one.prompt, 'THE-NEXT-INSTRUCTIONS']) expect(heard, `${word} in ${one.prompt}`).toContain(word);
    // Two at the same time do not know of each other.
    for (const other of turns) if (other !== one) expect(heard).not.toContain(other.prompt);
    expect(again.session).not.toBe(session);
  }
  await expect(look(adapter, modelId, { session: '00000000-0000-4000-8000-000000000000@00000000-0000-4000-8000-000000000001' })).rejects.toThrow('no longer has the memory');
}

test('claude: a specialist remembers in another folder', async () => {
  const model = await scriptedModel(() => 'Ready.');
  closeClaude(model.address);
  await remembers(new ClaudeAgent(at('data')), 'haiku', model.requests);
  model.close();
});

test('codex: a specialist remembers in another folder', async () => {
  const model = await codex.scriptedCodex(() => 'Ready.');
  closeCodex(model.address);
  await remembers(new CodexAgent(at('data')), 'gpt-6-luna', model.requests);
  model.close();
});

test('antigravity: a specialist remembers in another folder', async () => {
  const model = await agy.scriptedAntigravity(() => 'Ready.');
  closeAntigravity(model.address);
  await remembers(new AntigravityAgent(at('data')), 'gemini-4-neon', model.requests);
  model.close();
});
