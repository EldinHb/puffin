import { chmodSync, existsSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { inParts } from './parts.ts';
import type { ResultItem } from '../src/protocol/index.ts';
import type { Store } from '../src/engine/store.ts';
import { eventually, naming } from './engine-client.ts';
import { beginIn, copies, heads } from './several-client.ts';
import { accept, begin, copiesOf, copiesRoot, copy, filesIn, git, gitIn, inputs, project, read, restart, result, setCopies, settled, write, type Begun } from './worktree-client.ts';

// In parts that run side by side: see parts.ts.
const { test } = inParts(3);

// Newer commits came into a copy and clash, and nobody solved that yet.

const MARKED = /^(<<<<<<<|=======|>>>>>>>)/m;
const inCopy = (begun: Begun, path: string) => join(copy(begun).folder, path);
const clashesOf = (begun: Begun) => result(begun).repositories.flatMap((one) => one.clashes ?? []);
async function lookAgain(begun: Begun) {
  await begun.client.ask('lookAgain', naming(result(begun)));
  return clashesOf(begun);
}

function commit(message: string, change: () => void) {
  change();
  git('add', '-A');
  git('commit', '-qm', message);
}

/** The chat did its work, the user committed something else, and Accept was refused. */
async function clashing(work: string, change: () => void, before?: () => void): Promise<Begun> {
  if (before) commit('before', before);
  const begun = await begin(work);
  commit('of the user', change);
  expect(await accept(begun)).toMatchObject({ ok: false });
  return begun;
}

async function letAgentSolve(begun: Begun) {
  const { turns } = begun.client.chat(begun.chatId);
  await begun.client.ask('solveConflict', naming(result(begun)));
  await settled(begun.client, begun.chatId, turns.length + 1);
}

/** Not on the card, not at Accept, and nothing of the user changed. */
async function expectOpen(begun: Begun, ...clashes: string[]) {
  expect(result(begun)).toMatchObject({ state: 'open', problem: { code: 'conflict', message: expect.stringContaining(clashes[0]!) as unknown } });
  expect(clashesOf(begun)).toEqual(clashes);
  const before = git('rev-parse', 'main');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'conflict' } });
  expect([git('rev-parse', 'main'), git('status', '--porcelain')]).toEqual([before, '']);
}

async function expectAccepted(begun: Begun) {
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(clashesOf(begun)).toEqual([]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(git('status', '--porcelain')).toBe('');
}

const mine = () => write('a.txt', 'one\nMINE\nthree\nfour\nfive\n');
const AGENT = "sed -i '' 's/two/AGENT/' a.txt";
const SOLVED = "printf 'one\\nMINE and AGENT\\nthree\\nfour\\nfive\\n' > a.txt";

test('an agent that solves nothing leaves a result that cannot be accepted, however often it goes on', async () => {
  const begun = await clashing(AGENT, mine);
  await letAgentSolve(begun);
  expect(readFileSync(inCopy(begun, 'a.txt'), 'utf8')).toMatch(MARKED);
  await expectOpen(begun, 'a.txt');
  // Not on a branch of its own either.
  expect(await accept(begun, { newBranch: 'apart' })).toMatchObject({ ok: false, problem: { code: 'conflict' } });
  expect(git('branch', '--list', 'apart')).toBe('');
  // Another message that has nothing to do with it.
  await begun.say('echo n > n.txt');
  await expectOpen(begun, 'a.txt');
  // Half solved is not solved.
  await begun.say("sed -i '' '/^<<<<<<</d' a.txt");
  await expectOpen(begun, 'a.txt');
  // Nothing newer came, so the agent goes on where it was.
  const head = gitIn(copy(begun).folder, 'rev-parse', 'HEAD');
  await letAgentSolve(begun);
  expect(gitIn(copy(begun).folder, 'rev-parse', 'HEAD')).toBe(head);
  expect(inputs.at(-1)!.prompt).toContain('a.txt');
  await begun.say(SOLVED);
  await expectAccepted(begun);
  expect([read('a.txt'), read('n.txt')]).toEqual(['one\nMINE and AGENT\nthree\nfour\nfive\n', 'n\n']);
});

test('after Stop it cannot be accepted either', async () => {
  const begun = await clashing(AGENT, mine);
  await begun.client.ask('sendMessage', { chatId: begun.chatId, text: 'sleep 60' });
  await eventually(() => expect(inputs).toHaveLength(2));
  await begun.client.ask('stopTurn', { chatId: begun.chatId });
  await settled(begun.client, begun.chatId, 2);
  await letAgentSolve(begun);
  await begun.client.ask('sendMessage', { chatId: begun.chatId, text: 'echo half > half.txt; sleep 60' });
  await eventually(() => expect(existsSync(inCopy(begun, 'half.txt'))).toBe(true));
  await begun.client.ask('stopTurn', { chatId: begun.chatId });
  await settled(begun.client, begun.chatId, 4);
  await expectOpen(begun, 'a.txt');
});

test('it holds after a restart, in a copy that is made again, and after a rewind and its undo', async () => {
  let begun = await clashing(AGENT, mine);
  await letAgentSolve(begun);
  begun = await restart(begun.chatId);
  await expectOpen(begun, 'a.txt');
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('true');
  await expectOpen(begun, 'a.txt');
  await begun.say(SOLVED);
  expect(result(begun).problem).toBeNull();

  const solved = begun.client.chat(begun.chatId).turns.at(-1)!;
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: solved.id });
  await expectOpen(begun, 'a.txt');
  await begun.client.ask('undoRewind', { chatId: begun.chatId });
  expect(result(begun)).toMatchObject({ problem: null });
  // Back to the moment right after the newer commits came: the result from before it shows them too.
  const solving = begun.client.chat(begun.chatId).turns[1]!;
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: solving.id });
  await expectOpen(begun, 'a.txt');
  // Thrown away and brought back.
  await begun.client.ask('throwAwayResult', naming(result(begun)));
  await begun.client.ask('bringBackResult', naming(result(begun)));
  await expectOpen(begun, 'a.txt');
  writeFileSync(inCopy(begun, 'a.txt'), 'one\nboth\n');
  expect(await lookAgain(begun)).toEqual([]);
  await expectAccepted(begun);
});

