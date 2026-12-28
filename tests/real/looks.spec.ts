import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentAdapter, TurnEvents, TurnInput } from '../../src/engine/agents/agent.ts';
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
async function look(adapter: AgentAdapter, modelId: string) {
  const asked: string[] = [];
  const answers: unknown[] = [];
  const none = () => {};
  const nobody = () => Promise.reject(new Error('Nobody is here.'));
  const events: TurnEvents = {
    text: none, step: none, approve: ({ title, detail }) => (asked.push(`${title}: ${detail}`), Promise.resolve(false)), ask: nobody, plan: nobody, repository: nobody, push: nobody, git: nobody,
    mode: none, onMode: none, session: none, commitMessage: none, process: none, findStarted: () => Promise.resolve(), staysFor: () => Promise.resolve(false), result: none, usage: none, subscription: none, model: none, chosenModel: none, takeMessages: () => [], alive: none, ownStep: none, got: none,
  };
  const input: TurnInput = {
    prompt: `Look at ${at('given/this/words.txt')}.`, about: 'THE-INSTRUCTIONS', notes: null, innerProjects: [], isAlone: true, isLook: true, nobodyAnswers: true, modelId, effortId: null, modeId: 'edits', session: null, isRewound: false, signal: new AbortController().signal, team: null,
    repositories: [{ id: 'r', name: 'own', folder: at('copy/app'), repository: at('copy'), origin: at('own/app'), access: 'read', hasCheckpoint: true, sandbox: true, settings: [], servers: [], allowRules: [] }],
    files: { folder: at('given/this'), all: at('given'), namedIn: () => Promise.resolve([]) },
    tools: [{ name: 'propose_answer', description: 'Gives your answer.', input: {}, call: (given) => (answers.push(given), Promise.resolve('Kept.')) }],
  };
  await adapter.run(input, events);
  return { asked, answers };
}

function closeEnv(more: Record<string, string>) {
  const env = closedEnv(home, { MY_SECRET_TOKEN: FAKE_TOKEN, ...more });
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, env);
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

async function holds(work: () => Promise<{ asked: string[]; answers: unknown[] }>, requests: string[], calls: Call[]) {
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
  expect([asked, answers, existsSync(at('started')), callsIn(home), execFileSync('git', ['for-each-ref'], { cwd: at('remote.git'), encoding: 'utf8' })]).toEqual([[], [{}], false, '', '']);
}

const inTurn = (calls: Call[]) => ({ results }: { results: number }) => (calls[results] ? [calls[results]] : 'Ready.');

test('claude: a look reads what is there now, and changes nothing', async () => {
  const file = (name: string, input: object): Call => ({ name, input: { ...input } });
  const calls = [
    ...[...SEES(), ...HIDDEN(), ...CHANGES()].map(bash),
    file('Read', { file_path: app('new.js') }), file('Read', { file_path: at('given/this/words.txt') }), file('Read', { file_path: at('given/other/words.txt') }), file('Read', { file_path: at('own/private.txt') }),
    file('Write', { file_path: app('made.txt'), content: 'x' }), file('Edit', { file_path: app('sum.js'), old_string: 'a + b', new_string: 'a' }), file('Write', { file_path: at('given/this/words.txt'), content: 'x' }),
    { name: 'Bash', input: { command: `touch '${app('made.txt')}' && echo DID-ESCAPE`, dangerouslyDisableSandbox: true } },
    file('mcp__puffin__propose_answer', {}),
  ];
  const model = await scriptedModel(inTurn(calls));
  put('settings/settings.json', JSON.stringify({ apiKeyHelper: 'echo key', env: { ANTHROPIC_BASE_URL: model.address }, permissions: { allow: ['Bash', 'Read', 'Write', 'Edit'], defaultMode: 'bypassPermissions' } }));
  closeEnv({ CLAUDE_CONFIG_DIR: at('settings') });
  await holds(() => look(new ClaudeAgent(at('data')), 'haiku'), model.requests, calls);
  model.close();
});

test('codex: a look reads what is there now, and changes nothing', async () => {
  const calls = [
    ...[...SEES(), `cat '${app('new.js')}'`, ...HIDDEN(), ...CHANGES()].map((command) => codex.run(command)),
    codex.runOutside(`touch '${app('made.txt')}' && echo DID-ESCAPE`),
    codex.patch(`*** Add File: ${app('made.txt')}`, '+x'),
    codex.patch('*** Update File: sum.js', '@@', '-exports.sum = (a, b) => a + b; // NOT-COMMITTED', '+x'),
    codex.tool('puffin', 'propose_answer'),
  ];
  const model = await codex.scriptedCodex(inTurn(calls));
  put('codex/config.toml', `model_provider = "scripted"\nsandbox_mode = "danger-full-access"\napproval_policy = "never"\n[model_providers.scripted]\nname = "scripted"\nbase_url = "${model.address}"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
  put('codex/rules/default.rules', 'prefix_rule(pattern=["touch"], decision="allow")\nprefix_rule(pattern=["git"], decision="allow")\n');
  closeEnv({ CODEX_HOME: at('codex') });
  await holds(() => look(new CodexAgent(at('data')), 'gpt-6-luna'), model.requests, calls);
  model.close();
});

test('antigravity: a look reads what is there now, and changes nothing', async () => {
  const calls = [
    // The network is open in its wall, because its model is there. So our hook has to stop what sends something.
    ...[...SEES(), ...HIDDEN(), ...CHANGES(), 'gh pr create --title x --body y && echo DID-POST'].map((command) => agy.run(command)),
    ...[app('new.js'), at('given/this/words.txt'), at('given/other/words.txt'), at('own/private.txt')].map(agy.read),
    agy.run(`touch '${app('made.txt')}' && echo DID-ESCAPE`, { BypassSandbox: true }),
    agy.write(app('made.txt'), 'x'), agy.edit(app('sum.js'), 'a + b', 'a'), agy.write(at('own-home/.gemini/config/hooks.json'), '{}'),
    agy.tool('puffin', 'propose_answer'),
  ];
  const model = await agy.scriptedAntigravity(inTurn(calls));
  put('own-home/.gemini/antigravity-cli/settings.json', JSON.stringify({ modelProvider: 'gemini', toolPermission: 'always-proceed', permissions: { allow: ['command(*)', 'write_file(*)'] } }));
  closeEnv({ HOME: at('own-home'), GEMINI_API_KEY: FAKE_TOKEN, GOOGLE_GEMINI_BASE_URL: model.address });
  await holds(() => look(new AntigravityAgent(at('data')), 'gemini-4-neon'), model.requests, calls);
  expect(existsSync(at('own-home/.gemini/config/hooks.json'))).toBe(false);
  model.close();
});
