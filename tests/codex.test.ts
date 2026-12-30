import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { CodexAgent } from '../src/engine/agents/codex.ts';
import { commandIn, filesInPatch, isPatchCommand, ruleFor, whatItDoes } from '../src/engine/agents/codex-commands.ts';
import { OWN_DATA } from '../src/engine/agents/agent-guard.ts';
import { CodexGuard, type HookCall } from '../src/engine/agents/codex-guard.ts';
import { instructionsFor, projectInstructions } from '../src/engine/agents/codex-instructions.ts';
import { dollarsFor } from '../src/engine/agents/codex-program.ts';
import { CodexReader } from '../src/engine/agents/codex-reader.ts';
import type { AgentAdapter, TurnEvents } from '../src/engine/agents/agent.ts';
import type { ProblemError } from '../src/protocol/index.ts';
import { HOOK_KEY, hookCommand, signed, startTurnServer } from '../src/engine/agents/turn-server.ts';
import { whatFolderBrings } from '../src/engine/folder.ts';

// What can be tested without the real `codex`. tests/real has the rest.

let folder: string;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-codex-')));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

const put = (path: string, text: string, mode = 0o644) => {
  mkdirSync(join(folder, path, '..'), { recursive: true });
  writeFileSync(join(folder, path), text, { mode });
};

test.skipIf(existsSync('/opt/homebrew/bin/codex') || existsSync('/usr/local/bin/codex'))('a missing Codex gives a problem that names the command to run', async () => {
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', '/usr/bin:/bin');
  vi.stubEnv('HOME', folder);
  expect(await new CodexAgent(folder).describe(() => {})).toMatchObject({ problem: { code: 'agent-not-installed', fix: expect.stringContaining('npm install') as string } });
});

/** Answers as `codex app-server` does. */
const standIn = (version: string, account: object | null) => `#!${process.execPath}
if (process.argv[2] === '--version') { console.log('codex-cli ${version}'); process.exit(); }
const answers = {
  initialize: {},
  'model/list': { data: [
    { model: 'small', displayName: 'Small', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'xhigh' }] },
    { model: 'gpt-6-luna', displayName: 'Luna', hidden: false, isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] },
    { model: 'secret', displayName: 'Secret', hidden: true, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] },
  ] },
  'config/read': { config: { model: 'small', model_reasoning_effort: 'xhigh' } },
  'account/read': { account: ${JSON.stringify(account)}, requiresOpenaiAuth: true },
  'account/rateLimits/read': { rateLimits: { limitName: null, primary: { usedPercent: 62, windowDurationMins: 10080, resetsAt: 1798398935 }, secondary: null, planType: 'team' } },
  'skills/list': { data: [{ skills: [{ name: 'frost', description: 'Long.', shortDescription: 'Notes', enabled: true }, { name: 'off', description: 'Off', enabled: false }] }] },
};
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (id !== undefined) console.log(JSON.stringify({ id, result: answers[method] }));
}).on('close', () => process.exit());
`;

test('models, efforts and prices come from Codex, with the choice of the user first, and an old or signed-out one is said', async () => {
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${folder}:/usr/bin:/bin`);
  const describe = async (version: string, account: object | null) => {
    put('codex', standIn(version, account), 0o755);
    return new CodexAgent(folder).describe(() => {});
  };
  expect(await describe('0.177.4', { type: 'chatgpt' })).toMatchObject({
    problem: null,
    subscription: { name: 'Team', windows: [{ name: 'Week', usedPercent: 62, resetsAt: 1798398935000 }] },
    warnings: [],
    defaultModelId: 'small',
    models: [
      { id: 'gpt-6-luna', hasPrice: true, efforts: [], defaultEffortId: null },
      { id: 'small', hasPrice: false, efforts: [{ id: 'low', name: 'Low' }, { id: 'xhigh', name: 'Extra high' }], defaultEffortId: 'xhigh' },
    ],
  });
  expect(await describe('0.180.0', { type: 'chatgpt' })).toMatchObject({ problem: null, warnings: [expect.stringContaining('0.180.0')] });
  expect(await describe('0.177.4', null)).toMatchObject({ problem: { code: 'agent-not-signed-in', fix: expect.stringContaining('codex login') as string } });
  expect(await describe('0.150.0', null)).toMatchObject({ problem: { code: 'agent-unavailable', fix: 'Run `codex update` in a terminal.' } });
});

test('its skills are offered by name, without those that are off', async () => {
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${folder}:/usr/bin:/bin`);
  put('codex', standIn('0.177.4', null), 0o755);
  expect(await new CodexAgent(folder).commands(folder, [], () => {})).toEqual([{ name: 'frost', description: 'Notes', text: '$frost' }]);
});

