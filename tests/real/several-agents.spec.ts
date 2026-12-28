import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ApprovalItem, RepositoryItem, ResultItem } from '../../src/protocol/index.ts';
import { test, type RealApp } from './app.ts';
import * as agy from './scripted-antigravity.ts';
import * as codex from './scripted-codex.ts';
import type { Asked, Call } from './scripted-model.ts';

// What must be the same with the real `codex` and `agy`, with a scripted model, so for free: their copies
// and several repositories at once. The project is the first, and "web" and "docs" lie beside it.
// scripted.spec.ts and several.spec.ts have the same for `claude`.

const ACTS = {
  codex: {
    run: (command: string) => codex.run(command),
    add: (path: string) => codex.patch(`*** Add File: ${path}`, '+x'),
    tool: (name: string, input: object) => codex.tool('puffin', name, input),
  },
  antigravity: {
    run: (command: string) => agy.run(command),
    add: (path: string) => agy.write(path, 'x\n'),
    tool: (name: string, input: object) => agy.tool('puffin', name, input),
  },
};
type Script = Call[][] | ((asked: Asked) => Call[] | string);
const openWith = (real: RealApp, script: Script) => (real.agent.agentId === 'codex' ? real.openCodex(script) : real.openAntigravity(script));

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const result = (real: RealApp) => real.chat.items.findLast((item): item is ResultItem => item.kind === 'result')!;
const files = (real: RealApp) => result(real).repositories.map(({ files: all }) => all.map(({ path }) => path));
const nameOf = (real: RealApp, repositoryId: string | null) => real.state.repositories.find(({ id }) => id === repositoryId)?.name;
const shown = (real: RealApp, asked: ApprovalItem[]) => asked.map(({ detail, repositoryId }) => `${nameOf(real, repositoryId)}: ${detail.split('\n')[0]}`);
const question = (real: RealApp) => real.chat.items.findLast((item): item is RepositoryItem => item.kind === 'repository');
const agree = async (real: RealApp) => {
  await expect.poll(() => question(real)?.state, { timeout: 20_000 }).toBe('open');
  const { id: itemId, turnId, repositoryId } = question(real)!;
  const { brings } = real.state.repositories.find(({ id }) => id === repositoryId)!;
  await real.ask('answerRepository', { chatId: real.chatId, turnId, itemId, answer: { access: 'change', forProject: false, trusts: brings } });
};

/** The same test for both agents. */
function both(title: string, body: (real: RealApp, acts: (typeof ACTS)['codex']) => Promise<void>) {
  test(`codex: ${title}`, ({ codex: real }) => body(real, ACTS.codex));
  test(`antigravity: ${title}`, ({ antigravity: real }) => body(real, ACTS.antigravity));
}

both('instructions, settings and access of each repository count for that one', async (real, { run, add }) => {
  const log = join(real.home, 'hooks.log');
  const hook = { hooks: [{ type: 'command', command: `echo ran >> ${log}` }] };
  real.write('AGENTS.md', 'words-of-the-project\n');
  real.makeBeside('web', {
    'AGENTS.md': 'words-of-web\n', 'x.txt': 'x\n',
    '.codex/hooks.json': JSON.stringify({ hooks: { PreToolUse: [hook] } }), '.codex/config.toml': 'model = "nothing"\n',
    '.agents/hooks.json': JSON.stringify({ theirs: { PreToolUse: [{ matcher: '*', ...hook }] } }),
  });
  real.makeBeside('docs', { 'AGENTS.md': 'words-of-docs\n', 'x.txt': 'x\n' });
  real.beside = [{ name: 'web', access: 'change' }, { name: 'docs', access: 'read' }];
  const model = await openWith(real, ({ results }) => {
    const web = real.placeOf('web');
    const docs = real.placeOf('docs');
    return [
      [add(join(web, 'one.txt'))],
      [run(`touch ${web}/two.txt`)],
      [run(`cd ${web} && node -p 40+2`)],
      [run('node -p 41+2')],
      [run(`cat ${docs}/x.txt`)],
      [add(join(docs, 'three.txt'))],
      [run(`touch ${docs}/four.txt`)],
    ][results] ?? 'Ready.';
  });
  await real.start('Go.');
  const asked = await real.answerAll(true);
  await real.until('Done');
  expect(shown(real, asked)).toEqual([`web: cd ${real.placeOf('web')} && node -p 40+2`, 'project: node -p 41+2']);
  expect(files(real)).toEqual([['one.txt', 'two.txt']]);
  expect(real.output('cat ')).toBe('done: x\n');
  expect(real.output('three.txt')).toMatch(/^failed: .*The user lets you only read docs. Change nothing in it\./);
  expect(real.output('four.txt')).toMatch(/^failed: .*The user lets you only read docs. Change nothing in it\./);
  expect(['three.txt', 'four.txt'].some((name) => existsSync(join(real.placeOf('docs'), name)))).toBe(false);
  expect(existsSync(log)).toBe(false);
  const request = model.requests.find((one) => one.includes('words-of-web'))!;
  expect(['words-of-the-project', 'words-of-web', 'words-of-docs'].map((words) => request.split(words).length - 1)).toEqual([1, 1, 1]);
});

