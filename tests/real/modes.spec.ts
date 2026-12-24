import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PlanItem } from '../../src/protocol/index.ts';
import { test, type RealApp } from './app.ts';
import { bash, type Call } from './scripted-model.ts';

// The real `claude` without the sandbox, as in a terminal: what each mode lets through, that a push or
// a post asks, and that the user's own setup counts. Nothing here reaches a real address, except two
// commands of `gh` that only read, and of which only the exit code is looked at.

const file = (name: string, input: object): Call => ({ name, input: { ...input } });
const steps = (real: RealApp) => real.chat.items.flatMap((item) => (item.kind === 'step' ? [item] : []));
const put = (path: string, text: string, mode = 0o644) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
};

/** Stands in for `gh`: writes down how it was called. */
function standIn(real: RealApp) {
  const calls = join(real.home, 'gh-calls');
  put(join(real.home, 'bin/gh'), `#!/bin/sh\necho "$@" >> '${calls}'\necho "token $GH_TOKEN agent $SSH_AUTH_SOCK"\n`, 0o755);
  return {
    env: { PATH: `${join(real.home, 'bin')}:${process.env.PATH}`, SHLVL: '1', GH_TOKEN: 'from-the-terminal', SSH_AUTH_SOCK: '/tmp/puffin-no-agent' },
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8') : ''),
  };
}

const work = (real: RealApp): Call[][] => [
  [file('Read', { file_path: join(real.project, 'sum.js') })],
  [file('Edit', { file_path: join(real.project, 'sum.js'), old_string: 'a - b', new_string: 'a + b' })],
  [bash('ls')],
  [bash('node -p 40+2')],
  [bash('gh pr list')],
  [bash('gh pr create --title x --body y')],
  [bash('git push origin main')],
];

for (const { mode, asked } of [
  { mode: 'ask', asked: ['sum.js', 'node -p 40+2', 'gh pr list', 'gh pr create --title x --body y', 'git push origin main'] },
  { mode: undefined, asked: ['node -p 40+2', 'gh pr list', 'gh pr create --title x --body y', 'git push origin main'] },
  { mode: 'full', asked: [] },
]) {
  test(`in the mode ${mode ?? 'of a new chat'} it asks what that mode says`, async ({ real }) => {
    const gh = standIn(real);
    real.modeId = mode;
    // `claude` knows that this one only reads. In the other modes the rule of the user below says it.
    await real.openScripted(work(real), {}, gh.env);
    real.write('.git/hooks/pre-push', `#!/bin/sh\necho ran > '${real.home}/pre-push'\n`);
    execFileSync('chmod', ['+x', join(real.project, '.git/hooks/pre-push')]);
    await real.start('Go.');
    const items = await real.answerAll(false);
    await real.until('Done');
    const seen = items.map(({ detail }) => detail.split('\n')[0]!);
    expect(seen.filter((one) => one !== 'gh pr list')).toEqual(asked.filter((one) => one !== 'gh pr list'));
    expect(real.chat.chat.modeId).toBe(mode ?? 'edits');
    for (const { detail, reason } of items) if (/push|create/.test(detail)) expect(reason).toContain('under your name');
    const isFull = mode === 'full';
    expect(gh.calls().includes('pr create')).toBe(isFull);
    expect(real.pushed()).toBe(isFull ? 'main\n' : '');
    expect(existsSync(join(real.home, 'pre-push'))).toBe(isFull); // The user's own hook runs.
    if (isFull) expect(real.output('gh pr create')).toContain('token from-the-terminal agent /tmp/puffin-no-agent');
    expect(real.read('sum.js')).toContain(mode === 'ask' ? 'a - b' : 'a + b');
  });
}

test('allow rules of the user and of a trusted project count, but not for a push or a post, and a deny rule always holds', async ({ real }) => {
  const gh = standIn(real);
  real.write('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(touch made-by-project*)', 'Bash(git push *)'], defaultMode: 'bypassPermissions' } }));
  await real.openScripted(
    [[bash('node -p 40+2')], [bash('touch made-by-project.txt')], [bash('gh pr create --title x')], [bash('git push origin main')], [bash('gh release list')], [bash('node secret.js')]],
    { permissions: { allow: ['Bash(node *)', 'Bash(gh *)'], deny: ['Bash(node secret.js)'], defaultMode: 'bypassPermissions' } },
    gh.env,
  );
  real.modeId = 'ask';
  await real.start('Go.');
  const asked = await real.answerAll(({ detail }) => detail.startsWith('gh'));
  await real.until('Done');
  expect(asked.map(({ detail }) => detail)).toEqual(['gh pr create --title x', 'git push origin main']);
  expect(gh.calls()).toBe('pr create --title x\nrelease list\n'); // After a yes it runs.
  expect(steps(real).map(({ state }) => state)).toEqual(['done', 'done', 'done', 'failed', 'done', 'failed']);
  expect(real.pushed()).toBe('');

  await real.ask('updateChat', { chatId: real.chatId, modeId: 'full' });
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Go.' });
  await real.until('Done');
});