test('commands that only read, simple changes in the project, and the rest', () => {
  const does = (command: string, rules?: string[]) => whatItDoes(command, folder, [folder], rules);
  for (const command of [
    'ls -la', 'cat a.txt | head -3', "sed -n '1,20p' a.txt", 'rg -n "x y" src', 'find . -name "*.ts" -type f', 'git status --short && git diff', 'git log --oneline | head', 'cat *.md', 'ls 2>/dev/null',
    'cd src && ls', 'git branch --show-current', 'git --no-pager diff HEAD~1', 'cat /etc/hosts',
  ]) expect(does(command), command).toBe('reads');
  for (const command of ['', ' \n', "/bin/zsh -lc ''"]) expect(does(command), command).toBe('reads');
  for (const command of ['touch a.txt', 'mkdir -p src/x', 'rm -rf src', 'mv a.txt b.txt', 'echo x > a.txt', "cat > a.txt <<'E'\nx\nE", "sed -i '' 's/a/b/g' a.txt", 'cd src && touch a']) expect(does(command), command).toBe('edits');
  for (const command of [
    'npm test', 'node -p 1', 'cat "$X"', 'ls $(node x.js)', 'find . -delete', 'find . -exec rm {} +', 'rg --pre ./x a', 'sort -o a.txt b.txt', 'sort --outp=a.txt b.txt', 'sort --compress-prog=./x b.txt', 'git log --outp=x', 'git diff --ext-d', 'git push', 'git diff --output=x', 'git -c a=b status', 'git branch x', 'git stash',
    'touch ../x', 'echo x > ../x', 'cd .. && touch x', 'touch ~/x', 'rm .git/index', 'echo x > .codex/config.toml', 'mkdir -p .agents/skills', `sed -i '' 's/a/b/;w /etc/x' a.txt`, "sed 's/a/b/e' a.txt", 'PATH=. ls', 'cat "a', "/bin/zsh -lc 'x'", "/bin/zsh -lc '' x",
    `cat ${homedir()}/.ssh/id_rsa`, 'cat < ~/.aws/credentials', 'grep -r x ~', 'cat $HOME/.netrc',
  ]) expect(does(command), command).toBe('other');
});

test('a loop and a condition do what is in them, with the values that they fill in', () => {
  const does = (command: string) => whatItDoes(command, folder, [folder]);
  for (const command of [
    'for f in a.txt b.txt; do echo "== $f"; head -5 "$f"; done', 'for f in src/*.ts; do wc -l "$f"; done', 'if git diff --quiet; then git log -1; else git diff; fi',
    'n=5; tail -n $n a.txt', 'for d in api web; do git log --oneline -- $d | head -3; done',
  ]) expect(does(command), command).toBe('reads');
  expect(does('for f in a b; do touch $f.txt; done')).toBe('edits');
  for (const command of [
    'for f in a.txt ~/.ssh/id_rsa; do cat $f; done', 'for f in a ../../x; do touch $f; done', 'for f in $(node x.js); do cat $f; done', 'for d in a ..; do cd $d; touch x; done', 'for f in a b; do node $f; done',
    'path=(.); ls', 'path=.; ls', 'for path in .; do ls; done', 'for PATH in .; do ls; done', 'for x in a; do ls; PATH=.; done', 'c=rm; c=node; $c x', 'x=cat; read x; $x a', 'ls() { node x.js; }; ls',
  ]) expect(does(command), command).toBe('other');
});

