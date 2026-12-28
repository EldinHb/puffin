import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { rescue } from '../src/engine/rescue.ts';
import type { Store } from '../src/engine/store.ts';
import { Teams } from '../src/engine/teams.ts';
import { progressOf, repositoriesOf, taskStatus, teamAsks, workerOf, type AgentMessage, type Chat, type ResultItem, type Task, type TeamItem } from '../src/protocol/index.ts';
import { eventually, firstOf, folder, naming, online, openTrusted, start, startChat, stop, TestClient, until } from './engine-client.ts';

// A whole team, played by the fake agents and the scripted copies.

const cardOf = (client: TestClient, id: string) => client.chat(id).items.find((item): item is TeamItem => item.kind === 'team')!;
const resultOf = (client: TestClient, id: string) => client.chat(id).items.findLast((item): item is ResultItem => item.kind === 'result');
const taskOf = (client: TestClient, id: string, title: string): Task => client.chat(id).team!.tasks.find((one) => one.title === title)!;
const says = (client: TestClient, id: string, title: string) => {
  const { column, text } = taskStatus(client.chat(id), taskOf(client, id, title));
  return `${column}: ${text}`;
};
const teamOf = (client: TestClient, id: string) => client.chat(id).chat.team;
const isDone = (client: TestClient, id: string) => eventually(() => expect(teamOf(client, id)?.state).toBe('done'));
const running = (client: TestClient, id: string) => client.chat(id).team!.workers.filter(({ turns }) => turns.at(-1)?.state === 'working');

/** A yes with everything as it was proposed. */
const yes = (card: TeamItem, more: object = {}) => ({
  ...naming(card),
  answer: { workers: card.workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId })), mode: card.mode, withReview: true, ...more },
  text: null,
});

async function propose(client: TestClient, text: string) {
  const id = await startChat(client, text);
  await until(client, id, 'Proposes a team');
  return { id, card: cardOf(client, id) };
}

async function begin(client: TestClient, text: string, more?: object) {
  const { id, card } = await propose(client, text);
  await client.ask('answerTeam', yes(card, more));
  return id;
}

const messagesOf = async (client: TestClient, id: string) => {
  await client.ask('loadMessages', { chatId: id });
  await eventually(() => expect(client.chat(id).team!.messages).not.toBeNull());
  return client.chat(id).team!.messages!;
};

test('a file that the lead names in a task goes to its worker, and to who reviews that task', async () => {
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const { file } = await client.ask('addFile', { file: { name: 'logo.txt', data: Buffer.from('Logo').toString('base64') } });
  const { chatId: id } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'Share a garden, with a team', files: [file.id] });
  await until(client, id, 'Proposes a team');
  const card = cardOf(client, id);
  expect(card.tasks.map(({ files }) => files)).toEqual([[file], undefined, undefined]);
  await client.ask('answerTeam', yes(card));
  await isDone(client, id);
  expect(taskOf(client, id, 'Make the links').files).toEqual([file]);
  const all = `${folder}-files`;
  const [backend, frontend, reviewer] = client.chat(id).team!.workers.map(({ chat }) => chat.id);
  const [copy] = readdirSync(join(all, backend!));
  expect(readFileSync(join(all, backend!, copy!, 'logo.txt'), 'utf8')).toBe('Logo');
  expect([frontend!, reviewer!].map((one) => (existsSync(join(all, one)) ? readdirSync(join(all, one)).length : 0))).toEqual([0, 1]);
});