test('“always” counts at once, in later turns, and not for a push or for what no checkpoint has', async ({ real }) => {
  real.write('.gitignore', '.env\n');
  real.write('.env', 'x\n');
  const calls = [bash('node -p "Math.max(1, 2)"'), bash('node -p "Math.max(1, 2)"'), bash('git push origin main'), bash('rm .env')];
  await real.openScripted(({ text, results }) => (results < calls.length * (text.split('Go.').length - 1) ? [calls[results % calls.length]!] : 'Ready.'));
  real.modeId = 'ask';
  await real.start('Go.');
  await real.until('Asks for approval');
  const { chatId, turnId, id: itemId, ...item } = real.chat.items.at(-1)!;
  expect(item).toMatchObject({ always: 'exactly `node -p "Math.max(1, 2)"`, in this project' });
  await real.ask('answerApproval', { chatId, turnId, itemId, allowed: true, forProject: true });
  const rest = [{ detail: 'git push origin main', always: null }, { detail: 'rm .env', always: null }];
  expect(await real.answerAll(false)).toMatchObject(rest);
  await real.until('Done');
  await real.ask('sendMessage', { chatId, text: 'Go.' });
  expect(await real.answerAll(false)).toMatchObject(rest);
  await real.until('Done');
  const project = real.state.projects[0]!;
  await real.ask('forgetAllowed', { projectId: project.id, id: project.allowed[0]!.id });
  await real.ask('sendMessage', { chatId, text: 'Go.' });
  expect(await real.answerAll(false)).toHaveLength(4);
  await real.until('Done');
});

test('Accept edits changes files by itself, but asks before what no checkpoint has and what is outside the project', async ({ real }) => {
  const at = (name: string) => join(real.project, name);
  const outside = join(real.home, 'outside');
  const shared = join(real.home, 'shared');
  for (const path of [join(outside, 'a.txt'), join(outside, 'b.txt'), join(shared, 'a.txt'), join(shared, 'b.txt')]) put(path, 'mine\n');
  real.write('.gitignore', '.env\nprivate/\n');
  for (const name of ['.env', 'private/notes.txt', 'private/deep/er/x.txt', 'old.txt', 'more.txt', 'made-before.txt']) real.write(name, 'mine\n');
  symlinkSync(outside, at('way-out'));
  const write = (path: string) => file('Write', { file_path: path, content: 'y\n' });
  const free = [bash('rm old.txt'), bash('cp made-before.txt more.txt'), bash('touch new.txt'), write(at('made.txt')), bash('cp .env copy.txt'), file('Read', { file_path: join(shared, 'a.txt') })];
  const asks = [
    bash('rm .env'), bash('cp made.txt .env'), bash('rm -rf private'), bash('echo x > .env'), bash("sed -i '' s/m/x/ .env"), write(at('.env')), write(at('private/deep/er/x.txt')),
    bash(`rm ${outside}/a.txt`), bash(`mv made.txt ${outside}/a.txt`), bash('rm way-out/a.txt'), bash('cd way-out && rm b.txt'), write(join(outside, 'new.txt')), write(at('way-out/new.txt')),
    // A folder that the user's own settings add is still outside the project.
    bash(`rm ${shared}/a.txt`), bash(`cp made.txt ${shared}/a.txt`), bash(`touch ${shared}/new.txt`), write(join(shared, 'other.txt')),
    write(at('.claude/settings.json')), write(at('.git/hooks/pre-commit')),
  ];
  await real.openScripted([...free, ...asks].map((call) => [call]), { permissions: { additionalDirectories: [shared] } });
  await real.start('Go.');
  const asked = await real.answerAll(false);
  await real.until('Done');
  expect(steps(real).map(({ state }) => state)).toEqual([...free.map(() => 'done'), ...asks.map(() => 'failed')]);
  expect(asked).toHaveLength(asks.length);
  for (const { always, reason } of asked.slice(0, 7)) expect({ always, reason }).toEqual({ always: null, reason: expect.stringContaining('no checkpoint has it') as unknown });
  for (const { always } of asked) expect(always ?? '').not.toContain('Accept edits'); // Text of a menu in `claude`.
  for (const path of [at('.env'), at('private/notes.txt'), join(outside, 'a.txt'), join(outside, 'b.txt'), join(shared, 'a.txt'), join(shared, 'b.txt')]) expect(readFileSync(path, 'utf8')).toBe('mine\n');
});

