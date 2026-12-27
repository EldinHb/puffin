import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { Store } from '../src/engine/store.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import { eventually, folder, naming, online, openTrusted, stop } from './engine-client.ts';
import { accept, begin, copiesRoot, copy, filesIn, git, gitIn, inputs, keptHome, problemOf, project, read, restart, result, setCopies, settled, startReal, write } from './worktree-client.ts';

// A job in its own copy: from message to Accept, thrown away, rewound, and after a crash.

test('a job goes from message to Accept, and the user’s own work stays the same', async () => {
  write('b.txt', 'mine\n');
  write('staged.txt', 'mine\n');
  git('add', 'staged.txt');
  write('notes.txt', 'mine\n');
  write('.env', 'KEY=1\n');
  const mine = git('status', '--porcelain=v2', '--ignored');
  const begun = await begin('echo six >> a.txt; mkdir new; echo new > new/file.txt; pwd');
  // Nothing in the user's folder yet.
  expect([git('status', '--porcelain=v2', '--ignored'), git('log', '--oneline').split('\n').length]).toEqual([mine, 1]);
  const { top, branch, target, uncommitted, missing } = copy(begun);
  expect(top.startsWith(copiesRoot)).toBe(true);
  expect({ branch, target, uncommitted, missing }).toEqual({ branch: expect.stringMatching(/^puffin\/[0-9a-f]{10}$/) as unknown, target: 'main', uncommitted: 3, missing: ['.env'] });
  expect(inputs[0]!.about).toMatch(/3 files there with changes that are not committed/);
  expect(filesIn(begun)).toEqual(['changed a.txt', 'added new/file.txt']);
  const { repositoryId } = result(begun).repositories[0]!;
  expect(await begun.client.ask('loadDiff', { ...naming(result(begun)), repositoryId, path: 'a.txt' })).toEqual({ before: 'one\ntwo\nthree\nfour\nfive\n', after: 'one\ntwo\nthree\nfour\nfive\nsix\n', omitted: null });

  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(result(begun)).toMatchObject({ state: 'accepted', repositories: [{ accepted: { branch: 'main', commit: git('rev-parse', 'main'), newer: 0 } }] });
  expect(git('log', '-1', '--format=%an <%ae>|%cn|%P')).toBe(`Ada <ada@example.com>|Ada|${git('rev-parse', 'main~1')}`);
  expect(git('show', '--name-only', '--format=', 'main').split('\n')).toEqual(['a.txt', 'new/file.txt']);
  expect([read('a.txt').endsWith('six\n'), read('new/file.txt'), read('b.txt'), read('staged.txt'), read('notes.txt'), read('.env')]).toEqual([true, 'new\n', 'mine\n', 'mine\n', 'mine\n', 'KEY=1\n']);
  expect(git('status', '--porcelain=v2', '--ignored')).toBe(mine);

  // The chat goes on from there, and its next result holds only what is new.
  await begun.say('echo again > again.txt');
  expect(filesIn(begun)).toEqual(['added again.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(git('log', '--oneline').split('\n')).toHaveLength(3);
});

test('what the agent committed itself is part of the result, and one commit for all of it gives the message', async () => {
  const one = await begin('echo x > x.txt; git add .; git commit -qm "Add x\n\nBecause it was missing."');
  expect(filesIn(one)).toEqual(['added x.txt']);
  await accept(one);
  expect(git('log', '-1', '--format=%B')).toBe('Add x\n\nBecause it was missing.');
  await one.say('echo y > y.txt; git add .; git commit -qm "Add y"; echo z > z.txt');
  expect(filesIn(one)).toEqual(['added y.txt', 'added z.txt']);
  await accept(one);
  expect(git('log', '-1', '--format=%an %s')).toMatch(/^Ada echo y > y\.txt/); // What the user asked.
  expect(git('log', '--oneline').split('\n')).toHaveLength(3);
});

test('a file that the user is changing too is refused with its name, and nothing changes', async () => {
  const begun = await begin('echo theirs > b.txt; echo six >> a.txt');
  write('b.txt', 'mine\n');
  const before = [git('status', '--porcelain=v2'), git('for-each-ref', 'refs/heads')];
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'cannot-accept', message: 'You are changing b.txt yourself. Nothing was changed.' } });
  expect([git('status', '--porcelain=v2'), git('for-each-ref', 'refs/heads'), read('b.txt')]).toEqual([...before, 'mine\n']);
  expect(result(begun).state).toBe('open');
  git('checkout', '-q', 'b.txt');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(read('b.txt')).toBe('theirs\n');
});