test('a yes for good covers what it says and nothing more', () => {
  const words = (command: string) => ruleFor(command)?.words ?? null;
  expect(words('npm test')).toBe('any single `npm test …` command, in this project');
  expect(words('npm run build --silent')).toBe('any single `npm run build …` command, in this project');
  expect(words('node x.js')).toBe('exactly `node x.js`, in this project');
  for (const command of ['bash x.sh', 'npx x', 'sudo ls', 'rm x', 'a && b', 'npm test > x', 'npm test "$X"', 'A=1 npm test', 'node -e "a; b"', '']) expect(words(command), command).toBeNull();
  expect(words('npm exec x')).toContain('exactly');
  const rules = [ruleFor('npm test')!.rule, ruleFor('node x.js')!.rule];
  const does = (command: string) => whatItDoes(command, folder, [folder], rules);
  for (const command of ['npm test', 'npm test -- a', 'node x.js && ls', 'npm test | tail -3']) expect(does(command), command).toBe('reads');
  for (const command of ['npm testx', 'npm publish', 'node x.js y', 'npm test && node y.js', 'npm test > ../x']) expect(does(command), command).toBe('other');
});

test('the files in a patch', () => {
  const patch = '*** Begin Patch\n*** Add File: a.txt\n+x\n*** Update File: b.txt\n*** Move to: ../c.txt\n@@\n*** Delete File: d e.txt\n*** End Patch';
  expect(filesInPatch(patch)?.map(({ path, kind }) => `${kind} ${path}`)).toEqual(['add a.txt', 'update b.txt', 'add ../c.txt', 'delete d e.txt']);
  expect(filesInPatch('nothing')).toBeNull();
  expect(isPatchCommand(`apply_patch <<'E'\n${patch}\nE`)).toBe(true);
  expect(isPatchCommand('grep apply_patch x')).toBe(false);
});

test('a long call costs more, and an unknown model has no price', () => {
  const tokens = { inputTokens: 1000, cachedInputTokens: 400, cacheWriteInputTokens: 100, outputTokens: 10 };
  expect(dollarsFor('gpt-5.6-sol', tokens)).toBeCloseTo((500 * 5 + 400 * 0.5 + 100 * 6.25 + 10 * 30) / 1e6, 12);
  expect(dollarsFor('gpt-5.6-sol', { ...tokens, inputTokens: 300_000 })).toBeCloseTo((2 * (299_500 * 5 + 400 * 0.5 + 100 * 6.25) + 1.5 * 10 * 30) / 1e6, 12);
  expect(dollarsFor('toString', tokens)).toBeNull();
});

test('AGENTS.md is passed on as Codex reads it, also the personal one that a copy lacks, but not a file from outside', () => {
  put('user/AGENTS.md', 'at the top');
  put('user/pkg/AGENTS.override.md', 'personal');
  put('copy/AGENTS.md', 'at the top');
  put('copy/pkg/AGENTS.md', 'of the part');
  const copy = { folder: join(folder, 'copy/pkg'), repository: join(folder, 'copy'), origin: join(folder, 'user/pkg') };
  const text = projectInstructions(copy);
  expect(text).toContain('at the top');
  expect(text).toContain('personal');
  expect(text).not.toContain('of the part');
  expect(projectInstructions(copy, { most: 6 })).toContain('at the');
  expect(projectInstructions(copy, { most: 6 })).not.toContain('personal');
  rmSync(join(folder, 'copy/AGENTS.md'));
  put('user/AGENTS.override.md', 'ignored by git');
  expect(projectInstructions(copy)).toContain('ignored by git');
  put('secret', 'KEY');
  symlinkSync(join(folder, 'secret'), join(folder, 'copy/GUIDE.md'));
  expect(projectInstructions({ ...copy, origin: join(folder, 'copy/pkg') }, { names: ['GUIDE.md'] })).not.toContain('KEY');
  const all = instructionsFor({ about: 'ABOUT', notes: 'NOTES', repositories: [{ ...copy, id: 'r', name: 'r', access: 'change', hasCheckpoint: true, sandbox: false, settings: [], servers: [], allowRules: [] }] }, 'RULES');
  expect(all.indexOf('RULES') < all.indexOf('ABOUT') && all.indexOf('ABOUT') < all.indexOf('NOTES') && all.indexOf('NOTES') < all.indexOf('personal')).toBe(true);
});

test('the trust question says that settings for Codex in the project are not used', async () => {
  put('.git/HEAD', 'ref: refs/heads/main\n');
  put('.codex/config.toml', 'x = 1\n');
  expect(await whatFolderBrings(folder)).toMatchObject([{ kind: 'ignored-setting', name: '.codex/config.toml' }]);
});