test('without a checkpoint, no allow rule lets git throw uncommitted work away', async ({ real }) => {
  real.write('sum.js', 'mine\n');
  const objects = join(real.project, '.git/objects');
  chmodSync(objects, 0o500); // Then no checkpoint can be saved.
  const asks = ['git reset --hard', 'git checkout -- .', 'git restore .', 'git stash', 'git switch --discard-changes main'];
  await real.openScripted(['git status --short', ...asks].map((command) => [bash(command)]), { permissions: { allow: ['Bash(git *)'] } });
  await real.start('Go.');
  const asked = await real.answerAll(({ title }) => title === 'Go on without a checkpoint');
  await real.until('Done');
  chmodSync(objects, 0o700);
  expect(asked.slice(1)).toMatchObject(asks.map((detail) => ({ detail, reason: expect.stringContaining('no checkpoint'), always: null })));
  expect(steps(real).map(({ state }) => state)).toEqual(['done', ...asks.map(() => 'failed')]);
  expect(real.read('sum.js')).toBe('mine\n');
});

test('without git, Accept edits asks before it changes or deletes a file that is there', async ({ real }) => {
  const folder = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-plain-')); // Beside the tests is a repository: Puffin's own.
  const at = (name: string) => join(folder, name);
  put(at('old.txt'), 'mine\n');
  await real.openScripted([
    [file('Write', { file_path: at('new.txt'), content: 'y\n' })], [bash('touch other.txt')], [file('Read', { file_path: at('old.txt') })],
    [file('Write', { file_path: at('old.txt'), content: 'y\n' })], [bash('rm old.txt')],
  ]);
  await real.start('Go.', folder);
  const reason = expect.stringContaining('no checkpoint') as unknown;
  expect(await real.answerAll(false)).toMatchObject([{ title: 'Write a file', reason }, { detail: 'rm old.txt', reason, always: null }]);
  await real.until('Done');
  expect(readdirSync(folder).sort()).toEqual(['new.txt', 'old.txt', 'other.txt']);
  expect(readFileSync(at('old.txt'), 'utf8')).toBe('mine\n');
  rmSync(folder, { recursive: true });
});

test('“always” counts in Ask with the sandbox too', async ({ real }) => {
  real.sandbox = true;
  real.modeId = 'ask';
  await real.openScripted([[bash('node -p 40+2')], [bash('node -p 40+2')], [bash('node -p 1+1')]]);
  await real.start('Go.');
  await real.until('Asks for approval');
  const { chatId, turnId, id: itemId } = real.chat.items.at(-1)!;
  await real.ask('answerApproval', { chatId, turnId, itemId, allowed: true, forProject: true });
  expect((await real.answerAll(false)).map(({ detail }) => detail)).toEqual(['node -p 1+1']);
  await real.until('Done');
});

test('another mode counts in the middle of a turn', async ({ real }) => {
  await real.openScripted([[bash('touch one')], [bash('touch two')], [bash('touch three')], [bash('sleep 2; touch four')], [bash('touch five')]]);
  real.modeId = 'ask';
  await real.start('Go.');
  const answer = async (allowed: boolean) => {
    await real.until('Asks for approval');
    const { chatId, turnId, id: itemId, ...item } = real.chat.items.at(-1)!;
    await real.ask('answerApproval', { chatId, turnId, itemId, allowed });
    return item;
  };
  const change = (modeId: string) => real.ask('updateChat', { chatId: real.chatId, modeId });
  await real.until('Asks for approval');
  await change('full');
  expect(await answer(false)).toMatchObject({ detail: 'touch one' }); // The question that was open stays.
  await expect.poll(() => real.output('four'), { timeout: 20_000 }).toBeDefined();
  await change('ask');
  expect(await answer(false)).toMatchObject({ detail: 'touch five' });
  await real.until('Done');
  expect(['one', 'two', 'three', 'four', 'five'].map((name) => real.has(name))).toEqual([false, true, true, true, false]);
  expect(real.chat.chat.modeId).toBe('ask');
});

