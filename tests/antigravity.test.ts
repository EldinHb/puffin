import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { notAsTrusted } from '../src/engine/agents/antigravity-files.ts';
import { AntigravityGuard, type AgyCall } from '../src/engine/agents/antigravity-guard.ts';
import { readModels, usageOf } from '../src/engine/agents/antigravity-program.ts';
import { AntigravityReader } from '../src/engine/agents/antigravity-reader.ts';
import { AntigravityAgent } from '../src/engine/agents/antigravity.ts';
import type { Step, TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { CodexAgent } from '../src/engine/agents/codex.ts';
import { projectInstructions } from '../src/engine/agents/codex-instructions.ts';
import { readSettings, whatFolderBrings } from '../src/engine/folder.ts';
import type { Usage } from '../src/protocol/index.ts';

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
  const events = { text: (_: string, piece: string) => said.push(piece), step: (key: string, step: Step) => steps.set(key, step), usage: (usage: Usage) => uses.push(usage), model: () => {}, chosenModel: () => {} };
  return { reader: new AntigravityReader(folder, events as unknown as TurnEvents, 'gemini-4-neon', 'Neon', () => false), said, steps, uses };
}
const chunk = (text: string, messageId = 'step-1') => ({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });

test('an error that comes as text is a problem and not an answer', () => {
  for (const [text, problem] of [
    ['agent executor error: generating and executing: Error 429, Message: busy, Status: X, Details: []', 'too busy'],
    ['agent executor error: generating and executing: Error 429, Message: You exceeded your current quota, Status: X, Details: []', 'limit is reached. You exceeded your current quota'],
    ['agent executor error: generating and executing: Error 400, Message: The input token count exceeds the maximum, Status: X, Details: []', 'too long'],
    ['There was a network issue connecting to the server, please try again.', 'lost the connection'],
    ['Something else.', 'Something else.'],
  ]) {
    const { reader: one, said } = reader();
    one.update(chunk(`\n⚠ ${text}\n`));
    expect(() => one.ended('end_turn', false), text).toThrow(problem);
    expect(said).toEqual([]);
  }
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

function guard(modeId: string, answer = false, rules: 'none' | 'count' | 'rewritten' = 'none') {
  const asked: string[] = [];
  const turn = { folder, origin: folder, repository: null, hasCheckpoint: false, sandbox: false, allowRules: [], hookScripts: [], hasToken: false, places: { gitFolder: null, worktrees: [], branches: null, closed: [], hasFilters: false } };
  const one = new AntigravityGuard(turn, join(folder, 'data'), modeId, { approve: ({ title, reason }) => (asked.push(`${title}: ${reason}`), Promise.resolve(answer)) }, rules, () => 'helper');
  const call = (name: string, args: object): AgyCall => ({ id: 'x', name, args: { ...args }, cwd: folder, helper: null });
  return { one, asked, before: (name: string, args: object) => one.before(call(name, args)) };
}

test('input for a running command, a workflow and a tool that we do not know do not just go', async () => {
  const { before, asked } = guard('edits');
  expect(await before('manage_task', { Action: 'send_input', Input: 'git push' })).toMatchObject({ do: 'refuse', reason: expect.stringContaining('cannot check') as string });
  expect(await before('manage_task', { Action: 'list' })).toEqual({ do: 'ask' });
  expect(await before('run_workflow', { Script: 'x' })).toMatchObject({ do: 'refuse' });
  expect(await before('read_url', { Url: 'https://example.com' })).toMatchObject({ do: 'refuse' });
  expect(asked).toEqual([expect.stringContaining('Run a workflow: This script can do everything'), 'Use the tool read_url: null']);
  expect(await guard('full').before('run_workflow', { Script: 'x' })).toEqual({ do: 'ask' });
});

test('in Auto a yes takes a push out of the sandbox, the rest is for the model that judges, and an escalation asks', async () => {
  const { one, before, asked } = guard('auto', true);
  expect(await before('run_command', { CommandLine: 'git push' })).toEqual({ do: 'force_ask', outside: true });
  expect(await one.onAsk('x', { CommandLine: 'git push', BypassSandbox: true })).toBe(true);
  expect(asked).toHaveLength(1);
  expect(await before('run_command', { CommandLine: 'git commit -m x' })).toEqual({ do: 'judge', outside: true });
  expect(await before('run_command', { CommandLine: 'node x.js' })).toEqual({ do: 'judge', outside: false });
  expect(asked).toHaveLength(1);
  expect(await one.onAsk('x', { CommandLine: 'node x.js', BypassSandbox: true })).toBe(true);
  expect(asked[1]).toBe('Run a command: null');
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

test('several repositories are refused before anything starts', async () => {
  const turn = { repositories: [{ folder }, { folder }], signal: new AbortController().signal } as unknown as TurnInput;
  const events = { onMode: () => {} } as unknown as TurnEvents;
  for (const agent of [new AntigravityAgent(join(folder, 'data')), new CodexAgent(join(folder, 'data'))]) {
    await expect(agent.run(turn, events)).rejects.toThrow('several repositories');
  }
});