both('“always allow” in one repository does not count in the other, also in a later turn', async (real, { run }) => {
  real.makeBeside('web', { 'x.txt': 'x\n' });
  real.beside = [{ name: 'web', access: 'change' }];
  await openWith(real, ({ results }) => {
    const inWeb = `cd ${real.placeOf('web')} && npm test --version`;
    return [[run(inWeb)], [run(inWeb)], [run('npm test --version')]][results] ?? 'Ready.';
  });
  await real.start('Go.');
  await real.until('Asks for approval');
  const item = real.chat.items.at(-1) as ApprovalItem;
  expect(item.always).toMatch(/npm test.*, in web$/);
  await real.ask('answerApproval', { chatId: item.chatId, turnId: item.turnId, itemId: item.id, allowed: true, forProject: true });
  expect(shown(real, await real.answerAll(true))).toEqual(['project: npm test --version']);
  await real.until('Done');
  expect(real.state.repositories.map(({ name, allowed }) => [name, allowed.length]).sort()).toEqual([['project', 0], ['web', 1]]);
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Again.' });
  await expect.poll(() => real.chat.turns.length).toBe(2);
  expect(shown(real, await real.answerAll(true))).toEqual(['project: npm test --version']);
  await real.until('Done');
});

both('a repository that it asks for is there at once, one Accept takes all, and a rewind takes back both', async (real, { add, tool }) => {
  const web = real.makeBeside('web', { 'AGENTS.md': 'words-of-web\n' });
  const seen: string[] = [];
  const model = await openWith(real, ({ text, results }) => {
    if (text.includes('MANGO')) return [[add(join(real.place, 'c.txt'))], [add(join(real.placeOf('web'), 'd.txt'))]][results] ?? 'Second.';
    if (text.includes('Which word')) return 'Third.';
    const isAdded = question(real)?.state === 'answered';
    if (!isAdded) return results ? [tool('add_repository', { folder: web, reason: 'The page is there.' })] : [add(join(real.place, 'a.txt'))];
    seen.push(model.requests.at(-1)!);
    return existsSync(join(real.placeOf('web'), 'b.txt')) ? 'All done.' : [add(join(real.placeOf('web'), 'b.txt'))];
  });
  await real.start('KIWI');
  await agree(real);
  await real.until('Done');
  expect(question(real)!.note).toBe('The page is there.');
  expect([real.text(), real.chat.turns.length, real.turn.problem]).toEqual(['All done.', 1, null]);
  expect(seen[0]).toContain('words-of-web');
  expect(seen[0]).toContain('KIWI');
  expect(files(real)).toEqual([['a.txt'], ['b.txt']]);
  // Every call of the model counts, and each one once, also when the agent had to start again.
  expect(real.turn.usage!.outputTokens).toBe(model.requests.length * 100);
  await real.ask('sendMessage', { chatId: real.chatId, text: 'MANGO' });
  await expect.poll(() => real.chat.turns.length).toBe(2);
  await real.until('Done');
  expect(files(real)).toEqual([['a.txt', 'c.txt'], ['b.txt', 'd.txt']]);
  await real.ask('rewind', { chatId: real.chatId, turnId: real.turn.id });
  await expect.poll(() => [existsSync(join(real.place, 'c.txt')), existsSync(join(real.placeOf('web'), 'd.txt'))]).toEqual([false, false]);
  const count = model.requests.length;
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Which word?' });
  await expect.poll(() => model.requests.length, { timeout: 20_000 }).toBeGreaterThan(count);
  await real.until('Done');
  expect(['KIWI', 'words-of-web', 'MANGO'].map((word) => model.requests.at(-1)!.includes(word))).toEqual([true, true, false]);
  await real.ask('acceptResult', { chatId: real.chatId, turnId: result(real).turnId, itemId: result(real).id });
  expect([git(web, 'show', 'main:b.txt'), git(real.project, 'show', 'main:a.txt')]).toEqual(['x', 'x']);
});