test('a repository that is away is told with the result, until Accept works', async () => {
  const begun = await begin('echo six >> a.txt');
  renameSync(project, `${project}-away`);
  const isRefused = async () => {
    expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'folder-missing', message: `The repository is not at ${project} now, or another one is there. Nothing was changed.` } });
    expect(result(begun)).toMatchObject({ state: 'open', problem: { code: 'folder-missing' } });
  };
  await isRefused();
  mkdirSync(project); // Such as where a disk was.
  await isRefused();
  git('init', '-q');
  git('commit', '-qm', 'another one', '--allow-empty');
  await isRefused();
  rmSync(project, { recursive: true });
  renameSync(`${project}-away`, project);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(result(begun)).toMatchObject({ state: 'accepted', problem: null });
});

test('newer commits on the branch are taken along, or solved by the agent when they clash', async () => {
  const begun = await begin('sed -i "" s/five/FIVE/ a.txt');
  write('a.txt', read('a.txt').replace('one', 'ONE'));
  git('commit', '-qam', 'mine');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(read('a.txt')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n');
  expect(result(begun).repositories[0]!.accepted!.newer).toBe(1);

  await begun.say('sed -i "" s/three/THREE/ a.txt');
  write('a.txt', read('a.txt').replace('three', '3'));
  git('commit', '-qam', 'mine too');
  const before = git('rev-parse', 'main');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'conflict', message: expect.stringContaining('a.txt') as unknown } });
  expect([git('rev-parse', 'main'), git('status', '--porcelain')]).toEqual([before, '']);
  await begun.client.ask('solveConflict', naming(result(begun)));
  await settled(begun.client, begun.chatId, 3);
  expect(inputs.at(-1)!.prompt).toMatch(/in a\.txt\. They are in your copy now, with conflict markers/);
  expect(read('a.txt', copy(begun).folder)).toMatch(/<<<<<<<[^]*\n3\n=======\nTHREE\n>>>>>>>/);
  await begun.say('printf "ONE\\ntwo\\n3 THREE\\nfour\\nFIVE\\n" > a.txt');
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(read('a.txt')).toBe('ONE\ntwo\n3 THREE\nfour\nFIVE\n');
  expect(git('log', '--oneline').split('\n')).toHaveLength(5);
});

test('what is thrown away leaves a clean copy, and comes back', async () => {
  const begun = await begin('echo six >> a.txt; rm b.txt; echo new > new.txt; echo kept > .env');
  await begun.client.ask('throwAwayResult', naming(result(begun)));
  const { folder: place } = copy(begun);
  expect([gitIn(place, 'status', '--porcelain'), readdirSync(place).sort()]).toEqual(['', ['.env', '.git', '.gitignore', 'a.txt', 'b.txt']]);
  expect(begun.client.status(begun.chatId)).toBe('Thrown away');
  await begun.client.ask('bringBackResult', naming(result(begun)));
  expect(gitIn(place, 'status', '--porcelain').split('\n')).toEqual([' M a.txt', ' D b.txt', '?? new.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([existsSync(join(project, 'b.txt')), read('new.txt'), existsSync(join(project, '.env'))]).toEqual([false, 'new\n', false]);
});

test('rewind puts the copy back to before a message, with the agent’s commits, and can be undone', async () => {
  const begun = await begin('echo 1 > n.txt');
  await begun.say('echo 2 > n.txt; git add .; git commit -qm two; echo x > extra.txt');
  await begun.say('echo 3 > n.txt; rm a.txt');
  const { folder: place, branch } = copy(begun);
  const look = () => [gitIn(place, 'status', '--porcelain'), gitIn(place, 'log', '--format=%s', branch), gitIn(place, 'symbolic-ref', '--short', 'HEAD'), read('n.txt', place)];
  const last = look();
  const second = begun.client.chat(begun.chatId).turns[1]!;
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: second.id });
  expect(look()).toEqual(['?? n.txt', 'start', branch, '1\n']);
  expect(filesIn(begun)).toEqual(['added n.txt']);
  await begun.client.ask('undoRewind', { chatId: begun.chatId });
  expect(look()).toEqual(last);
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: second.id });
  await begun.say('echo 4 >> n.txt');
  expect(inputs.at(-1)).toMatchObject({ isRewound: true, session: 'talk' });
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('n.txt'), git('log', '--oneline').split('\n').length]).toEqual(['1\n4\n', 2]);
});