test('without a checkpoint a change of what is there asks, with the safeguards too, and Auto and Full access let it go', async () => {
  put('there.txt', 'x');
  const asked: string[] = [];
  const guard = (modeId: string) =>
    new CodexGuard(
      { repositories: [{ id: 'one', name: 'one', access: 'change' as const, folder, origin: folder, repository: null, hasCheckpoint: false, allowRules: [] }], sandbox: false, hookScripts: [join(folder, 'hook.sh')], hasToken: false, places: { worktrees: [], closed: [] } },
      join(folder, 'data'),
      modeId,
      { approve: ({ reason }) => (asked.push(reason ?? ''), Promise.resolve(false)) },
    );
  const call = (tool_name: string, command: string): HookCall => ({ hook_event_name: 'PreToolUse', tool_name, tool_input: { command }, tool_use_id: command, cwd: folder });
  for (const modeId of ['ask', 'edits', 'guarded']) {
    expect(await guard(modeId).before(call('Bash', 'rm there.txt'))).toMatchObject({ do: 'refuse' });
    expect(await guard(modeId).before(call('apply_patch', '*** Update File: there.txt'))).toMatchObject({ do: 'refuse' });
    expect(await guard(modeId).before(call('Bash', 'echo x > hook.sh'))).toMatchObject({ do: 'refuse' });
  }
  expect(asked).toHaveLength(9);
  expect(asked.filter((reason) => reason.includes('no checkpoint'))).toHaveLength(6);
  for (const [tool, command] of [['Bash', 'rm there.txt'], ['apply_patch', '*** Update File: there.txt'], ['Bash', 'echo x > hook.sh']] as const) expect(await guard('auto').before(call(tool, command))).toEqual({ do: 'pass' });
  expect(asked).toHaveLength(9);
  expect(await guard('full').before(call('Bash', 'rm there.txt'))).toEqual({ do: 'pass' });
  expect(await guard('full').before(call('apply_patch', `*** Add File: ${join(folder, 'data/x')}`))).toEqual({ do: 'pass' }); // The data folder is inside the project here.
  const data = join(folder, 'data');
  expect(await guard('edits').before(call('Bash', `cat ${data}/engine.key`))).toMatchObject({ do: 'refuse', reason: OWN_DATA });
  expect(await guard('edits').before(call('Bash', `ls "${data}"`))).toMatchObject({ do: 'refuse', reason: OWN_DATA });
  expect(await guard('edits').before(call('Bash', `ls ${data}-copies/one`))).toEqual({ do: 'pass' }); // Where chats work.
  expect(await guard('edits').before(call('apply_patch', '*** Add File: new.txt'))).toEqual({ do: 'pass' });
  expect(await guard('plan').before(call('apply_patch', '*** Add File: new.txt'))).toMatchObject({ do: 'refuse' });
  expect(await guard('full').before(call('Bash', `cat ${data}/engine.key`))).toEqual({ do: 'pass' }); // The user lets agents there.
});

test('an empty command is no question, unless Codex shows another one', async () => {
  const asked: string[] = [];
  for (const modeId of ['ask', 'edits', 'auto', 'plan']) {
    const guard = new CodexGuard(
      { repositories: [{ id: 'one', name: 'one', access: 'change' as const, folder, origin: folder, repository: null, hasCheckpoint: false, allowRules: [] }], sandbox: false, hookScripts: [], hasToken: false, places: { worktrees: [], closed: [] } },
      join(folder, 'data'),
      modeId,
      { approve: ({ detail }) => (asked.push(detail ?? ''), Promise.resolve(false)) },
    );
    expect(await guard.before({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: '' }, tool_use_id: 'a', cwd: folder })).toEqual({ do: 'pass' });
    expect(await guard.onCommand('a', "/bin/zsh -lc ''", null)).toBe(true);
    expect(asked).toEqual([]);
    expect(await guard.onCommand('a', "/bin/zsh -lc 'rm x'", null)).toBe(false);
    expect(await guard.onCommand('never seen', "/bin/zsh -lc ''", null)).toBe(false);
    expect(asked.splice(0)).toEqual(["/bin/zsh -lc 'rm x'", "/bin/zsh -lc ''"]);
  }
});

