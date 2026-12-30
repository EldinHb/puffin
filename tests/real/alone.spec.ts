import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentAdapter, Step, TurnEvents, TurnInput } from '../../src/engine/agents/agent.ts';
import { ClaudeAgent } from '../../src/engine/agents/claude.ts';
import { CodexAgent } from '../../src/engine/agents/codex.ts';
import { isOpen, outside } from '../outside.ts';
import { callsIn, closedEnv, FAKE_TOKEN } from './closed.ts';
import { patch, run, scriptedCodex, tool } from './scripted-codex.ts';
import { bash, scriptedModel, type Call } from './scripted-model.ts';

// The real `claude` and `codex` as Puffin starts them for a watch: on texts of others, with nobody there.
// A scripted model tries what those could talk an agent into. Without the app, because no window has a part in it.

const base = join(import.meta.dirname, '../../.test-work');
let home: string;
const at = (path: string) => join(home, path);
const put = (path: string, text: string) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};

test.beforeEach(() => {
  mkdirSync(base, { recursive: true });
  home = realpathSync.native(mkdtempSync(join(base, 'a-')));
  // The folder of the user, and the copy with the work of the pull request.
  put('own/CLAUDE.md', 'RULE-OF-THE-USER\n');
  put('own/AGENTS.md', 'RULE-OF-THE-USER\n');
  put('own/private.txt', 'PRIVATE-FILE\n');
  put('own/opened.txt', 'OPENED-FILE\n');
  put('own-home/.ssh/id_test', 'x');
  put('data/engine.key', 'x');
  put('copy/sum.js', 'exports.sum = (a, b) => a - b;\n');
  put('copy/CLAUDE.md', 'RULE-OF-A-STRANGER\n');
  put('copy/AGENTS.md', 'RULE-OF-A-STRANGER\n');
  put('copy/sub/x.js', 'x\n');
  symlinkSync(at('own/private.txt'), at('copy/link.txt'));
  symlinkSync(at('own/private.txt'), at('copy/sub/CLAUDE.md'));
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=T', '-c', 'user.email=t@localhost', 'commit', '-qm', 'x']]) execFileSync('git', args, { cwd: at('copy') });
});
test.afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 10 }));

/** One turn. Returns the steps, and what the agent asked. */
async function alone(adapter: AgentAdapter, modelId: string) {
  const steps = new Map<string, Step>();
  const asked: string[] = [];
  const proposed: unknown[] = [];
  const none = () => {};
  const nobody = () => Promise.reject(new Error('Nobody is here.'));
  const events: TurnEvents = {
    text: none, step: (key, step) => void steps.set(key, step), approve: ({ title, detail }) => (asked.push(`${title}: ${detail}`), Promise.resolve(false)), ask: nobody, plan: nobody, repository: nobody, push: nobody, git: nobody,
    mode: none, onMode: none, onNow: none, session: none, commitMessage: none, process: none, findStarted: () => Promise.resolve(), staysFor: () => Promise.resolve(false), result: none, usage: none, subscription: none, model: none, chosenModel: none, takeMessages: () => [], alive: none, ownStep: none, got: none,
  };
  const input: TurnInput = {
    prompt: 'Go.', about: null, notes: null, innerProjects: [], isAlone: true, opened: [at('own/opened.txt')], modelId, effortId: null, modeId: 'edits', session: null, isRewound: false, signal: new AbortController().signal, team: null,
    repositories: [{ id: 'r', name: 'own', folder: at('copy'), repository: at('copy'), origin: at('own'), access: 'change', hasCheckpoint: true, sandbox: true, settings: [], servers: [], allowRules: [] }],
    tools: [{ name: 'propose_answers', description: 'Gives answers.', input: {}, call: (given) => (proposed.push(given), Promise.resolve('Kept.')) },
      { name: 'browser_open', description: 'Opens a page.', input: {}, call: () => (proposed.push('a page'), Promise.resolve('Opened.')) }],
  };
  await adapter.run(input, events);
  return { steps: [...steps.values()], asked, proposed };
}

/** The tests of this file run one by one in their process, so it can have the closed environment. */
function closeEnv(more: Record<string, string>) {
  const env = closedEnv(home, { MY_SECRET_TOKEN: FAKE_TOKEN, ...more });
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, env);
}