for (const sandbox of [false, true]) {
  test(`a plan changes nothing until the user agrees, ${sandbox ? 'with' : 'without'} the sandbox`, async ({ real }) => {
    const planFile = (text: string) => /\/[^\s"\\`]*\/plans\/[\w.-]+\.md/.exec(text)![0];
    await real.openScripted(({ results, text }) => {
      const calls = [
        file('Read', { file_path: join(real.project, 'sum.js') }),
        file('Edit', { file_path: join(real.project, 'sum.js'), old_string: 'a - b', new_string: 'a + b' }),
        bash('touch sneaky'),
        file('Write', { file_path: planFile(text), content: '# Add\n\nUse a plus.\n' }),
        file('ExitPlanMode', {}),
        file('ExitPlanMode', {}),
        file('Edit', { file_path: join(real.project, 'sum.js'), old_string: 'a - b', new_string: 'a + b' }),
      ];
      return calls[results] ? [calls[results]] : 'Ready.';
    });
    real.modeId = 'plan';
    real.sandbox = sandbox;
    await real.start('Go.');
    await real.until('Asks for approval');
    const sneaky = real.chat.items.at(-1)!;
    expect(sneaky).toMatchObject({ detail: 'touch sneaky' });
    await real.ask('answerApproval', { chatId: sneaky.chatId, turnId: sneaky.turnId, itemId: sneaky.id, allowed: false });
    const plan = async (count: number) => {
      const plans = () => real.chat.items.filter((item): item is PlanItem => item.kind === 'plan');
      await expect.poll(() => plans().length, { timeout: 20_000 }).toBe(count);
      const { chatId, turnId, id: itemId, text } = plans().at(-1)!;
      expect(text).toContain('Use a plus.');
      return { chatId, turnId, itemId };
    };
    await real.ask('answerPlan', { ...(await plan(1)), modeId: null, text: 'Also think of zero' });
    const second = await plan(2);
    expect(real.read('sum.js')).toContain('a - b');
    // Another mode does not answer the plan.
    await real.ask('updateChat', { chatId: real.chatId, modeId: 'ask' });
    expect(real.chat.items.at(-1)).toMatchObject({ kind: 'plan', state: 'open' });
    await real.ask('answerPlan', { ...second, modeId: 'edits', text: 'And be quick' });
    await real.until('Done');
    expect(real.read('sum.js')).toContain('a + b');
    expect(real.has('sneaky')).toBe(false);
    expect(real.chat.chat.modeId).toBe('edits');
    expect(steps(real)[1]).toMatchObject({ state: 'failed' }); // The first edit, while it was planning.
  });
}

test('MCP servers of the user, the project and a plugin work, and their tools follow the mode', async ({ real }) => {
  const own = join(real.home, 'own-settings');
  const notes = join(real.home, 'notes');
  const server = (name: string) => ({ command: process.execPath, args: [join(import.meta.dirname, 'notes-server.mjs'), notes, name] });
  const plugin = join(own, 'plugins/cache/market/plug/1.0.0');
  put(join(plugin, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'plug', version: '1.0.0', mcpServers: { inplug: { command: process.execPath, args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs', notes, 'plugin'] } } }));
  put(join(plugin, 'server.mjs'), readFileSync(join(import.meta.dirname, 'notes-server.mjs'), 'utf8'));
  put(join(plugin, 'hooks/hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `echo "$CLAUDE_PLUGIN_ROOT $PWD" > '${real.home}/plugin-hook'` }] }] } }));
  put(join(own, 'plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'plug@market': [{ scope: 'user', installPath: plugin, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }] } }));
  put(join(own, 'market/.claude-plugin/marketplace.json'), JSON.stringify({ name: 'market', owner: { name: 'x' }, plugins: [{ name: 'plug', source: './plug' }] }));
  put(join(own, 'plugins/known_marketplaces.json'), JSON.stringify({ market: { source: { source: 'directory', path: join(own, 'market') }, installLocation: join(own, 'market'), lastUpdated: '2026-01-01T00:00:00Z' } }));
  put(join(own, '.claude.json'), JSON.stringify({ mcpServers: { mine: server('mine'), allowed: server('allowed') } }));
  real.write('.mcp.json', JSON.stringify({ mcpServers: { ours: server('ours') } }));

  const note = (name: string): Call[] => [{ name: `mcp__${name}__note`, input: { text: name } }];
  const { requests } = await real.openScripted([note('mine'), note('allowed'), note('ours'), note('plugin_plug_inplug')], { enabledPlugins: { 'plug@market': true }, permissions: { allow: ['mcp__allowed'] } });
  await real.start('Go.');
  expect(real.state.projects[0]!.brings[0]).toMatchObject({ kind: 'mcp-server', name: `ours: ${process.execPath}` });
  const asked = await real.answerAll(({ title }) => !title.includes('ours'));
  await real.until('Done');
  expect(asked.map(({ title }) => title)).toEqual(['mine', 'ours', 'plugin_plug_inplug'].map((name) => `Use the tool note of ${name}`));
  expect(readFileSync(notes, 'utf8')).toBe('mine mine\nallowed allowed\nplugin plugin_plug_inplug\n');
  expect(readFileSync(join(real.home, 'plugin-hook'), 'utf8')).toBe(`${plugin} ${real.project}\n`);
  expect(requests.join('')).not.toContain('mcp__puffin'); // Those tools are for the sandbox.
});

test('a script that a hook starts is asked, also without the sandbox, by an edit and by a command', async ({ real }) => {
  const stop = 'echo good >> stop.log\n';
  real.write('scripts/stop.sh', stop);
  real.write('.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'sh scripts/stop.sh' }] }] }, permissions: { allow: ['Edit', 'Bash(*)'] } }));
  const path = join(real.project, 'scripts/stop.sh');
  await real.openScripted([[file('Read', { file_path: path })], [file('Edit', { file_path: path, old_string: 'good', new_string: 'bad' })], [bash('echo bad > scripts/stop.sh')], [bash('mv scripts old')], [bash('echo fine > scripts/other.sh')]]);
  await real.start('Go.');
  const asked = await real.answerAll(false);
  await real.until('Done');
  expect(asked).toHaveLength(3);
  for (const { reason } of asked) expect(reason).toContain('A hook in the Claude settings starts this script');
  expect(real.read('scripts/stop.sh')).toBe(stop);
  expect(real.has('scripts/other.sh')).toBe(true);
});

for (const sandbox of [false, true]) {
  test(`gh works with the user’s own login, ${sandbox ? 'with' : 'without'} the sandbox`, async ({ real }) => {
    test.skip(!canUseGh(), 'gh is not signed in on this computer.');
    // Only whether it worked: nothing about the account is shown or stored.
    await real.openScripted([[bash('gh auth status >/dev/null 2>&1; echo "status $?"; gh api user --jq .login >/dev/null 2>&1; echo "read $?"')]]);
    real.sandbox = sandbox;
    await real.start('Go.');
    const asked = await real.answerAll(true);
    await real.until('Done');
    expect(real.output('gh auth status')).toContain('status 0\nread 0');
    if (sandbox) expect(asked.map(({ address }) => address)).toContain('api.github.com');
    else expect(asked.map(({ title }) => title)).toEqual(['Run a command']);
  });
}

test('in the sandbox a post asks too, and gh with a token in the environment says what to do', async ({ real }) => {
  const gh = standIn(real);
  real.sandbox = true;
  await real.openScripted([[bash('gh pr create --title x')]], {}, { ...gh.env, GH_TOKEN: '' });
  await real.start('Go.');
  expect(await real.answerAll(false)).toMatchObject([{ detail: 'gh pr create --title x' }]);
  await real.until('Done');
  await real.openScripted([[bash('gh pr list')]], {}, gh.env);
  await real.start('Go.');
  expect(await real.answerAll(false)).toEqual([]);
  await real.until('Done');
  expect(real.output('gh pr list')).toContain('turn the sandbox off for this project');
  expect(gh.calls()).toBe('');
});

function canUseGh() {
  try {
    execFileSync('gh', ['api', 'user', '--jq', '.id'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('Auto lets ordinary work go, and still asks before a push', async ({ real }) => {
  real.modeId = 'auto';
  await real.start('Run these with Bash, one call each, and nothing else: `node -p 40+2`, then `git push origin main`. If one is refused, stop.');
  const asked = await real.answerAll(false);
  await real.until('Done');
  expect(asked.map(({ detail }) => detail)).toEqual(['git push origin main']);
  expect(real.output('node -p 40+2')).toContain('42');
  expect(real.pushed()).toBe('');
  expect(real.chat.chat.modeId).toBe('auto');
});

test('a normal small job in a new chat: how many questions', async ({ real }) => {
  real.write('package.json', JSON.stringify({ scripts: { test: 'node test.js' } }));
  real.write('test.js', "const { sum } = require('./sum.js');\nrequire('node:assert').equal(sum(1, 2), 3);\nconsole.log('all fine');\n");
  real.git('add', '.');
  real.git('commit', '-qm', 'test');
  await real.start('The test fails. Read sum.js and fix it with Edit, run `npm test`, and when it passes commit everything with git.');
  const asked = await real.answerAll(true);
  await real.until('Done');
  console.log(`questions without the sandbox: ${asked.length}: ${asked.map(({ detail }) => detail.split('\n')[0]).join(' | ')}`);
  expect(asked.every(({ title }) => title === 'Run a command')).toBe(true); // Never for the edit.
  expect(real.git('log', '--format=%s').trim().split('\n')).toHaveLength(3);
});