test('a copy that is gone is made again with the work in it, after its setup', async () => {
  const begun = await begin('echo 1 > n.txt; git add .; git commit -qm one; echo 2 > m.txt', { setup: 'ls > .env' });
  const { top } = copy(begun);
  rmSync(top, { recursive: true });
  await begun.say('echo 3 > o.txt; cat .env');
  expect(filesIn(begun)).toEqual(['added m.txt', 'added n.txt', 'added o.txt']);
  expect(gitIn(top, 'log', '-1', '--format=%s')).toBe('one');
  expect(begun.client.texts(begun.chatId).at(-1)).toBe('a.txt\nb.txt\n'); // What the setup saw: only what was committed.
  rmSync(top, { recursive: true });
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([read('n.txt'), read('m.txt'), read('o.txt')]).toEqual(['1\n', '2\n', '3\n']);
  await begun.say('echo 4 > p.txt');
  expect(filesIn(begun)).toEqual(['added p.txt']);
});

test('without its copy a chat can still be rewound, and its work thrown away and brought back', async () => {
  const begun = await begin('echo 1 > n.txt');
  await begun.say('echo 2 > n.txt; echo 2 > m.txt');
  const { top } = copy(begun);
  const without = async (method: 'throwAwayResult' | 'bringBackResult') => {
    rmSync(top, { recursive: true, force: true });
    await begun.client.ask(method, naming(result(begun)));
  };
  await without('throwAwayResult');
  await without('bringBackResult');
  rmSync(top, { recursive: true, force: true });
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: begun.client.chat(begun.chatId).turns[1]!.id });
  await begun.client.ask('undoRewind', { chatId: begun.chatId });
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: begun.client.chat(begun.chatId).turns[1]!.id });
  await begun.say('cat n.txt; ls');
  expect(begun.client.texts(begun.chatId).at(-1)).toBe('1\na.txt\nb.txt\nn.txt\n');
  await without('throwAwayResult');
  await begun.say('ls');
  expect(begun.client.texts(begun.chatId).at(-1)).toBe('a.txt\nb.txt\n');
});

test('a copy that could not be set up again keeps the work, and Accept still works', async () => {
  const begun = await begin('echo 1 > n.txt', { setup: '[ ! -e ../../stop ]' });
  const { top, folder: place } = copy(begun);
  rmSync(top, { recursive: true });
  writeFileSync(join(copiesRoot, 'stop'), '');
  await begun.say('echo 2 > m.txt');
  expect(problemOf(begun)?.code).toBe('setup-failed');
  expect([existsSync(top), existsSync(join(place, 'n.txt')), filesIn(begun)]).toEqual([true, false, ['added n.txt']]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  rmSync(join(copiesRoot, 'stop'));
  await begun.say('ls');
  expect([read('n.txt'), read('n.txt', place), gitIn(place, 'status', '--porcelain')]).toEqual(['1\n', '1\n', '?? m.txt']);
});

test('what the setup makes is there and is no work of the agent, also when it worked only the second time', async () => {
  const begun = await begin('echo 1 > n.txt', { setup: 'ls > listed.txt; exit 1' });
  expect(problemOf(begun)?.code).toBe('setup-failed');
  await begun.client.ask('updateRepository', { repositoryId: begun.client.chat(begun.chatId).chat.repositories[0]!.repositoryId, setup: 'ls > listed.txt' });
  await begun.client.ask('continueChat', { chatId: begun.chatId });
  await eventually(() => expect(filesIn(begun)).toEqual(['added n.txt']));
  expect(existsSync(join(copy(begun).folder, 'listed.txt'))).toBe(true);
});

test('after a crash in a turn, the result shows what the agent did until then', async () => {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, project);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'echo half > half.txt; sleep 30' });
  await eventually(() => expect(existsSync(join(copy({ client, chatId, say: () => Promise.resolve() }).folder, 'half.txt'))).toBe(true));
  const again = await restart(chatId);
  await eventually(() => expect(filesIn(again)).toEqual(['added half.txt']));
  expect(again.client.chat(chatId).turns[0]).toMatchObject({ state: 'stopped', stoppedBy: 'engine' });
  expect(await accept(again)).toMatchObject({ ok: true });
  expect(read('half.txt')).toBe('half\n');
});

/** Never comes back, as an engine that died there. */
class DyingCopies extends Worktrees {
  constructor(store: Store, private readonly diesBefore: boolean) {
    super(store, copiesRoot, keptHome);
  }

  override async accept(...args: Parameters<Worktrees['accept']>) {
    if (this.diesBefore) Object.assign(this, { carryOut: () => new Promise(() => {}) });
    await super.accept(...args);
    return new Promise<never>(() => {});
  }
}