test('what Codex could say instead of a text: a list is the command that it stands for, and what cannot be read asks in every mode', async () => {
  expect(commandIn(['/bin/zsh', '-lc', 'git push'])).toBe('git push');
  expect(commandIn(['git', 'commit', '-m', "it's; done"])).toBe(`git commit -m 'it'\\''s; done'`);
  expect(commandIn('')).toBe('');
  for (const other of [undefined, null, [], ['git', 1], { cmd: 'git push' }, 7]) expect(commandIn(other)).toBeNull();

  const data = join(folder, 'data');
  const other = join(folder, 'other');
  const asked: { detail: string; reason: string | null }[] = [];
  const guardOf = (modeId: string, more: object = {}, answer = false) =>
    new CodexGuard(
      { repositories: [{ id: 'one', name: 'one', access: 'change' as const, folder, origin: folder, repository: null, hasCheckpoint: false, allowRules: [] }, { id: 'two', name: 'two', access: 'read' as const, folder: other, origin: other, repository: null, hasCheckpoint: false, allowRules: [] }], sandbox: false, hookScripts: [], hasToken: false, places: { worktrees: [], closed: [] }, ...more },
      data,
      modeId,
      { approve: ({ detail, reason }) => (asked.push({ detail: detail ?? '', reason: reason ?? null }), Promise.resolve(answer)) },
    );
  const call = (tool_input: object, tool_name = 'Bash') => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'a', cwd: folder }) as HookCall;
  const REFUSES = { do: 'refuse', reason: expect.stringContaining('did not allow') as string };
  const cannotRead = expect.stringContaining('cannot read what this does') as string;

  for (const modeId of ['ask', 'edits', 'plan', 'auto', 'guarded', 'full'])
    for (const wall of [null, 'auto', 'sandbox'] as const) {
      const guard = (answer = false) => Object.assign(guardOf(modeId, { sandbox: wall === 'sandbox' }, answer), { wall });
      const where = `${modeId} ${wall}`;
      for (const [input, tool] of [[{ command: { cmd: 'git push' } }], [{}], [{ command: ['git', 1] }], [{ command: null }], [{ command: ['x'] }, 'apply_patch'], [{ command: 'x' }, 'something_new'], [{ chars: 'git push\n' }, 'write_stdin'], [{}, 'view_image']] as [object, string?][]) {
        expect(await guard().before(call(input, tool)), `${where} ${JSON.stringify(input)}`).toMatchObject(REFUSES);
        expect(asked.splice(0), where).toEqual([{ detail: expect.any(String) as string, reason: cannotRead }]);
      }
      // After a yes Codex itself is not a second question, except to leave the sandbox.
      const agreed = guard(true);
      expect(await agreed.before(call({ command: { cmd: 'git push' } }))).toEqual({ do: 'pass' });
      expect(await agreed.onCommand('a', 'git push', null)).toBe(true);
      expect(asked.splice(0)).toHaveLength(wall === 'sandbox' ? 2 : 1);
      // Nothing to run, and tools that run nothing.
      expect(await guard().before(call({ command: '' })), where).toEqual(wall === 'sandbox' ? { do: 'run', command: ':>/dev/null;' } : { do: 'pass' });
      for (const tool of ['update_plan', 'webrun', 'clockcurr_time', 'collaborationspawn_agent', 'mcp__mine__anything']) expect(await guard().before(call({}, tool)), `${where} ${tool}`).toEqual({ do: 'pass' });
      // What holds in every mode counts for a list too.
      const own = await guard().before(call({ command: ['cat', `${data}/engine.key`] }));
      if (wall !== 'sandbox' && (modeId === 'full' || modeId === 'auto')) expect(own, where).toEqual({ do: 'pass' });
      else expect(own, where).toMatchObject({ do: 'refuse', reason: expect.stringContaining('own data') as string });
      expect(await guard().before(call({ command: ['touch', `${other}/x`] })), where).toMatchObject({ do: 'refuse', reason: expect.stringContaining('only read') as string });
      expect(asked).toEqual([]);
      const push = await guard().before(call({ command: ['zsh', '-lc', 'git push origin main'] }));
      if (wall === 'sandbox') expect(push).toMatchObject({ do: 'refuse', reason: expect.stringContaining('tool push') as string });
      else if (modeId === 'full' || modeId === 'auto') expect(push).toEqual({ do: 'pass' });
      else expect([push, asked.splice(0)], where).toMatchObject([REFUSES, [{ detail: 'git push origin main', reason: expect.stringContaining('under your name') as string }]]);
    }

  // Nobody is there to ask.
  expect(await guardOf('edits', { isAlone: true }).before(call({ command: {} }))).toMatchObject({ do: 'refuse' });
  expect(asked).toEqual([]);
});