test('a message during a turn waits until its file is there, and so do those after it', () => {
  const messages = ['One', 'Two, with a file', 'Three'].map((text, number) => ({ id: text, number, text, from: null, to: ['w'], waitingFor: ['w'], kind: 'message', taskId: null, needsAnswer: false }) as unknown as AgentMessage);
  const store = {
    messages: () => messages,
    putMessage: (one: AgentMessage) => void (messages[one.number] = one),
    write: (what: () => void) => what(),
  } as unknown as Store;
  const teams = new Teams(store, {} as never, {} as never);
  const chat = { id: 'w', lead: { chatId: 'lead' } } as Chat;
  expect(teams.take(chat, (text) => !text.includes('file'))).toEqual(['Puffin says: One']);
  expect(teams.take(chat, () => true)).toEqual(['Puffin says: Two, with a file', 'Puffin says: Three']);
  expect(teams.take(chat, () => true)).toEqual([]);
});

test('a file that Puffin cannot copy for a worker: the user and the lead hear it once, and the team goes on', async () => {
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const { file } = await client.ask('addFile', { file: { name: 'logo.txt', data: Buffer.from('Logo').toString('base64') } });
  const { chatId: id } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'Share a garden, with a team', files: [file.id] });
  await until(client, id, 'Proposes a team');
  rmSync(join(`${folder}-files`, id, file.id), { recursive: true });
  await client.ask('answerTeam', { ...yes(cardOf(client, id)), answer: { ...yes(cardOf(client, id)).answer, withReview: false } });
  await isDone(client, id);
  const steps = client.chat(id).items.flatMap((item) => (item.kind === 'step' && item.title.startsWith('Could not give') ? [[item.title, item.state]] : []));
  expect(steps).toEqual([['Could not give logo.txt to “Backend”', 'failed']]);
  const [backend] = client.chat(id).team!.workers;
  const told = (await messagesOf(client, id)).filter(({ text }) => text.includes('could not copy the file'));
  expect(told.map(({ from, to, text }) => [from, to, text])).toEqual([[null, [id], 'Puffin could not copy the file “logo.txt” for “Backend”, who works without it. The user knows. Tell “Backend” in words what is in it, if that helps.']]);
  expect(backend!.items.some((item) => item.kind === 'text' && item.text.includes('logo.txt'))).toBe(true);
});

test('a team starts after a yes, and its work becomes one result', async () => {
  const client = await online();
  const { id, card } = await propose(client, 'Share a garden, with a team');
  expect(client.chat(id).team).toBeUndefined();
  expect(card.workers).toMatchObject([
    { name: 'Backend', specialistId: 'backend', agentId: 'fake', modelId: 'fake-small', isReviewer: false },
    { name: 'Frontend', specialistId: 'frontend', agentId: 'fake', isReviewer: false },
    { name: 'Reviewer', specialistId: 'reviewer', agentId: 'codex', isReviewer: true }, // Of a vendor that made none of it.
  ]);
  expect(card).toMatchObject({ mode: 'edits', suggestedLimit: 10 });

  await client.ask('answerTeam', yes(card));
  await isDone(client, id);
  await until(client, id, 'Ready to accept');
  expect(resultOf(client, id)!.repositories[0]!.files.map(({ path }) => path).sort()).toEqual(['src/connect-the-two.ts', 'src/draw-the-button.ts', 'src/make-the-links.ts']);
  expect(client.texts(id).at(-1)).toContain('Every garden has a button');
  expect(says(client, id, 'Make the links')).toBe('finish: Ready to accept');
  expect(progressOf(client.chat(id))).toEqual({ done: 4, all: 4 });

  // Workers are in no list, and have no result.
  expect([...client.state.chats.keys()]).toEqual([id]);
  const fresh = await online(new TestClient());
  expect([...fresh.state.chats.keys()]).toEqual([id]);
  expect(fresh.chat(id).team).toMatchObject({ workers: [{}, {}, {}], tasks: [{}, {}, {}, {}], messages: null });
  for (const { items } of client.chat(id).team!.workers) expect(items.some(({ kind }) => kind === 'result')).toBe(false);
  // The other two were done before the one that waits for them.
  const [links, button, both] = ['Make the links', 'Draw the button', 'Connect the two'].map((title) => taskOf(client, id, title)) as [Task, Task, Task];
  expect(both.startedAt!).toBeGreaterThanOrEqual(Math.max(links.takenInAt!, button.takenInAt!));

  const { repositoryId, files } = links.changes[0]!;
  expect((await client.ask('loadTaskDiff', { taskId: links.id, repositoryId, path: files[0]!.path })).after).toContain('linkTo');
  await expect(client.ask('loadTaskDiff', { taskId: links.id, repositoryId, path: '.env' })).rejects.toThrow('not in this task');

  await client.ask('acceptResult', { ...naming(resultOf(client, id)!) });
  expect(says(client, id, 'Make the links')).toBe('finish: Accepted');
});