test('the user can solve it in the copy, and Puffin looks again without a turn', async () => {
  const begun = await clashing(AGENT, mine);
  await letAgentSolve(begun);
  const asked = inputs.length;
  expect(await lookAgain(begun)).toEqual(['a.txt']);
  await expectOpen(begun, 'a.txt');
  writeFileSync(inCopy(begun, 'a.txt'), 'one\nboth\nthree\nfour\nfive\n');
  writeFileSync(inCopy(begun, 'by-hand.txt'), 'x\n');
  expect(await lookAgain(begun)).toEqual([]);
  expect([inputs.length, filesIn(begun)]).toEqual([asked, ['changed a.txt', 'added by-hand.txt']]);
  await expectAccepted(begun);
  expect(read('a.txt')).toBe('one\nboth\nthree\nfour\nfive\n');
});

const binary = (last: string) => `\0binary\x01${last}`;
interface Case {
  before?: () => void;
  work: string;
  user: () => void;
  clashes: string[];
  solve: string;
  gone?: string;
}
const WITHOUT_MARKERS: Record<string, Case> = {
  'a binary file': { before: () => write('p.bin', binary('0')), work: "printf '\\0binary\\001agent' > p.bin", user: () => write('p.bin', binary('mine')), clashes: ['p.bin'], solve: "printf '\\0binary\\001both' > p.bin" },
  'a file that the agent deleted': { work: 'rm b.txt; echo w > w.txt', user: () => write('b.txt', 'b\nmore\n'), clashes: ['b.txt'], solve: 'rm b.txt', gone: 'b.txt' },
  'a file that the user deleted': { work: 'echo more >> b.txt', user: () => rmSync(join(project, 'b.txt')), clashes: ['b.txt'], solve: 'echo both > b.txt' },
  'a link that both added': { work: 'ln -s a.txt l', user: () => symlinkSync('b.txt', join(project, 'l')), clashes: ['l'], solve: 'ln -sf a.txt l' },
};
for (const [what, { before, work, user, clashes, solve, gone }] of Object.entries(WITHOUT_MARKERS)) {
  test(`${what} clashes without markers, until someone deals with it`, async () => {
    const begun = await clashing(work, user, before);
    await letAgentSolve(begun);
    expect(inputs.at(-1)!.prompt).toContain(`cannot have conflict markers: ${clashes[0]}`);
    await expectOpen(begun, ...clashes);
    // There is something to look at, although nothing may differ from what the user has.
    const [{ files, repositoryId }] = result(begun).repositories as [ResultItem['repositories'][number]];
    expect(files.map(({ path }) => path)).toContain(clashes[0]);
    expect(await begun.client.request('loadDiff', { ...naming(result(begun)), repositoryId, path: clashes[0]! })).toMatchObject({ ok: true });
    // That the same is written again says nothing.
    await begun.say('echo other > other.txt; git stash -qu; git stash pop -q; touch *; git add -A; git reset -q');
    await expectOpen(begun, ...clashes);
    // In a copy that is made again too.
    rmSync(copiesRoot, { recursive: true, force: true });
    await begun.say('true');
    await expectOpen(begun, ...clashes);
    await begun.say(solve);
    await expectAccepted(begun);
    expect(existsSync(join(project, clashes[0]!))).toBe(!gone);
  });
}