test('a picture that Codex opens itself is held to what is closed to its commands: Puffin’s data and the files of other chats', async () => {
  const data = join(folder, 'data');
  const files = join(folder, 'files');
  const own = join(files, 'chat-1');
  const copy = join(folder, 'copy');
  for (const place of [data, own, join(files, 'chat-2'), copy]) mkdirSync(place, { recursive: true });
  writeFileSync(join(data, 'private.png'), 'x');
  writeFileSync(join(files, 'chat-2', 'theirs.png'), 'x');
  symlinkSync(join(data, 'private.png'), join(copy, 'looks-harmless.png'));
  const guardOf = (modeId: string, more: object = {}) =>
    new CodexGuard(
      { repositories: [{ id: 'one', name: 'one', access: 'change' as const, folder: copy, origin: copy, repository: null, hasCheckpoint: false, allowRules: [] }], sandbox: false, hookScripts: [], hasToken: false, places: { worktrees: [], closed: [] }, files: { folder: own, all: files }, ...more },
      data,
      modeId,
      { approve: () => Promise.reject(new Error('Nothing to ask here.')) },
    );
  const look = (guard: CodexGuard, path: string) => guard.before({ hook_event_name: 'PreToolUse', tool_name: 'view_image', tool_input: { path }, tool_use_id: path, cwd: copy });
  const closed = { do: 'refuse', reason: OWN_DATA };
  const notYours = { do: 'refuse', reason: expect.stringContaining('other chats') as string };
  const paths = [join(data, 'private.png'), join(data.toUpperCase(), 'private.png'), '../data/private.png', 'looks-harmless.png'];

  for (const modeId of ['ask', 'edits', 'plan', 'guarded', 'auto', 'full']) {
    const guard = guardOf(modeId);
    const isOpen = modeId === 'auto' || modeId === 'full';
    for (const path of paths) expect(await look(guard, path), `${modeId} ${path}`).toEqual(isOpen ? { do: 'pass' } : closed);
    expect(await look(guard, join(files, 'chat-2', 'theirs.png')), modeId).toMatchObject(notYours);
    expect(await look(guard, join(own, 'mine.png')), modeId).toEqual({ do: 'pass' });
    expect(await look(guard, 'shot.png'), modeId).toEqual({ do: 'pass' });
  }
  // What Puffin began itself stays closed, and so does a turn that is turned down.
  for (const more of [{ unattended: true }, { sandbox: true }]) expect(await look(guardOf('full', more), paths[0]!)).toEqual(closed);
  const turned = guardOf('full');
  expect(await look(turned, paths[0]!)).toEqual({ do: 'pass' });
  turned.modeId = 'edits';
  expect(await look(turned, paths[0]!)).toEqual(closed);
});

test('a change in the folder of the user itself asks, also with the safeguards, but not in Auto and Full access', async () => {
  const copy = join(folder, 'copy');
  const theirs = join(folder, 'theirs');
  for (const place of [copy, theirs]) mkdirSync(place);
  const asked: string[] = [];
  const guard = (modeId: string, answer = false) =>
    new CodexGuard(
      { repositories: [{ id: 'one', name: 'one', access: 'change' as const, folder: copy, origin: theirs, repository: copy, hasCheckpoint: true, allowRules: [] }], sandbox: false, hookScripts: [], hasToken: false, places: { worktrees: [], closed: [] } },
      join(folder, 'data'),
      modeId,
      { approve: ({ reason }) => (asked.push(reason ?? ''), Promise.resolve(answer)) },
    );
  const call = (tool_name: string, command: string): HookCall => ({ hook_event_name: 'PreToolUse', tool_name, tool_input: { command }, tool_use_id: command, cwd: copy });
  const changes = [['Bash', `touch ${theirs}/x`], ['Bash', `git -C ${theirs} stash pop`], ['apply_patch', `*** Add File: ${theirs}/x`]] as const;
  for (const modeId of ['ask', 'edits', 'guarded']) for (const [tool, command] of changes) {
    const one = guard(modeId);
    expect(await one.before(call(tool, command)), `${modeId} ${command}`).toMatchObject({ do: 'refuse' });
  }
  expect(asked).toEqual(Array(9).fill(expect.stringContaining('your own folder')));
  for (const [tool, command] of changes) expect(await guard('full').before(call(tool, command))).toEqual({ do: 'pass' });
  // In Auto the reviewing model of Codex judges what leaves the copy.
  const auto = guard('auto');
  auto.wall = 'auto';
  for (const [tool, command] of changes) expect(await auto.before(call(tool, command))).toEqual({ do: 'pass' });
  expect(asked).toHaveLength(9);
});