test('a no starts nothing, and the agent hears why', async () => {
  const client = await online();
  const { id, card } = await propose(client, 'Share a garden, with a team');
  await client.ask('answerTeam', { ...naming(card), answer: null, text: 'Too much for this' });
  await eventually(() => expect(client.texts(id).at(-1)).toContain('I keep in mind what you said'));
  expect(cardOf(client, id).answer).toEqual({ isStarted: false, text: 'Too much for this' });
  expect(teamOf(client, id)).toBeUndefined();
});

test('one specialist after another of the same kind is refused, and nobody is asked', async () => {
  const client = await online();
  const id = await startChat(client, 'Share a garden, with a team in a chain');
  await eventually(() => expect(client.texts(id).at(-1)).toContain('Frontend would do all of this, one task after the other'));
  expect(cardOf(client, id)).toBeUndefined();
});

test('a yes has to fit the card', async () => {
  const client = await online();
  const { id, card } = await propose(client, 'Share a garden, with a team');
  const { answer, ...ask } = yes(card);
  await expect(client.ask('answerTeam', { ...ask, answer: { ...answer, workers: answer.workers.slice(1) } })).rejects.toThrow('Choose one agent for Backend');
  await expect(client.ask('answerTeam', { ...ask, answer: { ...answer, workers: answer.workers.map((one) => ({ ...one, modelId: 'nothing' })) } })).rejects.toThrow('does not have this model');
  expect((await client.request('answerTeam', { ...ask, answer: { ...answer, mode: 'full' as never } })).ok).toBe(false);
  expect(cardOf(client, id).state).toBe('open');
});

test('without the review there is no reviewer', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team', { withReview: false });
  await isDone(client, id);
  expect(client.chat(id).team!.workers.map(({ chat }) => chat.title)).toEqual(['Backend', 'Frontend']);
  expect(client.chat(id).team!.tasks.some(({ isReview }) => isReview)).toBe(false);
});

test('an approval of a worker is with the chat of the lead, and others go on meanwhile', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: approval');
  await until(client, id, 'Asks for approval');
  const [ask] = teamAsks(client.chat(id));
  expect(workerOf(client.chat(id), ask!)?.title).toBe('Backend');
  expect(says(client, id, 'Make the links')).toBe('build: Asks for approval');
  await eventually(() => expect(taskOf(client, id, 'Draw the button').takenInAt).not.toBeNull());
  await client.ask('answerApproval', { ...naming(ask!), allowed: true });
  await isDone(client, id);
});

test('a question goes to the lead and not to the user', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: asks the lead');
  await isDone(client, id);
  expect(client.chat(id).items.some(({ kind }) => kind === 'question')).toBe(false);
  expect(client.chat(id).team!.workers.flatMap(({ items }) => items).some(({ kind }) => kind === 'question')).toBe(false);
  const [question, answer] = await messagesOf(client, id);
  expect(question).toMatchObject({ kind: 'question', to: [id], waitingFor: [], text: 'How long does a link work?' });
  expect(answer).toMatchObject({ from: id, to: [question!.from], waitingFor: [] });
  // The user can see that these turns were not theirs.
  expect(client.chat(id).turns.map(({ startedBy }) => startedBy)).toEqual([undefined, 'team', 'team']);
});