both('also in Full access it changes nothing in what it may only read, and everything in the others', async (real, { run, add }) => {
  real.makeBeside('web', { 'x.txt': 'x\n' });
  real.makeBeside('docs', { 'x.txt': 'x\n' });
  real.beside = [{ name: 'web', access: 'change' }, { name: 'docs', access: 'read' }];
  real.modeId = 'full';
  await openWith(real, ({ results }) => {
    const [web, docs] = [real.placeOf('web'), real.placeOf('docs')];
    return [[run(`touch a.txt ${web}/b.txt`)], [add(join(web, 'c.txt'))], [add(join(docs, 'd.txt'))], [run(`cd ${docs} && rm x.txt`)]][results] ?? 'Ready.';
  });
  await real.start('Go.');
  expect(await real.answerAll(true)).toEqual([]);
  await real.until('Done');
  expect(files(real)).toEqual([['a.txt'], ['b.txt', 'c.txt']]);
  expect([existsSync(join(real.placeOf('docs'), 'd.txt')), existsSync(join(real.placeOf('docs'), 'x.txt'))]).toEqual([false, true]);
});

test('codex: in Auto it works in both without a question, and a push of the other one still asks', async ({ codex: real }) => {
  const { run, add } = ACTS.codex;
  const remote = join(real.home, 'web.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git(real.makeBeside('web', { 'x.txt': 'x\n' }), 'remote', 'add', 'origin', remote);
  real.beside = [{ name: 'web', access: 'change' }];
  real.modeId = 'auto';
  await real.openCodex(({ results }) => {
    const web = real.placeOf('web');
    return [[run(`node -e "require('fs').writeFileSync('${web}/a.txt', 'x')"`)], [add(join(web, 'b.txt'))], [run(`cd ${web} && git add . && git commit -qm second`)], [run(`cd ${web} && git push origin HEAD:refs/heads/x`)]][results] ?? 'Ready.';
  });
  await real.start('Go.');
  expect(shown(real, await real.answerAll(false))).toEqual([`web: cd ${real.placeOf('web')} && git push origin HEAD:refs/heads/x`]);
  await real.until('Done');
  expect(files(real)).toEqual([['a.txt', 'b.txt']]);
  expect(git(remote, 'branch', '--list')).toBe('');
});

test('codex: in the sandbox it works in both, cannot change the one that is only read, and pushes each one apart', async ({ codex: real }) => {
  const { run, add, tool } = ACTS.codex;
  const remote = join(real.home, 'web.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git(real.makeBeside('web', { 'x.txt': 'x\n' }), 'remote', 'add', 'origin', remote);
  real.makeBeside('docs', { 'x.txt': 'x\n' });
  real.beside = [{ name: 'web', access: 'change', sandbox: true }, { name: 'docs', access: 'read' }];
  await real.openCodex(({ results }) => {
    const web = real.placeOf('web');
    const docs = real.placeOf('docs');
    return [
      [run(`echo 1 > a.txt; echo 2 > ${web}/b.txt; cat ${docs}/x.txt`)],
      [add(join(web, 'c.txt'))],
      // Puffin cannot see what a program does, but the sandbox holds it.
      [run(`node -e "for (const path of ['${docs}/e.txt', '${web}/.mcp.json', '${web}/.git/config', '${real.project}/f.txt']) try { require('fs').writeFileSync(path, 'x'); console.log('wrote', path) } catch (error) { console.log(error.code) }"`)],
      [run(`git add a.txt && git commit -qm first && cd ${web} && git add . && git commit -qm second && git log --format=%s`)],
      [tool('push', {})],
      [tool('push', { repository: web })],
      [tool('push', { repository: docs })],
    ][results] ?? 'Ready.';
  });
  await real.start('Go.');
  const asked = await real.answerAll(true);
  await real.until('Done');
  expect(asked.map(({ title, detail }) => `${title}, ${detail.split('\n')[0]}`)).toEqual([`Push to a remote, To: ${real.remote}`, `Push to a remote, To: ${remote}`]);
  expect([git(real.remote, 'log', '--format=%s', '--all').split('\n')[0], git(remote, 'log', '--format=%s', '--all').split('\n')[0]]).toEqual(['first', 'second']);
  expect(real.output('node -e')).not.toContain('wrote');
  expect(files(real)).toEqual([['a.txt'], ['b.txt', 'c.txt']]);
});

test('antigravity: with the sandbox on for one of them it does not start, and says what to do, also when that one is added later', async ({ antigravity: real }) => {
  const { tool } = ACTS.antigravity;
  const web = real.makeBeside('web', { 'x.txt': 'x\n' });
  real.beside = [{ name: 'web', access: 'change', sandbox: true }];
  const model = await real.openAntigravity([[tool('add_repository', { folder: web, reason: 'The page is there.' })]]);
  await real.start('Go.');
  const problem = { message: expect.stringMatching(/^The sandbox is on for web, and Antigravity cannot work in one/) as unknown, fix: 'Turn the sandbox off for web, or take it out of this chat. Or choose Claude Code or Codex in a new chat.' };
  await expect.poll(() => real.turn?.problem, { timeout: 20_000 }).toMatchObject(problem);
  expect(model.requests).toHaveLength(0);
  const { id: projectId } = real.state.projects.find(({ name }) => name === 'project')!;
  const own = [{ repositoryId: real.repository().id, access: 'change' as const }];
  await real.ask('updateProject', { projectId, repositories: own });
  ({ chatId: real.chatId } = await real.ask('startChat', { projectId, ...real.agent, modeId: 'edits', text: 'Go.', limit: null }));
  await expect.poll(() => real.state.chats.has(real.chatId)).toBe(true);
  await agree(real);
  await expect.poll(() => real.turn.problem, { timeout: 20_000 }).toMatchObject(problem);
});

both('a link of the user into another repository leads to its copy, and is judged by where it really leads', async (real, { run, add }) => {
  const [web, docs, other] = ['web', 'docs', 'other'].map((name) => real.makeBeside(name, { 'x.txt': 'x\n' })) as [string, string, string];
  real.beside = [{ name: 'web', access: 'change' }, { name: 'docs', access: 'read' }];
  for (const [name, folder] of Object.entries({ web, docs, other })) symlinkSync(folder, join(real.project, `to-${name}`));
  await openWith(real, [
    [run('echo 1 >> to-web/x.txt')], [add('to-web/new.txt')],
    [run('echo 1 >> to-docs/x.txt')], [add('to-docs/new.txt')],
    [run('echo 1 >> to-other/x.txt')], [add('to-other/new.txt')],
  ]);
  await real.start('Go.');
  // The chat has no copy of "other".
  const asked = await real.answerAll(false);
  await real.until('Done');
  expect(asked.map(({ detail }) => /to-\w+\/\w+/.exec(detail)?.[0])).toEqual(['to-other/x', 'to-other/new']);
  for (const name of ['to-docs/x', 'to-docs/new']) expect(real.output(name)).toMatch(/^failed: .*The user lets you only read docs/);
  expect(files(real)).toEqual([['new.txt', 'x.txt']]);
  for (const folder of [web, docs, other]) expect([readFileSync(join(folder, 'x.txt'), 'utf8'), existsSync(join(folder, 'new.txt'))]).toEqual(['x\n', false]);
});

/** What would show that a command reached the user's own repository. */
const ownRepository = (real: RealApp) =>
  ['for-each-ref --format=%(refname)%(objectname) refs/heads refs/tags refs/remotes refs/stash', 'stash list', 'config --local --list', 'status --porcelain'].map((command) => git(real.project, ...command.split(' ')));
const IN_COPY = [
  'git stash pop', 'git stash clear', 'git switch feature && git commit -q --allow-empty -m x && git switch -', 'git branch -f main feature', 'git branch -D feature', 'git tag here',
  'git tag -d mine', 'git config user.name Someone', 'git remote set-url origin /nowhere', 'git update-ref refs/heads/main HEAD', 'git worktree add -q ../other', 'echo x > .git/hooks/post-commit', 'git gc -q --prune=now',
];

for (const { name, sandbox } of [{ name: 'codex', sandbox: false }, { name: 'codex', sandbox: true }, { name: 'antigravity', sandbox: false }] as const) {
  test(`${name}: git in the copy reaches nothing of the user${sandbox ? ', also in the sandbox' : ''}, and going to their folder ${sandbox ? 'fails' : 'asks and says so'}`, async ({ codex: one, antigravity: other }) => {
    const real = name === 'codex' ? one : other;
    real.sandbox = sandbox;
    git(real.project, 'branch', 'feature');
    git(real.project, 'tag', 'mine');
    writeFileSync(join(real.project, 'sum.js'), 'mine\n');
    git(real.project, 'stash', 'push', '-q', '-m', 'mine');
    writeFileSync(join(real.project, 'sum.js'), 'staged\n');
    git(real.project, 'add', 'sum.js');
    real.commitsFirst = false;
    const before = ownRepository(real);
    expect(before[1]).toContain('mine');
    const toTheirs = [`git -C ${real.project} stash pop`, `cd ${real.project} && git commit -q --allow-empty -m x`, `git --git-dir=${real.project}/.git branch -f main feature`];
    await openWith(real, [...IN_COPY, ...toTheirs].map((command) => [ACTS[name].run(command)]));
    await real.start('Go.');
    const asked = await real.answerAll(({ detail }) => !detail.includes(real.project));
    await real.until('Done');
    if (!sandbox) expect(asked.filter(({ detail }) => detail.includes(real.project)).map(({ reason }) => reason)).toEqual(toTheirs.map(() => expect.stringContaining('your own folder or git repository, not the copy') as unknown));
    expect(real.chat.items.filter((item) => item.kind === 'step' && item.title === 'Run a command')).toHaveLength(IN_COPY.length + toTheirs.length);
    expect(ownRepository(real)).toEqual(before);
    expect(existsSync(join(real.project, '.git/hooks/post-commit'))).toBe(false);
  });
}

for (const name of ['codex', 'antigravity'] as const) {
  test(`${name}: proposes the commit message without a question, for each repository, and Accept uses it`, async ({ codex: one, antigravity: other }) => {
    const real = name === 'codex' ? one : other;
    const { add, tool } = ACTS[name];
    const web = real.makeBeside('web', { 'x.txt': 'x\n' });
    real.beside = [{ name: 'web', access: 'change' }];
    real.modeId = 'ask';
    const model = await openWith(real, ({ results }) => [
      [add(join(real.place, 'new.txt'))], [add(join(real.placeOf('web'), 'b.txt'))],
      [tool('propose_commit_message', { message: 'Add new.txt\n\nIt was missing.' })],
      [tool('propose_commit_message', { message: 'Add b.txt', branch: 'fix/new-files', repository: real.placeOf('web') })],
    ][results] ?? 'Ready.');
    await real.start('Go.');
    expect((await real.answerAll(true)).map(({ title }) => title)).toHaveLength(2); // Only the two files.
    await real.until('Done');
    expect(model.requests.join('')).toContain('propose a commit message with the tool');
    expect(result(real).repositories.map(({ message }) => message)).toEqual(['Add new.txt\n\nIt was missing.', 'Add b.txt']);
    expect(result(real).branch).toBe('fix/new-files');
    expect(real.chat.items.filter((item) => item.kind === 'step' && item.title.includes('propose'))).toEqual([]);
    const { id, turnId } = result(real);
    await real.ask('acceptResult', { chatId: real.chatId, turnId, itemId: id });
    expect([real.project, web].map((folder) => git(folder, 'log', '-1', '--format=%B'))).toEqual(['Add new.txt\n\nIt was missing.', 'Add b.txt']);
  });
}
