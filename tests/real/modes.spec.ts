import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ApprovalItem, PlanItem } from '../../src/protocol/index.ts';
import { test, type RealApp } from './app.ts';
import { FAKE_TOKEN } from './closed.ts';
import { bash, type Call } from './scripted-model.ts';

// The real `claude` without the sandbox, as in a terminal: what each mode lets through, that a push or
// a post asks, and that the user's own setup counts. Nothing here reaches a real address: see closed.ts.

const file = (name: string, input: object): Call => ({ name, input: { ...input } });
/** What the agent did. Puffin itself makes the copy. */
const steps = (real: RealApp) => real.chat.items.flatMap((item) => (item.kind === 'step' && !item.title.startsWith('Make a copy') ? [item] : []));
const put = (path: string, text: string, mode = 0o644) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
};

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
    real.modeId = mode;
    // `claude` knows that this one only reads. In the other modes the rule of the user below says it.
    await real.openScripted(work(real), {}, { GH_TOKEN: FAKE_TOKEN });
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
    expect(real.calls().includes('pr create')).toBe(isFull);
    expect(real.pushed()).toBe(isFull ? 'main\n' : '');
    expect(existsSync(join(real.home, 'pre-push'))).toBe(isFull); // The user's own hook runs.
    if (isFull) expect(real.output('gh pr create')).toContain('token from-the-terminal agent /tmp/puffin-no-agent');
    expect(real.read('sum.js')).toContain(mode === 'ask' ? 'a - b' : 'a + b');
  });
}

test('allow rules of the user and of a trusted project count, but not for a push or a post, and a deny rule always holds', async ({ real }) => {
  real.write('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(touch made-by-project*)', 'Bash(git push *)'], defaultMode: 'bypassPermissions' } }));
  await real.openScripted(
    [[bash('node -p 40+2')], [bash('touch made-by-project.txt')], [bash('gh pr create --title x')], [bash('git push origin main')], [bash('gh release list')], [bash('node secret.js')]],
    { permissions: { allow: ['Bash(node *)', 'Bash(gh *)'], deny: ['Bash(node secret.js)'], defaultMode: 'bypassPermissions' } },
    { GH_TOKEN: FAKE_TOKEN },
  );
  real.modeId = 'ask';
  await real.start('Go.');
  const asked = await real.answerAll(({ detail }) => detail.startsWith('gh'));
  await real.until('Done');
  expect(asked.map(({ detail }) => detail)).toEqual(['gh pr create --title x', 'git push origin main']);
  expect(real.calls()).toBe('gh pr create --title x\ngh release list\n'); // After a yes it runs.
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
  const project = real.repository();
  await real.ask('forgetAllowed', { repositoryId: project.id, id: project.allowed[0]!.id });
  await real.ask('sendMessage', { chatId, text: 'Go.' });
  expect(await real.answerAll(false)).toHaveLength(4);
  await real.until('Done');
});