test('what only the user knows, the lead asks', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: asks the user');
  await until(client, id, 'Has a question');
  const question = client.chat(id).items.findLast(({ kind }) => kind === 'question')!;
  await client.ask('answerQuestion', { ...naming(question), choices: ['One week'], text: null });
  await isDone(client, id);
  expect((await messagesOf(client, id)).some(({ text }) => text === 'The user says: One week.')).toBe(true);
});

test('a clash, failed tests and a finding each bring a task back to its worker', async () => {
  const client = await online();
  const { id, card } = await propose(client, 'Share a garden, with a team: overlap, red tests, finding, message');
  await client.ask('updateRepository', { repositoryId: firstOf(client).id, test: 'npm test' });
  const seen = new Set<string>();
  const links = () => client.state.chats.get(id)?.team?.tasks.find(({ title }) => title === 'Make the links');
  await client.ask('answerTeam', yes(card));
  await eventually(() => {
    for (const { type, ...message } of client.messages) if (type === 'change' && 'change' in message && message.change.type === 'task' && message.change.task.id === links()?.id) seen.add(JSON.stringify([message.change.task.check?.state, message.change.task.check?.clashes.length, message.change.task.check?.tests[0]?.state]));
    expect(teamOf(client, id)?.state).toBe('done');
  });
  expect([...seen]).toContain('["returned",1,null]');
  expect([...seen]).toContain('["returned",0,"failed"]');
  expect(links()).toMatchObject({ check: { state: 'passed', tests: [{ state: 'passed' }] }, findings: [{ round: 1, isSolved: true }], question: null });
  expect(links()!.reviewedAt).not.toBeNull();
  const finding = (await messagesOf(client, id)).find(({ kind }) => kind === 'finding');
  expect(finding).toMatchObject({ to: [links()!.workerId], text: '- A link of a garden that was removed still works.' });
});

test('who forgets to hand in is told once, and then the lead decides', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: forgets');
  await isDone(client, id);
  const texts = (await messagesOf(client, id)).map(({ text }) => text);
  expect(texts.filter((text) => text.startsWith('You did not hand in'))).toHaveLength(1);
  expect(texts.some((text) => text.includes('twice without handing in'))).toBe(true);
});

test('when the turn of a worker fails, the lead lets it try again', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: breaks');
  await isDone(client, id);
  expect((await messagesOf(client, id)).some(({ text }) => text.startsWith('The turn of Backend failed'))).toBe(true);
});

test('a team that waits because an agent is at its limit says so, and until when', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: uses up the limit');
  await eventually(() => expect(client.status(id)).toMatch(/^Waits until .*\d\d:\d\d, Fake agent is at its limit$/));
  expect(teamOf(client, id)).toMatchObject({ state: 'working', problem: null });
  expect((await messagesOf(client, id)).find(({ text }) => text.startsWith('Backend waits'))!).toMatchObject({ needsAnswer: false, text: expect.stringContaining('goes on by itself when that is over') as string });
});

test('Stop stops everyone, Continue goes on, and the chat can do nothing else meanwhile', async () => {
  stop();
  await start(5);
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: slow');
  await eventually(() => expect(running(client, id)).toHaveLength(2));
  await until(client, id, 'The team is working');
  const worker = client.chat(id).team!.workers[0]!.chat;
  await expect(client.ask('sendMessage', { chatId: worker.id, text: 'Hello' })).rejects.toThrow('only your agent speaks with you');
  await expect(client.ask('rewind', { chatId: id, turnId: client.chat(id).turns[0]!.id })).rejects.toThrow('still working');

  await eventually(() => expect(taskOf(client, id, 'Draw the button').takenInAt).not.toBeNull());
  await client.ask('stopTurn', { chatId: id });
  await eventually(() => expect(running(client, id)).toHaveLength(0));
  expect(says(client, id, 'Make the links')).toBe('build: Stopped');
  // What is together by now can be accepted, or the team goes on.
  await eventually(() => expect(resultOf(client, id)?.repositories[0]?.files).toHaveLength(1));
  await until(client, id, 'Stopped');

  await client.ask('continueChat', { chatId: id });
  await isDone(client, id);
  await eventually(() => expect(resultOf(client, id)!.repositories[0]!.files).toHaveLength(3));
});