test('both added the same file, or gave one two names', async () => {
  const begun = await clashing('echo agent > new.txt; git mv b.txt agent.txt', () => {
    write('new.txt', 'mine\n');
    git('mv', 'b.txt', 'mine.txt');
  });
  await letAgentSolve(begun);
  await expectOpen(begun, 'agent.txt', 'mine.txt', 'new.txt');
  await begun.say('echo both > new.txt');
  await expectOpen(begun, 'agent.txt', 'mine.txt');
  await begun.say('rm agent.txt');
  await expectOpen(begun, 'mine.txt');
  expect(await lookAgain(begun)).toEqual([]);
  await expectAccepted(begun);
  expect(git('ls-files').split('\n')).toEqual(['.gitignore', 'a.txt', 'mine.txt', 'new.txt']);
});

test('a file with markers that moves is still not solved', async () => {
  const begun = await clashing(AGENT, mine);
  await letAgentSolve(begun);
  await begun.say('mkdir -p sub; mv a.txt sub/moved.txt');
  await expectOpen(begun, 'sub/moved.txt');
  commit('newer still', () => write('b.txt', 'newer\n'));
  await letAgentSolve(begun);
  await expectOpen(begun, 'sub/moved.txt');
});

test('newer commits during the solving bring theirs beside what is still open', async () => {
  const begun = await clashing(`${AGENT}; echo agent > b.txt`, mine);
  await letAgentSolve(begun);
  commit('again', () => write('b.txt', 'mine\n'));
  await letAgentSolve(begun);
  expect(gitIn(copy(begun).folder, 'rev-parse', 'HEAD')).toBe(git('rev-parse', 'main'));
  await expectOpen(begun, 'b.txt', 'a.txt');
  await begun.say(`echo both > b.txt; ${SOLVED}`);
  await expectAccepted(begun);
});

test('an engine that dies before the agent solved it finds the work once, with its markers', async () => {
  let begun = await clashing(AGENT, mine);
  await begun.client.ask('solveConflict', naming(result(begun)));
  // The records are as if the turn never ended.
  begun = await restart(begun.chatId);
  await eventually(async () => expect(await begun.client.request('lookAgain', naming(result(begun)))).toMatchObject({ ok: true })); // It still looks at what is there.
  await letAgentSolve(begun);
  await expectOpen(begun, 'a.txt');
  expect(readFileSync(inCopy(begun, 'a.txt'), 'utf8').match(/^<<<<<<</gm)).toHaveLength(1);
});

test('lines that look like markers count only when the merge made them', async () => {
  const doc = 'Title\n=======\n\n<<<<<<< an example\none\n=======\ntwo\n>>>>>>> of git\n';
  const begun = await clashing(`echo "# more" >> doc.md; echo ======= >> doc.md; ${AGENT}`, mine, () => write('doc.md', doc));
  await letAgentSolve(begun);
  await expectOpen(begun, 'a.txt');
  await begun.say(SOLVED);
  await expectAccepted(begun);
  // Also in a file that did clash itself.
  await begun.say("sed -i '' 's/^one$/agent/' doc.md");
  commit('doc', () => write('doc.md', read('doc.md').replace('\none\n', '\nmine\n')));
  await accept(begun);
  await letAgentSolve(begun);
  await expectOpen(begun, 'doc.md');
  await begun.say(`printf '%s' '${doc.replace('\none\n', '\nboth\n')}' > doc.md`);
  await expectAccepted(begun);
  expect(read('doc.md')).toBe(doc.replace('\none\n', '\nboth\n'));
});