test('the data folder is closed by its real name too, when it is reached through a link', async () => {
  mkdirSync(join(folder, 'real/data'), { recursive: true });
  mkdirSync(join(folder, 'project'));
  symlinkSync(join(folder, 'real'), join(folder, 'link'));
  const turn = { repositories: [{ id: 'one', name: 'one', access: 'change' as const, folder: join(folder, 'project'), origin: join(folder, 'project'), repository: null, hasCheckpoint: false, allowRules: [] }], sandbox: false, hookScripts: [], hasToken: false, places: { worktrees: [], closed: [] } };
  const guard = new CodexGuard(turn, join(folder, 'link/data'), 'edits', { approve: () => Promise.resolve(true) });
  const call = (tool_name: string, command: string): HookCall => ({ hook_event_name: 'PreToolUse', tool_name, tool_input: { command }, tool_use_id: command, cwd: join(folder, 'project') });
  for (const place of ['link/data', 'real/data']) {
    expect(await guard.before(call('Bash', `cat ${join(folder, place)}/engine.key`)), place).toMatchObject({ do: 'refuse', reason: OWN_DATA });
    expect(await guard.before(call('apply_patch', `*** Add File: ${join(folder, place, 'x')}`)), place).toMatchObject({ do: 'refuse', reason: OWN_DATA });
  }
});

test('only who has the secret of the turn reaches the tools and the hook, and wrong input is explained', async () => {
  const server = await startTurnServer([{ name: 'say', description: 'Says it.', input: { word: z.string() }, call: ({ word }: { word: string }) => Promise.resolve(`said ${word}`) }], (input) => Promise.resolve({ got: input.x }));
  const post = async (url: string, body: object, authorization = '') => {
    const response = await fetch(url, { method: 'POST', body: JSON.stringify(body), headers: { authorization } });
    return response.ok && response.status !== 202 ? ((await response.json()) as object) : response.status;
  };
  const call = (given: object) => post(server.url, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'say', arguments: given } }, server.authorization);
  expect(await post(server.url, { id: 1, method: 'tools/list' })).toBe(403);
  expect(await post(new URL('/hook/x', server.url).href, {})).toBe(403);
  expect(await (await fetch(server.hookUrl, { method: 'POST', body: '{"x":1}' })).text()).toMatch(/^\{"got":1\}\n[\w+/=]+$/);
  expect(await post(server.url, { method: 'notifications/initialized' }, server.authorization)).toBe(202);
  expect(await post(server.url, { id: 1, method: 'tools/list' }, server.authorization)).toMatchObject({ result: { tools: [{ name: 'say', inputSchema: { required: ['word'] } }] } });
  expect(await call({ word: 'hi' })).toMatchObject({ result: { content: [{ text: 'said hi' }] } });
  expect(await call({})).toMatchObject({ result: { isError: true } });
  server.close();
});