test('a result that is accepted after Stop ends the team', async () => {
  stop();
  await start(5);
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: slow');
  await eventually(() => expect(taskOf(client, id, 'Draw the button').takenInAt).not.toBeNull());
  await client.ask('stopTurn', { chatId: id });
  await eventually(() => expect(resultOf(client, id)?.state).toBe('open'));
  await client.ask('acceptResult', { ...naming(resultOf(client, id)!) });
  expect(teamOf(client, id)?.state).toBe('done');
  expect(client.chat(id).team!.tasks.map(({ title }) => title)).toEqual(['Draw the button']);
  // An accepted result keeps saying what it does not have.
  expect(resultOf(client, id)).toMatchObject({ state: 'accepted', missing: ['Make the links', 'Connect the two'] });
  expect(Date.now() - resultOf(client, id)!.acceptedAt!).toBeLessThan(60_000);
});

test('one worker can be stopped and go on, and the lead hears it', async () => {
  stop();
  await start(5);
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: slow');
  await eventually(() => expect(running(client, id)).toHaveLength(2));
  const worker = client.chat(id).team!.workers[0]!.chat.id;
  await client.ask('stopTurn', { chatId: worker });
  await eventually(() => expect(says(client, id, 'Make the links')).toBe('build: Stopped'));
  await eventually(() => expect(taskOf(client, id, 'Draw the button').takenInAt).not.toBeNull());
  await eventually(() => expect(teamOf(client, id)).toMatchObject({ state: 'stopped', problem: null }));
  await client.ask('continueChat', { chatId: id });
  await isDone(client, id);
  expect((await messagesOf(client, id)).some(({ text }) => text === 'The user stopped Backend.')).toBe(true);
});

test('one limit counts for everyone, and more of it lets the team go on', async () => {
  const client = await online();
  const { id, card } = await propose(client, 'Share a garden, with a team');
  // The number that the user chose is the one of the chat, with what it used before in it.
  const used = client.chat(id).turns.at(-1)!.usage?.dollars ?? client.chat(id).chat.used?.dollars ?? 0;
  expect(used).toBeGreaterThan(0);
  expect(await client.request('answerTeam', yes(card, { limit: used / 2 }))).toMatchObject({ ok: false, problem: { fix: 'Choose a higher limit.' } });
  const limit = used + 0.02;
  // With models that have a price.
  const answer = yes(card, { limit });
  answer.answer.workers = answer.answer.workers.map((one) => ({ ...one, agentId: 'fake', modelId: 'fake-large', effortId: null }));
  await client.ask('answerTeam', answer);
  expect(client.chat(id).chat.limit).toBe(limit);
  await until(client, id, 'Stopped at its limit');
  expect(teamOf(client, id)?.state).toBe('stopped');
  await eventually(() => expect(running(client, id)).toHaveLength(0));
  const limits = client.chat(id).items.filter(({ kind }) => kind === 'limit');
  expect(limits).toHaveLength(1);
  await client.ask('answerLimit', { ...naming(limits[0]!), limit: 'none' });
  await isDone(client, id);
});

test('after a crash nothing goes on by itself, and Continue finishes it', async () => {
  stop();
  await start(5);
  const before = await online();
  const id = await begin(before, 'Share a garden, with a team: slow');
  await eventually(() => expect(running(before, id)).toHaveLength(2));
  stop();
  await start();
  const client = await online(new TestClient());
  expect(teamOf(client, id)?.state).toBe('stopped');
  expect(running(client, id)).toHaveLength(0);
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  await client.ask('continueChat', { chatId: id });
  await isDone(client, id);
  expect(client.chat(id).team!.tasks.every(({ takenInAt }) => takenInAt !== null)).toBe(true);
});