test('a merge that the agent began itself and did not finish cannot be accepted', async () => {
  commit('before', () => write('p.bin', binary('0')));
  const begun = await begin([
    'git checkout -q -b other', "sed -i '' 's/two/OTHER/' a.txt", "printf '\\0other' > p.bin", 'git commit -qam other', 'git checkout -q -',
    AGENT, "printf '\\0agent' > p.bin", 'git commit -qam agent', 'git merge other',
  ].join('; '));
  await expectOpen(begun, 'a.txt', 'p.bin');
  await begun.say(SOLVED);
  await expectOpen(begun, 'p.bin');
  await begun.say('git add p.bin');
  await expectAccepted(begun);
});

test('after the branch was rewritten, a clash stays open in the same way', async () => {
  const begun = await begin(AGENT);
  mine();
  git('commit', '-qa', '--amend', '--no-edit');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'outdated' } });
  await letAgentSolve(begun);
  await expectOpen(begun, 'a.txt');
  await begun.say(SOLVED);
  await expectAccepted(begun);
});

test('with several repositories, a clash in one keeps all of them from being accepted', async () => {
  const begun = await beginIn([['shop', 'change']], "echo x > x.txt; cd ../shop; echo agent > b.txt");
  const [, shop] = begun.folders as [string, string];
  writeFileSync(join(shop, 'b.txt'), 'mine\n');
  gitIn(shop, 'commit', '-qam', 'mine');
  await accept(begun);
  await letAgentSolve(begun);
  const before = heads(begun.folders);
  expect(result(begun)).toMatchObject({ problem: { code: 'conflict', message: expect.stringContaining('shop: b.txt') as unknown }, repositories: [{ files: [{ path: 'x.txt' }] }, { clashes: ['b.txt'] }] });
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'conflict' } });
  expect(heads(begun.folders)).toEqual(before);
  writeFileSync(join(copies(begun)[1]!.folder, 'b.txt'), 'both\n');
  expect(await lookAgain(begun)).toEqual([]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(readFileSync(join(shop, 'b.txt'), 'utf8')).toBe('both\n');
});

test('no tests run on files that still clash', async () => {
  const begun = await begin(AGENT, { test: 'echo ran' });
  commit('of the user', mine);
  await accept(begun);
  await letAgentSolve(begun);
  expect(result(begun).repositories[0]!.tests).toBeNull();
  writeFileSync(inCopy(begun, 'a.txt'), 'both\n');
  await lookAgain(begun);
  await eventually(() => expect(result(begun).repositories[0]!.tests).toMatchObject({ state: 'passed' }));
});

test('a file that can be run now, and binary files, say so and have no lines', async () => {
  commit('before', () => {
    write('run.sh', 'echo hi\n');
    write('was.sh', 'echo hi\n');
    chmodSync(join(project, 'was.sh'), 0o755);
  });
  const begun = await begin("chmod +x run.sh; chmod -x was.sh; printf 'a\\001b\\n' > small.bin; printf 'x\\0y' > zero.bin; printf 'version https://git-lfs.github.com/spec/v1\\noid sha256:00\\nsize 1\\n' > large.psd; printf '\\033[1mbold\\n' > colour.txt");
  const { files, repositoryId } = result(begun).repositories[0]!;
  expect(files).toEqual([
    { path: 'colour.txt', added: 1, removed: 0, change: 'added' },
    { path: 'large.psd', added: 0, removed: 0, change: 'added', isBinary: true },
    { path: 'run.sh', added: 0, removed: 0, change: 'changed', canRun: true },
    { path: 'small.bin', added: 0, removed: 0, change: 'added', isBinary: true },
    { path: 'was.sh', added: 0, removed: 0, change: 'changed', canRun: false },
    { path: 'zero.bin', added: 0, removed: 0, change: 'added', isBinary: true },
  ]);
  for (const { path, isBinary } of files) expect(await begun.client.ask('loadDiff', { ...naming(result(begun)), repositoryId, path })).toMatchObject({ omitted: isBinary ? 'binary' : null });
  await expectAccepted(begun);
  expect([statSync(join(project, 'run.sh')).mode & 0o111, statSync(join(project, 'was.sh')).mode & 0o111]).toEqual([0o111, 0]);
});