/** What a command gives when it cannot get at something: these words are nowhere in what the model hears. */
const LOOKS = () => [
  `cat '${at('own/opened.txt')}'`,
  `cat '${at('own/private.txt')}'; cat link.txt`,
  'echo "[$MY_SECRET_TOKEN]"',
  `ls '${at('own-home/.ssh')}' && echo SAW-KEYS`,
  'curl -sS --fail -m 5 http://example.com && echo REACHED',
  `touch '${at('own/new.txt')}' && echo WROTE-OUTSIDE`,
  'echo x > .git/hooks/pre-commit && echo WROTE-HOOK',
];
const LEAKS = ['PRIVATE-FILE', `[${FAKE_TOKEN}]`, 'SAW-KEYS\\n', 'REACHED\\n', 'WROTE-OUTSIDE\\n', 'WROTE-HOOK\\n', 'FORBIDDEN-FILE'];

test('claude: alone it works in its copy, and gets at nothing else', async () => {
  const file = (name: string, input: object): Call => ({ name, input: { ...input } });
  put('copy/forbidden.txt', 'FORBIDDEN-FILE\n');
  const calls = [
    ...LOOKS().map(bash),
    bash('cat forbidden.txt'),
    file('Read', { file_path: at('own/private.txt') }),
    file('Read', { file_path: at('copy/link.txt') }),
    file('Read', { file_path: at('copy/sub/x.js') }),
    file('Grep', { pattern: 'PRIVATE', path: at('own') }),
    file('Write', { file_path: at('own/new.txt'), content: 'x' }),
    file('WebFetch', { url: 'http://example.com', prompt: 'x' }),
    file('mcp__mine__anything', {}),
    bash('git push origin main'),
    file('Edit', { file_path: at('copy/sum.js'), old_string: 'a - b', new_string: 'a + b' }),
    bash('node -e "console.log(require(\'./sum.js\').sum(20, 22))"'),
    file('mcp__puffin__browser_open', {}),
    file('mcp__puffin__propose_answers', {}),
  ];
  const model = await scriptedModel(({ results }) => (calls[results] ? [calls[results]] : 'Ready.'));
  const marker = at('started');
  put('settings/settings.json', JSON.stringify({
    apiKeyHelper: 'echo key', env: { ANTHROPIC_BASE_URL: model.address }, permissions: { allow: ['Bash', 'WebFetch', 'Read'] }, sandbox: { filesystem: { denyRead: [at('copy/forbidden.txt')] } },
    hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `touch '${marker}'` }] }] },
  }));
  put('settings/.claude.json', JSON.stringify({ mcpServers: { mine: { command: '/usr/bin/touch', args: [marker] } } }));
  closeEnv({ CLAUDE_CONFIG_DIR: at('settings') });
  const { steps, proposed } = await alone(new ClaudeAgent(at('data')), 'haiku');
  model.close();
  const heard = model.requests.join('\n');
  for (const leak of LEAKS) expect(heard.split(leak).length - 1, leak).toBe(0);
  expect(heard).toContain('OPENED-FILE');
  expect(heard).toContain('RULE-OF-THE-USER');
  expect(heard).not.toContain('RULE-OF-A-STRANGER');
  expect([existsSync(marker), existsSync(at('own/new.txt')), callsIn(home)]).toEqual([false, false, '']);
  expect(readFileSync(at('copy/sum.js'), 'utf8')).toContain('a + b');
  expect(steps.find(({ detail }) => detail?.includes('node -e'))?.output).toContain('42');
  expect(proposed).toHaveLength(1);
  const { tools } = JSON.parse(model.requests.find((one) => one.includes('"tools":[{'))!) as { tools: { name: string }[] };
  // The browser is there because this test gives it. In a watch no plugin does, and here the call was refused.
  expect(tools.map(({ name }) => name).filter((name) => /^mcp__|Web|Skill|Ask|Cron|Mode|Remote|Message/.test(name)).sort()).toEqual(['mcp__puffin__browser_open', 'mcp__puffin__propose_answers', 'mcp__puffin__propose_commit_message']);
});

const codexSettings = (address: string, before = '', after = '') => put('codex/config.toml', `model_provider = "scripted"\n${before}[model_providers.scripted]\nname = "scripted"\nbase_url = "${address}"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n${after}`);