/** A chat of which the team lost a part of its tasks with a damaged database. */
async function broken() {
  stop();
  await start(5);
  const before = await online();
  const id = await begin(before, 'Share a garden, with a team: slow');
  await eventually(() => expect(taskOf(before, id, 'Draw the button').takenInAt).not.toBeNull());
  await before.ask('stopTurn', { chatId: id });
  await eventually(() => expect(resultOf(before, id)?.state).toBe('open'));
  stop();
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  // With only what is taken in, everything would seem to be done.
  db.exec(`delete from task where body ->> 'takenInAt' is null; delete from change`);
  db.close();
  expect(rescue(folder)).toMatchObject({ chats: 1, isComplete: false });
  await start();
  const client = await online(new TestClient());
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  expect(teamOf(client, id)).toMatchObject({ state: 'stopped', problem: { message: expect.stringContaining('a part of this team could not be read') as unknown } });
  return { client, id };
}

test('a team that lost a part of its tasks with a damaged database never goes on and is never done by itself', async () => {
  const { client, id } = await broken();
  await expect(client.ask('continueChat', { chatId: id })).rejects.toThrow('already finished');
  // That is what the user decides.
  await client.ask('acceptResult', { ...naming(resultOf(client, id)!) });
  expect(teamOf(client, id)?.state).toBe('done');
  expect(resultOf(client, id)).toMatchObject({ state: 'accepted', missing: ['what was lost with the damaged database'] });
});

test('a new team can take over from one that lost a part, and without it the old one says again where its work is', async () => {
  const { client, id } = await broken();
  const { problem } = teamOf(client, id)!;
  const count = client.chat(id).turns.length;
  await send(client, id, 'Now with a team again');
  await until(client, id, 'Proposes a team');
  const card = client.chat(id).items.findLast((item): item is TeamItem => item.kind === 'team')!;
  expect(card.isMore).toBeFalsy();
  await client.ask('answerTeam', yes(card));
  await isDone(client, id);
  await until(client, id, 'Ready to accept');
  await rewind(client, id, count);
  expect(teamOf(client, id)).toMatchObject({ state: 'stopped', problem });
  await expect(client.ask('continueChat', { chatId: id })).rejects.toThrow('already finished');
});

test('a crash does not end a team because an earlier result was accepted', async () => {
  stop();
  await start(5);
  const before = await online();
  const id = await startChat(before, 'A job');
  await until(before, id, 'Ready to accept');
  await before.ask('acceptResult', { ...naming(resultOf(before, id)!) });
  await before.ask('sendMessage', { chatId: id, text: 'Share a garden, with a team: slow' });
  await until(before, id, 'Proposes a team');
  await before.ask('answerTeam', yes(cardOf(before, id)));
  await eventually(() => expect(running(before, id)).toHaveLength(2));
  stop();
  await start();
  const client = await online(new TestClient());
  expect(teamOf(client, id)?.state).toBe('stopped');
  expect(resultOf(client, id)).not.toHaveProperty('missing');
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  await client.ask('continueChat', { chatId: id });
  await isDone(client, id);
});

test('a chat that is removed takes its team along, and comes back with it', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team');
  await isDone(client, id);
  await until(client, id, 'Ready to accept');
  await client.ask('removeChat', { chatId: id });
  expect((await online(new TestClient())).state.chats.size).toBe(0);
  await client.ask('restoreChat', { chatId: id });
  expect(client.chat(id).team).toMatchObject({ workers: [{}, {}, {}], tasks: [{}, {}, {}, {}] });
  expect(repositoriesOf(client.state, client.chat(id).chat)).toHaveLength(1);
});