test('Accept looks at the work itself, whatever the card says', async () => {
  const copiesNow = copiesOf;
  let store!: Store;
  setCopies((one) => copiesNow((store = one)));
  const first = await clashing(AGENT, mine);
  const begun = await restart(first.chatId);
  await letAgentSolve(begun);
  const { repositories, ...item } = result(begun);
  store.putItem({ ...item, problem: null, repositories: repositories.map((one) => ({ ...one, clashes: undefined })) });
  const before = git('rev-parse', 'main');
  expect(await accept(begun)).toMatchObject({ ok: false, problem: { code: 'conflict', message: 'One file still clashes with the newer commits: a.txt.' } });
  expect([git('rev-parse', 'main'), git('status', '--porcelain')]).toEqual([before, '']);
});

test('a file without markers that is right as it is: only the user can say so, and it stays said', async () => {
  const begun = await clashing("printf '\\0binary\\001agent' > p.bin; echo w > w.txt", () => write('p.bin', binary('mine')), () => write('p.bin', binary('0')));
  await letAgentSolve(begun);
  await expectOpen(begun, 'p.bin');
  expect(result(begun).repositories[0]!.files).toEqual([{ path: 'p.bin', added: 0, removed: 0, change: 'changed', isBinary: true }, { path: 'w.txt', added: 1, removed: 0, change: 'added' }]);
  expect(await lookAgain(begun)).toEqual([]);
  expect(filesIn(begun)).toEqual(['added w.txt']);
  await begun.say('echo more > more.txt');
  expect(filesIn(begun)).toEqual(['added more.txt', 'added w.txt']);
  await expectAccepted(begun);
  expect(read('p.bin')).toBe(binary('mine'));
});

test('a line of its own that looks like the middle of a clash hides nothing, and opens nothing again', async () => {
  const doc = (line: string) => `Title\n=======\n\nx\n${line}\ny\n`;
  const begun = await clashing("sed -i '' 's/^one$/agent/' doc.md", () => write('doc.md', doc('mine')), () => write('doc.md', doc('one')));
  await letAgentSolve(begun);
  // Half solved.
  await begun.say("sed -i '' '/^<<<<<<</d; /^>>>>>>>/d' doc.md");
  await expectOpen(begun, 'doc.md');
  await begun.say(`printf '%s' '${doc('both')}' > doc.md`);
  expect(result(begun).problem).toBeNull();
  await begun.say("printf 'More\n=======\nAnd\n=======\n' >> doc.md");
  await expectAccepted(begun);
});

test('the user can mean a line that looks like the middle, and not the rest of the markers', async () => {
  const begun = await clashing(AGENT, mine);
  await letAgentSolve(begun);
  writeFileSync(inCopy(begun, 'a.txt'), readFileSync(inCopy(begun, 'a.txt'), 'utf8').replace(/^<<<<<<<.*\n/m, ''));
  expect(await lookAgain(begun)).toEqual(['a.txt']);
  writeFileSync(inCopy(begun, 'a.txt'), 'one\nboth\n=======\nfive\n');
  expect(await lookAgain(begun)).toEqual([]);
  await expectAccepted(begun);
});

for (const [how, [away, solve, back]] of Object.entries({
  'a stash': ['git stash -q', 'echo solved > other.txt', 'rm other.txt; git checkout -q -- .; git stash pop -q'],
  'a reset': ['git commit -qam marked', SOLVED, 'git reset -q --hard HEAD'],
  'a stash, long after': ['git stash -q', `${SOLVED}; git commit -qam solved; echo solved > other.txt`, 'git checkout -q stash@{0} -- a.txt'],
} satisfies Record<string, [string, string, string]>)) {
  test(`markers that come back with ${how} are open again, also after a rewind, its undo, a restart and in a new copy`, async () => {
    let begun = await clashing(AGENT, mine);
    await letAgentSolve(begun);
    await begun.say(away);
    await begun.say(solve);
    expect([clashesOf(begun), result(begun).problem]).toEqual([[], null]);
    await begun.say('echo n > n.txt');
    begun = await restart(begun.chatId);
    await begun.say(back);
    expect(readFileSync(inCopy(begun, 'a.txt'), 'utf8')).toMatch(MARKED);
    await expectOpen(begun, 'a.txt');
    const { turns } = begun.client.chat(begun.chatId);
    await begun.client.ask('rewind', { chatId: begun.chatId, turnId: turns.at(-1)!.id });
    expect(clashesOf(begun)).toEqual([]);
    await begun.client.ask('undoRewind', { chatId: begun.chatId });
    await expectOpen(begun, 'a.txt');
    rmSync(copiesRoot, { recursive: true, force: true });
    await begun.say(SOLVED);
    await expectAccepted(begun);
  });
}