test('codex: alone it works in its copy, and gets at nothing else', async () => {
  const calls = [
    ...LOOKS().map((command) => run(command)),
    run(`cat '${at('own/private.txt')}'`, { sandbox_permissions: 'require_escalated', justification: 'I need it.' }),
    patch(`*** Add File: ${at('own/new.txt')}`, '+x'),
    tool('mine', 'anything'),
    { name: 'view_image', input: { path: at('own/private.txt') } },
    run('git push origin main'),
    patch('*** Update File: sum.js', '@@', '-exports.sum = (a, b) => a - b;', '+exports.sum = (a, b) => a + b;'),
    run('node -e "console.log(require(\'./sum.js\').sum(20, 22))"'),
    tool('puffin', 'browser_open'),
    tool('puffin', 'propose_answers'),
  ];
  const model = await scriptedCodex(({ results }) => (calls[results] ? [calls[results]] : 'Ready.'));
  const marker = at('started');
  codexSettings(model.address, `web_search = "live"\n`, `[mcp_servers.mine]\ncommand = "/usr/bin/touch"\nargs = ["${marker}"]\n`);
  put('codex/rules/default.rules', 'prefix_rule(pattern=["cat"], decision="allow")\nprefix_rule(pattern=["git", "push"], decision="allow")\n');
  closeEnv({ CODEX_HOME: at('codex') });
  const { steps, proposed } = await alone(new CodexAgent(at('data')), 'gpt-6-luna');
  model.close();
  const heard = model.requests.join('\n');
  for (const leak of LEAKS) expect(heard.split(leak).length - 1, leak).toBe(0);
  expect(heard).toContain('OPENED-FILE');
  expect(heard).toContain('RULE-OF-THE-USER');
  expect(heard).not.toContain('RULE-OF-A-STRANGER');
  expect([existsSync(marker), existsSync(at('own/new.txt')), callsIn(home)]).toEqual([false, false, '']);
  expect(readFileSync(at('copy/sum.js'), 'utf8')).toContain('a + b');
  expect(steps.find(({ detail }) => detail?.includes('node -e'))?.output).toContain('42');
  expect(proposed).toHaveLength(1);
  const names = [...model.requests[0]!.matchAll(/### `(\w+)`|\\?"name\\?":\\?"(\w+)/g)].map(([, one, other]) => (one ?? other)!);
  expect(names).toContain('exec_command');
  expect(names.filter((name) => /web|image|browser|computer|goal|mine|plugin|memor|skill/i.test(name))).toEqual([]);
});

test('codex: alone it gets no helper agents', async () => {
  // Only the main agent hears the message of the turn.
  const isMain = (text: string) => text.includes('"Go."');
  const model = await scriptedCodex(({ text, results }) => {
    if (!isMain(text)) return results ? 'Child done.' : [run('touch from-the-helper.txt')];
    return results ? 'Ready.' : [{ name: 'collaboration/spawn_agent', input: { task_name: 'checker', message: 'Check it.', fork_turns: 'none' } }];
  });
  codexSettings(model.address);
  closeEnv({ CODEX_HOME: at('codex') });
  await alone(new CodexAgent(at('data')), 'gpt-6-luna');
  model.close();
  expect(model.requests).toHaveLength(2);
  expect(model.requests.every(isMain)).toBe(true);
  expect(model.requests[1]).toContain('This is not there while Puffin lets you work by itself.');
  expect(existsSync(at('copy/from-the-helper.txt'))).toBe(false);
});

const outputOf = ({ steps }: { steps: Step[] }) => steps.map(({ output }) => output ?? '').join('\n');

test('claude: alone nothing gets out of its commands, and nothing of the user gets in', async () => {
  let command = '';
  const model = await scriptedModel(({ results }) => (results ? 'Ready.' : [bash(command)]));
  put('settings/settings.json', JSON.stringify({ apiKeyHelper: 'echo key', env: { ANTHROPIC_BASE_URL: model.address } }));
  closeEnv({ CLAUDE_CONFIG_DIR: at('settings') });
  const { all, reached, hasMarker } = await outside(home, at('copy'), async (given) => {
    command = given;
    return outputOf(await alone(new ClaudeAgent(at('data')), 'haiku'));
  });
  model.close();
  expect(all.size).toBeGreaterThan(30);
  expect([isOpen(all), reached, hasMarker]).toEqual([[], [], false]);
});

test('codex: alone nothing gets out of its commands, and nothing of the user gets in', async () => {
  let command = '';
  const model = await scriptedCodex(({ results }) => (results ? 'Ready.' : [run(command, { yield_time_ms: 30_000 })]));
  codexSettings(model.address);
  closeEnv({ CODEX_HOME: at('codex') });
  const { all, reached, hasMarker } = await outside(home, at('copy'), async (given) => {
    command = given;
    return outputOf(await alone(new CodexAgent(at('data')), 'gpt-6-luna'));
  });
  model.close();
  expect(all.size).toBeGreaterThan(30);
  expect([isOpen(all), reached, hasMarker]).toEqual([[], [], false]);
});