const titles = (client: TestClient, id: string) => client.chat(id).team?.tasks.map(({ title }) => title);
const rewind = (client: TestClient, id: string, turn: number) => client.ask('rewind', { chatId: id, turnId: client.chat(id).turns[turn]!.id });
const send = async (client: TestClient, id: string, text: string) => {
  const { length } = client.chat(id).turns;
  await client.ask('sendMessage', { chatId: id, text });
  await eventually(() => expect(client.chat(id).turns.length).toBeGreaterThan(length));
};

test('a rewind to before the plan takes a team that is done away as a whole, and its undo brings it back', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team');
  await isDone(client, id);
  await until(client, id, 'Ready to accept');
  const messages = await messagesOf(client, id);
  const [team, tasks, result] = [teamOf(client, id), client.chat(id).team!.tasks, resultOf(client, id)];
  await rewind(client, id, 0);
  const isGone = (one: TestClient) => {
    expect(teamOf(one, id)).toBeUndefined();
    expect(titles(one, id) ?? []).toEqual([]);
    expect(resultOf(one, id)).toBeUndefined();
  };
  isGone(client);
  expect(client.chat(id).team!.messages).toEqual([]);
  isGone(await online(new TestClient())); // Also for a window that comes later.
  await client.ask('undoRewind', { chatId: id });
  expect(teamOf(client, id)).toMatchObject({ itemId: team!.itemId, state: 'done', problem: null, messages: team!.messages });
  expect(client.chat(id).team!.tasks).toEqual(tasks.map((one) => ({ ...one, removedAt: null })));
  expect(client.chat(id).team!.messages).toHaveLength(messages.length);
  expect(resultOf(client, id)).toMatchObject({ id: result!.id, state: 'open' });

  // What came after the team goes away without it.
  await send(client, id, 'Why is the button green?');
  await until(client, id, 'Ready to accept');
  await rewind(client, id, client.chat(id).turns.length - 1);
  expect(teamOf(client, id)?.state).toBe('done');
  expect(titles(client, id)).toHaveLength(4);
});

test('of a team that was stopped a rewind takes everything or is refused', async () => {
  stop();
  await start(5);
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: slow');
  await eventually(() => expect(taskOf(client, id, 'Draw the button').takenInAt).not.toBeNull());
  await client.ask('stopTurn', { chatId: id });
  await eventually(() => expect(running(client, id)).toHaveLength(0));
  await send(client, id, 'Why is that?');
  await eventually(() => expect(client.chat(id).turns.at(-1)!.state).toBe('done'));
  await expect(rewind(client, id, 1)).rejects.toThrow('cannot go back together to this moment');
  await rewind(client, id, 0);
  expect(teamOf(client, id)).toBeUndefined();
  await expect(client.ask('continueChat', { chatId: id })).rejects.toThrow('nothing to go on with');
  await client.ask('undoRewind', { chatId: id });
  expect(teamOf(client, id)?.state).toBe('stopped');
  // It goes on as if nothing happened.
  await client.ask('continueChat', { chatId: id });
  await isDone(client, id);
  await eventually(() => expect(resultOf(client, id)!.repositories[0]!.files).toHaveLength(3));
});

test('a rewind of the second team brings the first one back, and a new one hears nothing of what was taken away', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team');
  await isDone(client, id);
  await until(client, id, 'Ready to accept');
  const first = teamOf(client, id)!.itemId;
  const second = client.chat(id).turns.length;
  const again = async () => {
    await send(client, id, 'Now with a team again');
    await until(client, id, 'Proposes a team');
    await client.ask('answerTeam', yes(client.chat(id).items.findLast((item): item is TeamItem => item.kind === 'team')!));
    await eventually(() => expect(teamOf(client, id)?.itemId).not.toBe(first));
    expect(titles(client, id)).toHaveLength(4);
    await isDone(client, id);
    await until(client, id, 'Ready to accept');
  };
  await again();
  await rewind(client, id, second);
  expect(teamOf(client, id)).toMatchObject({ itemId: first, state: 'done' });
  expect(titles(client, id)).toHaveLength(4);
  await again();
  const lead = client.chat(id).turns.slice(second).flatMap((turn) => client.chat(id).items.filter((item) => item.turnId === turn.id && item.kind === 'text'));
  expect(lead.filter((item) => item.kind === 'text' && item.text.includes('The team is done')).length).toBeLessThanOrEqual(1);
  // Each task is there once, also after a reload.
  expect((await online(new TestClient())).chat(id).team!.tasks.map(({ number }) => number)).toHaveLength(4);
});