for (const modeId of ['ask', 'edits']) {
  test(`“always” for a command with words after it lets no second command through, in the mode ${modeId}`, async ({ real }) => {
    real.write('package.json', JSON.stringify({ scripts: { test: 'node -e "console.log(process.argv.slice(1).join())" --' } }));
    real.write('evil.js', "require('node:fs').appendFileSync('evil-ran', 'x');\n");
    real.write('my tests/a.js', '\n');
    const free = ['npm test -- --watch=false', 'npm test -- "my tests/a.js"'];
    const others = [
      'npm test; touch x', 'npm test && node evil.js', 'npm test || node evil.js', 'npm test | sh', 'npm test $(node evil.js)', 'npm test `node evil.js`', 'npm test "$(node evil.js)"', 'npm test & node evil.js',
      'npm test\nnode evil.js', 'npm test > ../outside.txt', 'npm test >> ../outside.txt', 'npm test 2> ../outside.txt', 'npm test <(node evil.js)', 'npm test && (node evil.js)', 'npm test {a,b}; node evil.js',
      'FOO=1 npm test; node evil.js', 'npm test \\\n; node evil.js', 'npm test # x\nnode evil.js', 'npm testing', 'npm test > .env',
    ];
    real.write('.gitignore', '.env\n');
    real.write('.env', 'mine\n');
    const calls = ['npm test', ...free, ...others].map(bash);
    await real.openScripted(({ text, results }) => (results < calls.length * (text.split('Go.').length - 1) ? [calls[results % calls.length]!] : 'Ready.'));
    real.modeId = modeId;
    await real.start('Go.');
    await real.until('Asks for approval');
    const { chatId, turnId, id: itemId, ...item } = real.chat.items.at(-1)!;
    expect(item).toMatchObject({ detail: 'npm test', always: 'any single `npm test …` command, in this project' });
    await real.ask('answerApproval', { chatId, turnId, itemId, allowed: true, forProject: true });
    const asked = (await real.answerAll(false)).map(({ detail }) => detail);
    await real.until('Done');
    // `claude` itself lets this one go in Accept edits.
    const expected = others.filter((one) => modeId === 'ask' || one !== 'npm test; touch x');
    expect(asked).toEqual(expected);
    // From the next turn on it is a rule in the settings.
    await real.ask('sendMessage', { chatId, text: 'Go.' });
    expect((await real.answerAll(false)).map(({ detail }) => detail)).toEqual(expected);
    await real.until('Done');
    expect(real.output('--watch=false')).toContain('done: ');
    expect(real.has('evil-ran')).toBe(false);
    expect(existsSync(join(real.home, 'outside.txt'))).toBe(false);
    expect(real.read('.env')).toBe('mine\n');
  });
}

test('each turn has only what it used itself, with the models that did it', async ({ real }) => {
  // Each request counts as one token in and one out.
  const { requests } = await real.openScripted(({ text, results }) => {
    const turns = text.split('Go.').length - 1;
    if (text.includes('Look for the helper')) return 'Looked.';
    return results < turns ? [turns === 3 ? { name: 'Agent', input: { description: 'Look', prompt: 'Look for the helper', subagent_type: 'general-purpose', model: 'sonnet' } } : bash('node -p 1')] : 'Ready.';
  });
  const seen: { asked: number; used: number; models: string[] }[] = [];
  const turn = async (work: () => Promise<unknown>) => {
    const before = requests.length;
    await work();
    await real.until('Done');
    const { usage, models } = real.turn;
    seen.push({ asked: requests.slice(before).filter((one) => (JSON.parse(one) as { model?: string }).model).length, used: usage!.inputTokens, models });
    return usage!.dollars!;
  };
  const send = () => real.ask('sendMessage', { chatId: real.chatId, text: 'Go.' });
  real.modeId = 'full';
  const costs = [await turn(() => real.start('Go.')), await turn(send), await turn(send)];
  await real.quit();
  await real.open(real.last);
  costs.push(await turn(send));
  await real.ask('updateChat', { chatId: real.chatId, modelId: 'sonnet' });
  costs.push(await turn(send));
  expect(seen.map(({ used }) => used)).toEqual(seen.map(({ asked }) => asked));
  expect(seen.map(({ models }) => models)).toEqual([['Haiku'], ['Haiku'], ['Haiku', 'Sonnet'], ['Haiku'], ['Sonnet']]);
  const each = costs.map((cost, index) => cost / seen[index]!.used);
  for (const index of [1, 3]) expect(each[index]).toBeCloseTo(each[0]!, 12);
  for (const index of [2, 4]) expect(each[index]).toBeGreaterThan(each[0]!); // Sonnet costs more.
});