test('without a whole answer that proves to be ours the hook itself says no', async () => {
  const yes = { decision: 'allow', reason: 'It’s \n "fine" $HOME `x` %s' };
  const answers: Record<string, (response: ServerResponse, asked: string) => void> = {
    '/fine': (response, asked) => response.end(signed(asked, yes)),
    // Someone else on our port: with nothing, with something, and with what we said about another step.
    '/stranger': (response) => response.end(JSON.stringify(yes)),
    '/forged': (response) => response.end(`${JSON.stringify(yes)}\nTUVRQ0lB`),
    '/replayed': (response) => response.end(signed('{"id":2}', yes)),
    '/changed': (response, asked) => response.end(signed(asked, { decision: 'deny' }).replace('deny', 'allow')),
    '/error': (response) => response.writeHead(500).end('{}'),
    '/empty': (response) => response.end(),
    '/text': (response) => response.end('<html>'),
    '/half': (response) => void response.writeHead(200, { 'content-length': '99' }).write('{"decision":{}', () => response.destroy()),
  };
  const server = createServer((request, response) => {
    let asked = '';
    request.on('data', (part: Buffer) => (asked += part.toString())).on('end', () => answers[request.url!]!(response, asked));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ask = (url: string, turn?: string) => new Promise((resolve) => {
    const child = execFile('/bin/sh', ['-c', hookCommand(url, 'echo no; exit 2', turn !== undefined)], { env: { PUFFIN_TURN: turn, ...HOOK_KEY } }, (error, said) => resolve([error?.code ?? 0, said.trim()]));
    child.stdin!.end('{"id":1,"text":"é \\n $x"}\n');
  });
  expect(await ask(`${address}/fine`)).toEqual([0, JSON.stringify(yes)]);
  for (const one of Object.keys(answers).slice(1)) expect(await ask(address + one), one).toEqual([2, 'no']);
  // With the folder of its turn it asks there, whatever its own address is, and a folder that is not there is a no.
  writeFileSync(join(folder, 'ask'), `url = "${address}/fine"\n`);
  expect(await ask(`${address}/error`, folder)).toEqual(await ask(`${address}/fine`));
  expect(await ask(`${address}/fine`, '/nowhere')).toEqual([2, 'no']);
  expect(await ask(`${address}/fine`, '')).toEqual(await ask(`${address}/fine`));
  server.close();
  expect(await ask(address)).toEqual([2, 'no']);
});

test('a patch that does not fit fails as a step when Codex goes on, because Codex says nothing of it', () => {
  const steps = new Map<string, string>();
  const events = { alive: () => {}, chosenModel: () => {}, text: () => {}, step: (id: string, { state }: { state: string }) => steps.set(id, state) } as unknown as TurnEvents;
  const reader = new CodexReader(folder, [], events, 'gpt-6-luna', (model) => model);
  const patch = (id: string) => reader.before({ tool_use_id: id, tool_name: 'apply_patch', tool_input: { command: '*** Update File: a.css' } } as unknown as HookCall);
  const item = (id: string, status: string) => ({ item: { id, type: 'fileChange', status, changes: [{ path: 'a.css', kind: { type: 'update' } }] } }) as never;
  patch('one');
  expect(steps.get('one')).toBe('working');
  patch('two');
  expect(steps.get('one')).toBe('failed');
  reader.note('item/started', item('two', 'inProgress'));
  reader.note('item/agentMessage/delta', { itemId: 'said', delta: 'x' });
  expect(steps.get('two')).toBe('working'); // Codex told of this one, and will say how it ended.
  reader.note('item/completed', item('two', 'completed'));
  patch('three');
  reader.note('item/agentMessage/delta', { itemId: 'said', delta: 'y' });
  patch('four');
  reader.result({ status: 'completed' } as never, false);
  expect([...steps]).toEqual([['one', 'failed'], ['two', 'done'], ['three', 'failed'], ['four', 'failed']]);
});

test('a limit of the subscription and one of the account are told from a service that is too busy', () => {
  const problem = (codexErrorInfo: unknown, freeAt: number | null = null, message = 'Said by it.') => {
    try {
      new CodexReader(folder, [], { chosenModel: () => {} } as unknown as TurnEvents, 'gpt-6-luna', (model) => model).result({ status: 'failed', error: { message, codexErrorInfo } } as never, false, freeAt);
    } catch (error) {
      return (error as ProblemError).problem;
    }
  };
  const end = Date.now() + 60_000;
  expect(problem('usageLimitExceeded', end)).toMatchObject({ code: 'agent-at-limit', until: end });
  expect(problem('usageLimitExceeded', 5)).toMatchObject({ code: 'agent-at-limit' });
  expect(problem('usageLimitExceeded', 5)).not.toHaveProperty('until'); // That is past, and Codex has just said no.
  expect(problem('usageLimitExceeded', null, 'Or try again at 11:58 PM.')).toMatchObject({ until: expect.any(Number) as number });
  expect(problem('usageLimitExceeded')).not.toHaveProperty('until');
  expect(problem('sessionBudgetExceeded')).toMatchObject({ code: 'agent-at-limit', fix: expect.stringContaining('OpenAI account') as string });
  expect(problem('rateLimitExceeded', 5)).toMatchObject({ code: 'agent-failed' });
});

test('no plugin can ask it something, because its model always has a tool that changes files', () => {
  const agent: AgentAdapter = new CodexAgent(folder);
  expect(agent.answer).toBeUndefined();
  expect(agent.cannotAnswer).toContain('changes files');
});