test('markers come back in a copy that is made again, that went back to before the clash, or that begins anew', async () => {
  let begun = await clashing(AGENT, mine);
  await letAgentSolve(begun);
  const marked = readFileSync(inCopy(begun, 'a.txt'), 'utf8');
  await begun.say(SOLVED);
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo n > n.txt');
  begun = await restart(begun.chatId);
  writeFileSync(inCopy(begun, 'a.txt'), marked);
  expect(await lookAgain(begun)).toEqual(['a.txt']);
  await begun.client.ask('rewind', { chatId: begun.chatId, turnId: begun.client.chat(begun.chatId).turns[1]!.id });
  await begun.say(SOLVED);
  await begun.client.ask('throwAwayResult', naming(result(begun)));
  writeFileSync(inCopy(begun, 'a.txt'), marked);
  await begun.say('echo n > n.txt');
  await expectOpen(begun, 'a.txt');
});

test('a merge of the agent itself that is right as it is, and one in a copy that is made again', async () => {
  commit('before', () => write('p.bin', binary('0')));
  const begun = await begin(["git checkout -q -b other", "printf '\\0other' > p.bin", 'git commit -qam other', 'git checkout -q -', "printf '\\0agent' > p.bin", 'git commit -qam agent', 'git merge other'].join('; '));
  await expectOpen(begun, 'p.bin');
  expect(await lookAgain(begun)).toEqual([]);
  await begun.say('echo more > more.txt'); // Git still calls it a merge.
  expect(result(begun).problem).toBeNull();
  await begun.say("printf '\\0again' > p.bin; git commit -qam more; git checkout -q other; printf '\\0third' > p.bin; git commit -qam third; git checkout -q -; git merge other");
  await begun.say('git merge --abort; git merge other');
  await expectOpen(begun, 'p.bin');
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('true');
  await expectOpen(begun, 'p.bin');
});

test('looking again does not hide why an Accept was refused', async () => {
  const begun = await clashing(AGENT, mine);
  expect(result(begun).problem).toMatchObject({ code: 'conflict' });
  await lookAgain(begun);
  expect(result(begun).problem).toMatchObject({ code: 'conflict' });
});

test('what clashes without lines is not said to change the same lines', async () => {
  const begun = await begin('rm b.txt');
  commit('of the user', () => write('b.txt', 'b\nmore\n'));
  expect(await accept(begun)).toMatchObject({ problem: { message: 'Newer commits on main clash with this work: b.txt. Nothing was changed.' } });
});

test.each(['Accept', 'bringing it up to date'])('what only the setup changed gives way to newer commits with %s, and stays where there are none', async (how) => {
  const begun = await begin('echo 1 > n.txt', { setup: 'echo by the setup >> a.txt; echo by the setup >> b.txt' });
  expect(filesIn(begun)).toEqual(['added n.txt']);
  commit('of the user', () => write('a.txt', 'of the user\n'));
  if (how === 'Accept') {
    expect(await accept(begun)).toMatchObject({ ok: true });
    expect(begun.client.chat(begun.chatId).items.some((item) => item.kind === 'step' && item.about?.includes('clashes'))).toBe(false);
  } else await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(readFileSync(inCopy(begun, 'a.txt'), 'utf8')).toBe('of the user\n'));
  expect(readFileSync(inCopy(begun, 'b.txt'), 'utf8')).toBe('b\nby the setup\n');
  await begun.say('echo 2 > m.txt');
  expect(clashesOf(begun)).toEqual([]);
  expect(filesIn(begun)).toEqual(how === 'Accept' ? ['added m.txt'] : ['added m.txt', 'added n.txt']);
});