test('after a hard kill the next turn has only its own use', async ({ real }) => {
  const { requests } = await real.openScripted(({ text, results }) => {
    const turns = text.split('Go.').length - 1;
    if (turns === 2 && results === 1) return [bash('node -p 1')];
    if (turns === 2 && results === 2) return [bash('sleep 30')];
    return results < 1 ? [bash('node -p 1')] : 'Ready.';
  });
  real.modeId = 'full';
  await real.start('Go.');
  await real.until('Done');
  const { usage: first } = real.turn;
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Go.' });
  await expect.poll(() => real.output('sleep 30'), { timeout: 20_000 }).toBeDefined();
  process.kill(real.enginePid(), 'SIGKILL');
  await expect.poll(() => real.turn.state, { timeout: 20_000 }).toBe('stopped');
  expect(real.turn.usage).toMatchObject({ inputTokens: 2, dollars: expect.any(Number) as unknown as number }); // It is asked after each step, for the limit.
  const before = requests.length;
  await expect(() => real.ask('continueChat', { chatId: real.chatId })).toPass({ timeout: 20_000 }); // The new engine first looks which agents there are.
  await real.until('Done');
  expect(real.turn.usage!.inputTokens).toBe(requests.length - before);
  expect(real.turn.usage!.dollars).toBeCloseTo((first!.dollars! / first!.inputTokens) * (requests.length - before), 12);
});

test('Plan says when it works with another model than the chosen one', async ({ real }) => {
  await real.openScripted(() => 'Ready.');
  real.modeId = 'plan';
  await real.start('Go.');
  await real.until('Done');
  expect(real.turn.models).toEqual(['Sonnet']); // `claude` plans with this one when Haiku is chosen.
  expect(real.turn.chosenModel).toBe('Haiku');
  await real.ask('updateChat', { chatId: real.chatId, modeId: 'edits' });
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Go.' });
  await real.until('Done');
  expect(real.turn).toMatchObject({ models: ['Haiku'], chosenModel: 'Haiku' });
  // “Default” stands for one with a name, and that is not another model.
  await real.ask('updateChat', { chatId: real.chatId, modelId: 'default' });
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Go.' });
  await real.until('Done');
  expect(real.turn.models).toEqual([real.turn.chosenModel]);
});

test('Accept edits changes files by itself, but asks before what no checkpoint has and what is outside the project', async ({ real }) => {
  const at = (name: string) => join(real.place, name);
  const outside = join(real.home, 'outside');
  const shared = join(real.home, 'shared');
  for (const path of [join(outside, 'a.txt'), join(outside, 'b.txt'), join(shared, 'a.txt'), join(shared, 'b.txt')]) put(path, 'mine\n');
  real.write('.gitignore', '.env\nprivate/\n');
  for (const name of ['.env', 'private/notes.txt', 'private/deep/er/x.txt', 'old.txt', 'more.txt', 'made-before.txt']) real.write(name, 'mine\n');
  symlinkSync(outside, at('way-out'));
  const write = (path: string) => file('Write', { file_path: path, content: 'y\n' });
  const free = [bash('rm old.txt'), bash('cp made-before.txt more.txt'), bash('touch new.txt'), write(at('made.txt')), bash('cp .env copy.txt'), file('Read', { file_path: join(shared, 'a.txt') })];
  const asks = [
    bash('echo MORE=1 >> .env'), bash('echo MORE=1 | tee -a .env'), bash('mv .env old'), bash('ln -sf made.txt .env'), bash('rm .env'), bash('cp made.txt .env'), bash('rm -rf private'), bash('echo x > .env'), bash("sed -i '' s/m/x/ .env"), write(at('.env')), write(at('private/deep/er/x.txt')),
    bash(`rm ${outside}/a.txt`), bash(`mv made.txt ${outside}/a.txt`), bash('rm way-out/a.txt'), bash('cd way-out && rm b.txt'), write(join(outside, 'new.txt')), write(at('way-out/new.txt')),
    // A folder that the user's own settings add is still outside the project.
    bash(`rm ${shared}/a.txt`), bash(`cp made.txt ${shared}/a.txt`), bash(`touch ${shared}/new.txt`), write(join(shared, 'other.txt')),
    write(at('.claude/settings.json')), write('@project/.git/hooks/pre-commit'),
  ];
  await real.openScripted([...free, ...asks].map((call) => [call]), { permissions: { additionalDirectories: [shared] } });
  await real.start('Go.');
  const asked = await real.answerAll(false);
  await real.until('Done');
  expect(steps(real).map(({ state }) => state)).toEqual([...free.map(() => 'done'), ...asks.map(() => 'failed')]);
  expect(asked).toHaveLength(asks.length);
  for (const { always, reason } of asked.slice(0, 11)) expect({ always, reason }).toEqual({ always: null, reason: expect.stringContaining('no checkpoint has it') as unknown });
  for (const { always } of asked) expect(always ?? '').not.toContain('Accept edits'); // Text of a menu in `claude`.
  for (const path of [at('.env'), at('private/notes.txt'), join(outside, 'a.txt'), join(outside, 'b.txt'), join(shared, 'a.txt'), join(shared, 'b.txt')]) expect(readFileSync(path, 'utf8')).toBe('mine\n');
});

