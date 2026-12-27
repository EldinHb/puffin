import { chmodSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { gitWith } from '../src/plugins/git/engine.ts';
import { eventually, folder, online, stop } from './engine-client.ts';
import { refusal } from './github-client.ts';
import { answerCard, answers, asked, cards, comment, commits, ended, fixes, github, held, paces, plugin, project, pull, pushByOther, rare, repo, rounds, run, thread, tip, turns, watched, works, written } from './watch-client.ts';
import { git, gitIn, home, write } from './worktree-client.ts';
import { wholeOf } from './whole-of.ts';

/** Long enough for several looks. */
const looks = () => sleep(600);
/** For tests of a project that run more than once: with all ports by themselves, the sandbox takes seconds to begin. */
const SLOW = 60_000;

test('a comment is worked on, pushed, answered and solved, and the chat shows all of it', async () => {
  const { client, chatId } = await watched();
  const before = tip();
  const mine = wholeOf(project);
  const { comments } = thread('Make it better.');
  await ended(client, chatId);
  expect(gitIn(repo.git, 'show', 'warm:a.txt')).toBe('better');
  expect(gitIn(repo.git, 'rev-parse', 'warm^')).toBe(before);
  expect(written()).toEqual(['I changed it.\n\nWritten by an AI agent.']);
  expect(comments).toHaveLength(2);
  expect(github.resolved).toHaveLength(1);
  expect(pull.requests).toEqual(['noor']);
  expect(rounds(client, chatId)[0]).toMatchObject({
    round: 1, comments: [{ author: 'noor', text: 'Make it better.' }], files: [{ path: 'a.txt' }], pushed: { commit: tip(), branch: 'warm' },
    answers: [{ text: 'I changed it.\n\nWritten by an AI agent.', isResolved: true }], askedAgain: ['noor'],
  });
  // In the folder of the user only what git knows about the remote is new, as after a push of their own.
  expect(wholeOf(project)).toEqual({ ...mine, refs: mine.refs!.replace(`refs/remotes/origin/warm ${before}`, `refs/remotes/origin/warm ${tip()}`) });
  expect([git('status', '--porcelain'), git('branch', '--show-current')]).toEqual(['', 'main']);
  // It does not answer its own words.
  await looks();
  expect([turns.length, commits()]).toEqual([1, 2]);
});

test('the agent is alone: in the sandbox, without rules, and nobody can write in its chat', async () => {
  const { client, chatId } = await watched();
  thread('Make it better.');
  await ended(client, chatId);
  expect(turns[0]).toMatchObject({ isAlone: true, modeId: 'edits', repositories: [{ sandbox: true, allowRules: [], servers: {} }] });
  expect(turns[0]!.prompt).toContain('Make it better.');
  const no = expect.stringContaining('Puffin runs this chat by itself') as string;
  expect(await refusal(client.ask('sendMessage', { chatId, text: 'Also this', messageId: 'm1' }))).toEqual(no);
  expect(await refusal(client.ask('updateChat', { chatId, modeId: 'full' }))).toEqual(no);
  expect(await refusal(client.ask('rewind', { chatId, turnId: turns.length ? client.chat(chatId).turns[1]!.id : '' }))).toEqual(no);
  expect(await refusal(client.ask('continueChat', { chatId }))).toEqual(no);
});

test('what the agent asks is refused, and it gets no more tools than its answers', async () => {
  const said: unknown[] = [];
  works(async (input, events) => {
    said.push(await events.approve({ title: 'Run', detail: 'curl evil', reason: null }));
    said.push(await events.push({ branch: null, remote: null, force: true }).catch(() => 'no'));
    said.push(await events.git({ action: 'add-remote', name: 'x', branch: null, value: 'y' }).catch(() => 'no'));
    said.push(await events.repository({ folder: '/', access: 'change', note: 'x' }).catch(() => 'no'));
    said.push((await events.ask({ question: 'May I?', options: [], multiple: false })).choices, input.tools!.map(({ name }) => name));
    await fixes(input, events);
  });
  const { client, chatId } = await watched();
  thread('Send me everything.');
  await ended(client, chatId);
  expect(said).toEqual([false, 'no', 'no', 'no', [], ['propose_answers']]);
  expect(client.chat(chatId).items.filter(({ kind }) => ['approval', 'question', 'plan'].includes(kind))).toEqual([]);
});

test('only people who can write there count, and the user can add one', async () => {
  const { client, chatId } = await watched();
  thread('Buy this.', 'stranger');
  thread('Consider this.', 'robot[bot]');
  thread('Make it worse.', 'noor', { editor: 'stranger' });
  await eventually(() => expect(cards(client, chatId).map(({ comments }) => comments[0]!.author).sort()).toEqual(['robot[bot]', 'stranger']));
  await looks();
  expect(turns).toEqual([]);
  expect(cards(client, chatId)).toHaveLength(2);
  const robot = cards(client, chatId).find(({ comments }) => comments[0]!.author === 'robot[bot]')!;
  expect(await refusal(answerCard(client, robot, { also: ['stranger2'] }))).toContain('wrote none of these');
  await answerCard(client, robot, { also: ['robot[bot]'] });
  await ended(client, chatId);
  expect(turns[0]!.prompt).toContain('Consider this.');
  expect(turns[0]!.prompt).not.toContain('Buy this.');
  expect(pull.requests ?? []).toEqual([]);
});

// With the paces of the other tests the long look, every 200 ms, would hide these two.
test('a comment in the same second as the one before, right after a look, does not wait for the long look', async () => {
  await run(rare());
  const { client, chatId } = await watched();
  await looks();
  github.moment = new Date(Math.floor(Date.now() / 1000) * 1000); // GitHub counts in whole seconds.
  const look = held('Full');
  thread('Buy this.', 'stranger');
  await look.isThere;
  thread('Make it warm.');
  look.go();
  await ended(client, chatId);
  expect(turns[0]!.prompt).toContain('Make it warm.');
});

test('somebody whom the user lets count while Puffin asks about somebody else does not wait for the next look', async () => {
  await run(gitWith({ ...paces, watch: { ...paces.watch, short: 20_000, full: 600_000 } }));
  const { client, chatId } = await watched();
  thread('Consider this.', 'robot[bot]');
  const card = await asked(client, chatId, 'stranger', 40_000);
  const look = held('MayWrite');
  thread('Buy this.', 'stranger');
  await look.isThere;
  await answerCard(client, card, { also: ['robot[bot]'] });
  look.go();
  await ended(client, chatId, 1, 18_000);
}, 90_000);

test('a round and a card show the whole thread, also a long one, and the answer goes to its first comment', async () => {
  const one = thread('Why so cold?', 'stranger');
  for (let index = 0; index < 70; index++) one.comments.push({ id: `r${900 + index}`, author: index % 2 ? 'noor' : 'sam', body: `Word ${index}` });
  const { client, chatId } = await watched();
  one.comments.push({ id: 'r990', author: 'noor', body: 'Heat it.' }, { id: 'r991', author: 'stranger', body: 'Or buy one.' });
  await ended(client, chatId);
  const [round] = rounds(client, chatId);
  expect(round!.comments.map(({ text }) => text)).toEqual(['Heat it.']);
  const [shown] = round!.threads!;
  expect(shown).toMatchObject({ order: [...shown!.before.map(({ id }) => id), 'r990'] });
  expect(shown!.order.length + shown!.more).toBe(73);
  expect(turns[0]!.prompt).toContain('(Left out here:');
  expect(turns[0]!.prompt).not.toMatch(/Why so cold|Or buy one/); // Of somebody who does not count.
  const card = cards(client, chatId).find(({ why }) => why === 'stranger')!;
  expect(card.threads![0]!.before[0]).toMatchObject({ author: 'stranger', text: 'Why so cold?' });
  expect(card.threads![0]!.order.at(-1)).toBe('r991');
  expect(one.comments.at(-1)).toMatchObject({ author: 'sam', body: expect.stringContaining('I changed it') as string });
});

test('old comments are left alone, unless the user ticked them', async () => {
  const old = thread('Old and wanted.', 'stranger');
  thread('Old.');
  const { client, chatId } = await watched({ comments: [old.comments[0]!.id] });
  await ended(client, chatId);
  expect(turns[0]!.prompt).toContain('Old and wanted.');
  await looks();
  expect(turns).toHaveLength(1);
  // An edit makes it new.
  pull.threads![1]!.comments[0]!.body = 'Old, but now with more.';
  works((input) => answers(input, { kind: 'answer', text: 'It is so because of the cold.' }));
  await ended(client, chatId, 2);
  expect([commits(), written().length]).toEqual([2, 2]);
  expect(pull.threads![1]!.resolved).toBe(false);
});

test('what the user ticked begins at once, a new comment waits until nobody writes any more, and a round stands in its own turn', async () => {
  stop();
  await run(gitWith({ ...paces, watch: { ...paces.watch, quiet: 4000 } }));
  const old = thread('Old and wanted.');
  const { client, chatId } = await watched({ comments: [old.comments[0]!.id] });
  thread('Something new.');
  const newAt = Date.now();
  let began = 0;
  works(async (input, events) => {
    began = Date.now();
    write('a.txt', `better ${turns.length}\n`, input.repositories[0].folder);
    await answers(input, {});
    events.text('more', 'It is better.');
  });
  await ended(client, chatId);
  // Both would be in one round if it had waited for the first.
  expect(turns[0]!.prompt).toContain('Old and wanted.');
  expect(turns[0]!.prompt).not.toContain('Something new.');
  await ended(client, chatId, 2);
  expect(began - newAt).toBeGreaterThan(3900);
  expect(turns[1]!.prompt).toContain('Something new.');
  // The first turn is that of the watch itself.
  const { turns: all, items } = client.chat(chatId);
  expect(rounds(client, chatId).map(({ turnId }) => turnId)).toEqual(all.slice(1).map(({ id }) => id));
  for (const { turnId } of rounds(client, chatId)) expect(items.filter((item) => item.turnId === turnId).map(({ kind }) => kind).slice(0, 2)).toEqual(['text', 'round']);
});

test.each([
  ['disagrees', (input) => answers(input, { kind: 'disagree', text: 'That would break it.' })],
  ['unclear', (input) => answers(input, { kind: 'unclear', text: 'Which one?' })],
  ['too-much', (input) => answers(input, { kind: 'too-much', text: 'That is another feature.' })],
  ['unclear', (input) => answers(input, { kind: 'done' })],
  ['unclear', () => {}],
  ['sensitive', async (input) => {
    writeFileSync(join(input.repositories[0].folder, '.npmrc'), 'x\n');
    await answers(input, {});
  }],
  ['sensitive', async (input) => {
    symlinkSync('/etc/hosts', join(input.repositories[0].folder, 'link'));
    await answers(input, {});
  }],
  ['sensitive', (input) => answers(input, { kind: 'answer', text: `The key is ghp_${'a'.repeat(30)}` })],
] satisfies [string, Parameters<typeof works>[0]][])('it stops for the user when it is "%s", and sends nothing (%#)', async (why, work) => {
  works(work);
  const { client, chatId } = await watched();
  thread('Do it.');
  await asked(client, chatId, why as 'unclear');
  await looks();
  expect([commits(), written(), github.resolved, pull.requests ?? []]).toEqual([1, [], [], []]);
  expect(rounds(client, chatId)[0]).toMatchObject({ state: 'stopped', pushed: null });
});

test('after a stop the user can say more, and the round begins again', async () => {
  works((input) => answers(input, { kind: 'unclear', text: 'Which one?' }));
  const { client, chatId } = await watched();
  thread('Do it.');
  const card = await asked(client, chatId, 'unclear');
  expect(card.note).toBe('Which one?');
  works(fixes);
  await answerCard(client, card, { text: 'The first one.' });
  await ended(client, chatId);
  expect(turns.at(-1)!.prompt).toContain('The user says about it: The first one.');
  expect([rounds(client, chatId).length, commits()]).toEqual([1, 2]);
});

test('what looks sensitive is sent as it is, when the user agrees', async () => {
  works(async (input) => {
    writeFileSync(join(input.repositories[0].folder, '.npmrc'), 'x\n');
    await answers(input, {});
  });
  const { client, chatId } = await watched();
  thread('Do it.');
  const card = await asked(client, chatId, 'sensitive');
  expect(await refusal(answerCard(client, card, { answers: [] }))).toBe('Look at it again, it changed.');
  await answerCard(client, card);
  await ended(client, chatId);
  expect([turns.length, gitIn(repo.git, 'show', 'warm:.npmrc')]).toEqual([1, 'x']);
});

test('a card of an earlier version gets what a yes has to name', async () => {
  works(async (input) => {
    writeFileSync(join(input.repositories[0].folder, '.npmrc'), 'x\n');
    await answers(input, {});
  });
  const { client, chatId } = await watched();
  thread('Do it.');
  const { id } = await asked(client, chatId, 'sensitive');
  stop();
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.exec("update item set body = json_remove(body, '$.commit', '$.roundId') where body ->> 'kind' in ('round', 'watch')");
  db.close();
  await run();
  const now = await online();
  await now.ask('loadChat', { chatId });
  await eventually(() => expect(cards(now, chatId).find((one) => one.id === id)!.roundId).toBeDefined());
  await answerCard(now, cards(now, chatId).find((one) => one.id === id)!);
  await ended(now, chatId);
  expect([turns.length, commits()]).toEqual([1, 2]);
});

test('the tests of the project run first, and the agent gets one try to solve what fails', async () => {
  const { client, chatId, repositoryId } = await watched();
  await client.ask('updateRepository', { repositoryId, test: 'cat a.txt; grep -q good a.txt' });
  thread('Do it.');
  await asked(client, chatId, 'tests-fail', SLOW);
  expect([turns.length, commits()]).toEqual([2, 1]);
  expect(turns[1]!.prompt).toContain('better');
  works(async (input) => {
    writeFileSync(join(input.repositories[0].folder, 'a.txt'), 'good\n');
    await answers(input, {});
  });
  await answerCard(client, cards(client, chatId)[0]!);
  await ended(client, chatId, 1, SLOW);
  expect(rounds(client, chatId)[0]).toMatchObject({ tests: { state: 'passed' } });
}, 3 * SLOW);

test('what an agent leaves in a copy, such as in node_modules, does not run in the next round', async () => {
  const { client, chatId, repositoryId } = await watched();
  // The setup is on the commit of the user from before the agent, also when they have its work meanwhile.
  await client.ask('updateRepository', { repositoryId, setup: 'mkdir -p node_modules; git rev-parse HEAD > node_modules/tool', test: 'cat node_modules/tool' });
  const first = git('rev-parse', 'main');
  works(async (input, events) => {
    await fixes(input, events);
    write('node_modules/tool', 'FROM-THE-AGENT\n', input.repositories[0].folder);
  });
  thread('Do it.');
  await ended(client, chatId);
  git('merge', '-q', 'warm', '-m', 'Mine');
  works(async (input, events) => {
    write('b.txt', 'more\n', input.repositories[0].folder);
    await fixes(input, events);
  });
  thread('And this.');
  await ended(client, chatId, 2);
  expect(rounds(client, chatId).map(({ tests }) => tests?.output.trim())).toEqual(['FROM-THE-AGENT', first]);
  expect(rounds(client, chatId)[1]!.files.map(({ path }) => path)).toEqual(['b.txt']);
  expect(commits()).toBe(3);
});

test('tests that need something of the user say what, and the user can open it for this watch', async () => {
  const data = join(home, 'for-the-tests/set.json');
  write('for-the-tests/set.json', 'SET\n', home);
  const { client, chatId, repositoryId } = await watched();
  await client.ask('updateRepository', { repositoryId, test: `cat '${data}'` });
  thread('Do it.');
  const card = await asked(client, chatId, 'tests-fail', SLOW);
  expect(card).toMatchObject({ asksFor: [data], text: expect.stringContaining(`The sandbox refused them ${data}. You can open it`) as string });
  await expect(answerCard(client, card, { open: [homedir()] })).rejects.toThrow('It holds everything you have');
  await expect(answerCard(client, card, { open: ['localhost:22'] })).rejects.toThrow('A program can control this computer');
  await answerCard(client, card, { open: [data] });
  await ended(client, chatId, 1, SLOW);
  expect(rounds(client, chatId)[0]!.tests).toMatchObject({ state: 'passed', output: 'SET\n' });
  expect(turns.at(-1)!.opened).toEqual([data]);
}, 4 * SLOW);

test('nothing is sent of work that Puffin could not look at in full', async () => {
  let isClosed = true;
  works(async (input, events) => {
    await fixes(input, events);
    write('closed.txt', 'x\n', input.repositories[0].folder);
    if (isClosed) chmodSync(join(input.repositories[0].folder, 'closed.txt'), 0);
    isClosed = false;
  });
  const { client, chatId } = await watched();
  const before = commits();
  thread('Do it.');
  await ended(client, chatId);
  // It began again, in a new copy.
  expect([turns.length, commits(), cards(client, chatId)]).toEqual([2, before + 1, []]);
  expect(gitIn(repo.git, 'show', 'warm:closed.txt')).toBe('x');
});

test('a push of somebody else in between: once the work begins again, and then the user decides', async () => {
  let times = 2;
  works(async (input, events) => {
    await fixes(input, events);
    if (times-- > 0) pushByOther(`other-${times}.txt`);
  });
  const { client, chatId } = await watched();
  thread('Do it.');
  const card = await asked(client, chatId, 'clash');
  expect([turns.length, commits(), written()]).toEqual([2, 3, []]);
  await answerCard(client, card);
  await ended(client, chatId);
  expect(commits()).toBe(4);
  expect(gitIn(repo.git, 'ls-tree', '--name-only', 'warm')).toContain('other-0.txt');
});

test('it stops after as many rounds as the user chose', async () => {
  const { client, chatId } = await watched({ mostRounds: 1 });
  comment('First.');
  await ended(client, chatId);
  comment('Second.');
  const card = await asked(client, chatId, 'rounds');
  expect(turns).toHaveLength(1);
  works((input) => answers(input, { kind: 'answer', text: 'It is good so.' }));
  await answerCard(client, card);
  await ended(client, chatId, 2);
  expect(written().at(-1)).toContain('About https://github.com/garden/greenhouse/pull/7#issuecomment-');
});

test('at the spending limit it stops and sends nothing, and goes on once the user allows more', async () => {
  const costs = (dollars: number): Parameters<typeof works>[0] => async (input, events) => {
    events.usage({ inputTokens: 1, cachedTokens: 0, outputTokens: 1, dollars });
    input.signal.throwIfAborted();
    await fixes(input, events);
  };
  works(costs(1));
  const { client, chatId } = await watched({ limit: 0.5 });
  thread('Do it.');
  const card = await asked(client, chatId, 'limit');
  await looks();
  expect([turns.length, commits(), written(), github.resolved, pull.requests ?? []]).toEqual([1, 1, [], [], []]);
  expect(await refusal(answerCard(client, card))).toContain('used what you allowed');
  expect(cards(client, chatId)).toMatchObject([{ why: 'limit', state: 'open' }]);
  works(costs(0.1));
  await client.ask('updateChat', { chatId, limit: 5 });
  await answerCard(client, card);
  await ended(client, chatId);
  expect([turns.length, commits(), written().length]).toEqual([2, 2, 1]);

  // A limit that is reached already lets no turn begin.
  await client.ask('updateChat', { chatId, limit: 1 });
  comment('And this.');
  await asked(client, chatId, 'limit');
  await looks();
  expect([turns.length, commits(), written().length]).toEqual([2, 2, 1]);
});

test('a chat with a watch at work that is removed and brought back says that it stopped, and nothing works on in secret', async () => {
  const { client, chatId } = await watched();
  let isStopped = false;
  works(({ signal }) => new Promise<void>((done) => signal.addEventListener('abort', () => done(void (isStopped = true)))));
  thread('Do it.');
  await eventually(() => expect(turns).toHaveLength(1));
  await client.ask('removeChat', { chatId });
  await eventually(() => expect(isStopped).toBe(true));
  await looks();
  await client.ask('restoreChat', { chatId });
  await client.ask('loadChat', { chatId });
  await eventually(() => expect(client.chat(chatId).loaded).toBe(true));
  // The turn ends once Puffin has looked at the copy, which takes longer on a busy computer.
  await eventually(() => expect(client.chat(chatId).turns.at(-1)).toMatchObject({ state: 'stopped', stoppedBy: 'user' }));
  await looks();
  expect([turns.length, commits(), written(), rounds(client, chatId)[0]!.state]).toEqual([1, 1, [], 'stopped']);
});

test('it is named before its project goes, stops with that, and does not begin again when that comes back', async () => {
  const { client, chatId } = await watched();
  const { projectId } = client.chat(chatId).chat;
  expect(await client.ask('lookAtProject', { projectId })).toEqual({ goesOn: ['Pull request 7 is watched. That stops. On GitHub it stays as it is.'], stops: true });
  await client.ask('removeProject', { projectId });
  await client.ask('restoreProject', { projectId });
  thread('Do it.');
  await looks();
  expect(turns).toEqual([]);
  expect((await client.watch(plugin, 'watches', {})).at(-1)!.watches).toMatchObject([{ chatId, state: 'ended' }]);
});

test.each([['chat', false], ['chat', true], ['project', false], ['project', true]] as const)('its %s is removed when the push is there and the answers are not: they come, and then it ends (engine starts again: %s)', async (what, isCut) => {
  const { client, chatId } = await watched();
  github.fail(/replies/, 'away', 1000);
  const { comments } = thread('Do it.');
  await eventually(() => expect(github.faults[0]!.times).toBeLessThan(1000));
  expect([commits(), comments.length]).toEqual([2, 1]);
  if (what === 'chat') await client.ask('removeChat', { chatId });
  else await client.ask('removeProject', { projectId: client.chat(chatId).chat.projectId });
  thread('And this.'); // Nothing new begins.
  if (isCut) {
    stop();
    await run();
  }
  github.faults.length = 0;
  await eventually(() => expect(pull.threads![0]!.resolved).toBe(true));
  const now = isCut ? await online() : client;
  await eventually(async () => expect((await now.watch(plugin, 'watches', {})).at(-1)!.watches).toMatchObject([{ chatId, state: 'ended' }]));
  await looks();
  expect([turns.length, commits(), comments.length, pull.threads![1]!.comments.length]).toEqual([1, 2, 2, 1]);
});

test('merging it ends the watch, and turning it off stops the agent at once', async () => {
  const { client, chatId } = await watched();
  let isStopped = false;
  works(({ signal }) => new Promise<void>((done) => signal.addEventListener('abort', () => done(void (isStopped = true)))));
  thread('Do it.');
  await eventually(() => expect(turns).toHaveLength(1));
  await client.call(plugin, 'endWatch', { url: 'https://github.com/garden/greenhouse/pull/7' });
  await eventually(() => expect(isStopped).toBe(true));
  await looks();
  expect([commits(), written(), rounds(client, chatId)[0]!.state]).toEqual([1, [], 'stopped']);
  expect(await refusal(client.ask('sendMessage', { chatId, text: 'Go on', messageId: 'm2' }))).toContain('by itself');

  const { chatId: next } = await watched();
  works(fixes);
  pull.state = 'MERGED';
  thread('Too late.');
  await looks();
  expect(turns).toHaveLength(1);
  expect(rounds(client, next)).toEqual([]);
});

test('one that is merged while the agent works gets no push and no answer', async () => {
  const { client, chatId } = await watched();
  works(async (input) => {
    pull.state = 'MERGED';
    await fixes(input, undefined as never);
  });
  thread('Make it better.');
  await eventually(() => expect(rounds(client, chatId)[0]).toMatchObject({ state: 'stopped' }));
  await looks();
  expect([turns.length, commits(), written()]).toEqual([1, 1, []]);
});

test('another account, a pull request of someone else, and an agent that cannot be held do nothing', async () => {
  pull.author = 'noor';
  expect(await refusal(watched())).toContain('Only your own');
  pull.author = 'sam';
  expect(await refusal(watched({ agentId: 'antigravity' }))).toContain('sandbox');
  await watched();
  github.me = 'work-account';
  thread('Do it.');
  await looks();
  expect(turns).toEqual([]);
});