for (const [when, diesBefore] of [['was decided', true], ['was done', false]] as const) {
  test(`an engine that dies when Accept ${when} ${diesBefore ? 'and nothing happened yet leaves it to the user' : 'finishes it at the next start'}`, async () => {
    setCopies((store) => new DyingCopies(store, diesBefore));
    stop();
    await startReal();
    const begun = await begin('echo six >> a.txt; echo x > x.txt');
    void accept(begun);
    await eventually(() => {
      const store = new Store(folder);
      const kinds = store.jobs().map(({ kind }) => kind);
      store.close();
      expect(kinds).toEqual(['accept']);
      if (!diesBefore) expect(git('log', '--oneline').split('\n')).toHaveLength(2);
    });
    if (!diesBefore) await eventually(() => expect(gitIn(copy(begun).top, 'rev-parse', 'HEAD')).toBe(git('rev-parse', 'main')));
    setCopies((store) => new Worktrees(store, copiesRoot, keptHome));
    const again = await restart(begun.chatId);
    if (diesBefore) {
      expect([result(again).state, git('log', '--oneline').split('\n').length, git('status', '--porcelain')]).toEqual(['open', 1, '']);
      expect(await accept(again)).toMatchObject({ ok: true });
    }
    expect(result(again)).toMatchObject({ state: 'accepted', repositories: [{ accepted: { commit: git('rev-parse', 'main') } }] });
    expect([git('log', '--oneline').split('\n').length, git('status', '--porcelain'), read('x.txt')]).toEqual([2, '', 'x\n']);
    await again.say('echo y > y.txt');
    expect(filesIn(again)).toEqual(['added y.txt']);
  });
}

test('the copy of a deleted chat goes, and one that lies still makes room and comes back', async () => {
  const begun = await begin('echo 1 > n.txt; mkdir node_modules; echo x > node_modules/x');
  const kept = await begin('echo 2 > n.txt; echo secret > .env');
  const [one, two] = [copy(begun), copy(kept)];
  stop();
  const store = new Store(folder);
  for (const { id } of store.snapshot().chats) store.putChat({ ...store.chat(id)!, updatedAt: 1 });
  const copies = new Worktrees(store, copiesRoot, keptHome);
  for (const { id } of store.snapshot().chats) await copies.park(store.chat(id)!);
  // The second has a file that only the user can make again.
  expect([existsSync(one.top), existsSync(two.top)]).toEqual([false, true]);
  store.close();
  await startReal();
  const again = await restart(begun.chatId);
  await again.say('cat n.txt');
  expect(again.client.texts(begun.chatId).at(-1)).toBe('1\n');
  await again.client.ask('removeChat', { chatId: begun.chatId });
  stop();
  const later = new Store(folder);
  later.removeChat({ ...later.chat(begun.chatId)!, removedAt: 1 });
  later.close();
  await startReal();
  expect(existsSync(dirname(one.top))).toBe(false);
  expect(git('branch', '--list', one.branch)).toBe('');
  expect(git('for-each-ref', 'refs/puffin').split('\n').length).toBe(git('for-each-ref', 'refs/puffin').split('\n').filter(Boolean).length);
  expect(existsSync(two.top)).toBe(true);
});

test('when the place of the copies is behind a link, the agent gets the real one, as it names files by that', async () => {
  const link = `${copiesRoot}-link`;
  mkdirSync(copiesRoot);
  symlinkSync(copiesRoot, link);
  setCopies((store) => new Worktrees(store, link, keptHome));
  stop();
  await startReal();
  const begun = await begin('echo six >> a.txt');
  const { folder: place, top } = copy(begun);
  expect(place.startsWith(link)).toBe(true);
  expect(inputs[0]!.repositories[0]).toMatchObject({ folder: realpathSync.native(place), repository: realpathSync.native(top) });
  expect(await accept(begun)).toMatchObject({ ok: true });
});

test('after an Accept into a new branch the chat goes on there, and only what is new is in the next result', async () => {
  const begun = await begin('echo six >> a.txt');
  const main = git('rev-parse', 'main');
  await begun.client.ask('acceptResult', { ...naming(result(begun)), newBranch: 'time-zone' });
  const first = git('rev-parse', 'time-zone');
  expect([git('rev-parse', 'time-zone~1'), git('status', '--porcelain'), copy(begun).target]).toEqual([main, '', 'time-zone']);
  await begun.say('echo c > c.txt');
  expect(filesIn(begun)).toEqual(['added c.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(result(begun).repositories[0]!.accepted).toMatchObject({ branch: 'time-zone', isElsewhere: true });
  expect([git('rev-parse', 'time-zone~1'), git('rev-parse', 'main'), git('status', '--porcelain')]).toEqual([first, main, '']);
});