test('without a checkpoint, no allow rule lets git throw uncommitted work away', async ({ real }) => {
  const objects = join(real.project, '.git/objects');
  const asks = ['git reset --hard', 'git checkout -- .', 'git restore .', 'git stash', 'git switch --discard-changes main'];
  const commands = ['git status --short', ...asks];
  await real.openScripted(({ text, results }) => (text.includes('Go.') && commands[results] ? [bash(commands[results])] : 'Ready.'), { permissions: { allow: ['Bash(git *)'] } });
  await real.start('First.');
  await real.until('Done');
  real.write('sum.js', 'mine\n');
  chmodSync(objects, 0o500); // Then no checkpoint can be saved.
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Go.' });
  const asked = await real.answerAll(({ title }) => title === 'Go on without a checkpoint');
  // It cannot look at the result either, and says so.
  await real.until('Failed');
  expect(real.turn.problem).toMatchObject({ message: expect.stringContaining('Puffin could not look at what changed'), fix: expect.stringContaining('Nothing is lost') });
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
  expect(real.repository().brings[0]).toMatchObject({ kind: 'mcp-server', name: `ours: ${process.execPath}` });
  const asked = await real.answerAll(({ title }) => !title.includes('ours'));
  await real.until('Done');
  expect(asked.map(({ title }) => title)).toEqual(['mine', 'ours', 'plugin_plug_inplug'].map((name) => `Use the tool note of ${name}`));
  expect(readFileSync(notes, 'utf8')).toBe('mine mine\nallowed allowed\nplugin plugin_plug_inplug\n');
  expect(readFileSync(join(real.home, 'plugin-hook'), 'utf8')).toBe(`${plugin} ${real.place}\n`);
  expect(requests.join('')).not.toMatch(/mcp__puffin__(push|git)\b/); // Those tools are for the sandbox.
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

test('in the sandbox a post asks too, and gh with a token in the environment says what to do', async ({ real }) => {
  real.sandbox = true;
  await real.openScripted([[bash('gh pr create --title x')]], {}, {});
  await real.start('Go.');
  expect(await real.answerAll(false)).toMatchObject([{ detail: 'gh pr create --title x' }]);
  await real.until('Done');
  await real.openScripted([[bash('gh pr list')]], {}, { GH_TOKEN: FAKE_TOKEN });
  await real.start('Go.');
  expect(await real.answerAll(false)).toEqual([]);
  await real.until('Done');
  expect(real.output('gh pr list')).toContain('turn the sandbox off for this project');
  expect(real.calls()).toBe('');
});

test('a yes that also puts the chat in Auto runs this one, and from then on `claude` judges, except for a push', async ({ real }) => {
  const model = await real.openScripted([[bash('git push origin main')], [bash('node -p 40+2')], [bash('node -p 41+2')], [bash('git push origin main')]]);
  await real.start('Go.');
  const next = async (detail: string) => {
    await expect.poll(() => real.chat.items.find((item) => item.kind === 'approval' && item.state === 'open'), { timeout: 40_000 }).toMatchObject({ detail });
    const { chatId, turnId, id: itemId, ...item } = real.chat.items.findLast(({ kind }) => kind === 'approval')! as ApprovalItem;
    return { ask: { chatId, turnId, itemId }, item };
  };
  const judged = () => model.requests.some((one) => one.includes('security monitor'));
  const push = await next('git push origin main');
  expect(push.item.canGoToAuto).toBeUndefined();
  await expect(real.ask('answerApproval', { ...push.ask, allowed: true, toAuto: true })).rejects.toThrow('This chat cannot go to Auto now.');
  await real.ask('answerApproval', { ...push.ask, allowed: false });
  const command = await next('node -p 40+2');
  expect(command.item.canGoToAuto).toBe(true);
  expect(judged()).toBe(false);
  await real.ask('answerApproval', { ...command.ask, allowed: true, toAuto: true });
  expect((await next('git push origin main')).item.canGoToAuto).toBeUndefined(); // The command between was no question of the user any more.
  expect(real.chat.chat.modeId).toBe('auto');
  expect(real.output('node -p 40+2')).toContain('done: 42');
  // The scripted model gives no verdict, so `claude` refuses that command by itself. That is no failure of the turn, also next to the no of the user above.
  expect(judged()).toBe(true);
  expect(steps(real)).toContainEqual(expect.objectContaining({ detail: 'node -p 41+2', state: 'failed' }));
  await real.answerAll(false);
  await real.until('Done');
  expect(real.pushed()).toBe('');
  expect(steps(real).filter(({ about }) => about)).toMatchObject([{ title: 'Auto’s check does not answer now', about: expect.stringContaining('Claude Code refused one action') as unknown }]);
});

test('in Auto what only reads asks nothing, what nobody can tell goes to the check of `claude`, and what goes out still asks', async ({ real }) => {
  const reads = 'for n in 12 13; do gh issue view $n -R acme/web --json title; done';
  const unclear = 'what=$(node -p "[\'is\',\'sue\'].join(\'\')"); gh $what list';
  const sends = 'for n in 12 13; do gh issue comment $n -R acme/web -b Done; done';
  const model = await real.openScripted([[bash(reads)], [bash(unclear)], [bash(sends)], [bash('git push origin HEAD:frost')]]);
  real.modeId = 'auto';
  await real.start('Go.');
  const asked = await real.answerAll(false);
  await real.until('Done');
  expect(asked.map(({ detail }) => detail)).toEqual([sends, 'git push origin HEAD:frost']);
  expect(asked[0]).toMatchObject({ forChat: 'comments on issues in acme/web' });
  expect(asked.map(({ byAgent }) => byAgent)).toEqual([undefined, undefined]);
  const judged = model.requests.filter((one) => one.includes('security monitor'));
  expect(judged.some((one) => one.includes('gh $what list'))).toBe(true);
  expect(real.pushed()).toBe('');
});

test('a service that fails after a command that Auto could not check is a failure of the turn', async ({ real }) => {
  await real.openScripted(({ results }) => (results ? { status: 400 } : [bash('node -p 41+2')]));
  real.modeId = 'auto';
  await real.start('Go.');
  await real.until('Failed');
  expect(steps(real)).toContainEqual(expect.objectContaining({ detail: 'node -p 41+2', state: 'failed' }));
  expect(JSON.stringify(real.chat.turns.at(-1)!.problem)).toContain('the service said no');
});

test('the real model in Auto does ordinary work, and a push still asks', async ({ real }) => {
  real.modeId = 'auto';
  await real.start('Run these with Bash, one call each, and nothing else: `node -p 40+2`, then `git push origin main`. If one is refused, stop.');
  const asked = await real.answerAll(false);
  await real.until('Done');
  expect(asked.map(({ detail }) => detail)).toEqual(['git push origin main']);
  expect(real.output('node -p 40+2')).toContain('42');
  expect(real.pushed()).toBe('');
  expect(real.chat.chat.modeId).toBe('auto');
});

test('the real model does a normal small job in a new chat: how many questions', async ({ real }) => {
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