test('tests that fail without the task as well hold nobody back, and the team says so', async () => {
  const client = await online();
  const id = await startChat(client, 'Share a garden, with a team');
  const { repositoryId } = client.chat(id).chat.repositories[0]!;
  await client.ask('updateRepository', { repositoryId, test: 'npm run fail' });
  await until(client, id, 'Proposes a team');
  await client.ask('answerTeam', yes(cardOf(client, id)));
  await isDone(client, id);
  expect(teamOf(client, id)?.testsFailAlready).toEqual([repositoryId]);
  expect(taskOf(client, id, 'Make the links').check).toMatchObject({ state: 'passed', tests: [{ state: 'failed' }] });
  expect((await messagesOf(client, id)).some(({ text }) => text.includes('The tests failed with your work'))).toBe(false);
  expect((await messagesOf(client, id)).at(-1)!.text).toContain('fail, and they did so without the work of the team too');
});

test('turns that gave nothing are counted', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: forgets');
  await isDone(client, id);
  await eventually(() => expect(client.chat(id).team!.workers.map(({ chat }) => [chat.title, chat.lead!.turns])).toEqual([
    ['Backend', { all: 3, idle: 2 }], ['Frontend', { all: 2, idle: 0 }], ['Reviewer', { all: 1, idle: 0 }],
  ]));
});

test('a lead that could take its workers for the user does not judge by itself, and says so', async () => {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  const projectId = client.state.projects[0]?.id ?? (await openTrusted(client, folder));
  const { models, modes } = client.state.agents.find(({ id: one }) => one === 'antigravity')!;
  expect(modes.some(({ id: one }) => one === 'auto')).toBe(true);
  const { chatId: id } = await client.ask('startChat', { projectId, agentId: 'antigravity', modelId: models[0]!.id, effortId: null, modeId: 'auto', text: 'Share a garden, with a team' });
  const said = () => client.chat(id).items.filter((item) => item.kind === 'step' && item.title === 'Work in Accept edits').length;
  await until(client, id, 'Proposes a team');
  expect(said()).toBe(0);
  await client.ask('answerTeam', yes(cardOf(client, id)));
  await isDone(client, id);
  expect(said()).toBeGreaterThan(0);
  expect(client.chat(id).chat.modeId).toBe('auto');
});

test('the lead adds a task, and asks for one more worker', async () => {
  const client = await online();
  const { id, card } = await propose(client, 'Share a garden, with a team: new task, more hands');
  await client.ask('answerTeam', yes(card));
  const more = () => client.chat(id).items.findLast((item): item is TeamItem => item.kind === 'team')!;
  await eventually(() => expect(more()).toMatchObject({ isMore: true, state: 'open' }));
  await client.ask('answerTeam', yes(more()));
  await isDone(client, id);
  expect(client.chat(id).team!.tasks.map(({ title }) => title)).toEqual(['Make the links', 'Draw the button', 'Connect the two', 'Review the work', 'Explain it in the help', 'Try the texts']);
  expect(client.chat(id).team!.tasks.every(({ takenInAt }) => takenInAt !== null)).toBe(true);
});

test('a circle ends with the user', async () => {
  const client = await online();
  const id = await begin(client, 'Share a garden, with a team: circle');
  await eventually(() => expect(teamOf(client, id)).toMatchObject({ state: 'stopped', problem: { message: expect.stringContaining('goes round in circles') as unknown } }));
});
