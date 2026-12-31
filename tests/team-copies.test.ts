import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { beforeEach, expect, onTestFinished } from 'vitest';
import { inParts } from './parts.ts';
import { withFaults } from './steps.ts';
import type { Plan } from '../src/engine/agents/agent.ts';
import { withoutMarks } from '../src/engine/agents/fake-team.ts';
import { LIMITS } from '../src/engine/from-before.ts';
import { identify } from '../src/engine/leftovers.ts';
import { LONGEST } from '../src/engine/run-command.ts';
import type { Store } from '../src/engine/store.ts';
import { taskStatus, type Task, type TeamItem } from '../src/protocol/index.ts';
import { asCommand } from './as-command.ts';
import { agentThat, eventually, firstOf, folder, hire, naming, online, openTrusted, start, stop, TestClient } from './engine-client.ts';
import { accept, copiesOf, filesIn, git, gitIn, home, project, read, result, write, type Begun } from './worktree-client.ts';
import { grouped, make } from './several-client.ts';
import { wholeOf } from './whole-of.ts';

// In parts that run side by side: see parts.ts.
const { test } = inParts(6);

// The work of a team in real copies, with real git. The task of a worker is a command that it runs there.
// What comes after "THEN" it runs when the task comes back.

const run = (command: string, cwd: string, signal: AbortSignal) =>
  new Promise<string>((done) => execFile('/bin/sh', ['-c', command], { cwd, signal }, (_, stdout, stderr) => done(stdout + stderr)));

/** What the workers were told, in order. */
let heard: string[] = [];
/** What the reviewer finds, each time. */
let reviews: { task: string; text: string }[][] = [];
const teamAgent = agentThat(async (input, events) => {
  const { prompt, repositories: [{ folder }], team, signal } = input;
  const text = withoutMarks(prompt ?? '');
  if (team?.role === 'worker' && text.includes('SILENT')) {
    heard.push(text);
    return new Promise<never>((_, fail) => signal.addEventListener('abort', () => fail(new Error('Stopped.'))));
  }
  events.session('talk');
  if (team?.role === 'reviewer') {
    events.text('seen', await run('cat *.txt', folder, signal));
    team.review(reviews.shift() ?? []);
  } else if (team?.role === 'worker') {
    heard.push(text);
    const [, title, given] = /Your task: (.*?)\n\n(.*)$/s.exec(text) ?? [undefined, /your task “(.*?)”/.exec(text)?.[1]];
    if (given !== undefined) tasks.set(folder, given).set(`${folder} ${title}`, given);
    // One that comes back can be another than the last.
    else if (title !== undefined) tasks.set(folder, tasks.get(`${folder} ${title}`)!);
    const [first, then] = tasks.get(folder)!.split(' THEN ');
    if (given?.startsWith('LEAVE ')) {
      heard.push(input.about!);
      await asCommand(input, events, given.slice('LEAVE '.length));
    } else events.text('output', (await run(given === undefined ? then! : first!, folder, signal)) || 'done');
    if (tasks.get(folder)!.includes('is not needed')) team.askLead('This is not needed. What now?');
    else team.handIn('It is done.');
  } else if (/asks: This is not needed|The user writes:\s*DROP/.test(text)) {
    team!.changeTasks({ add: [], drop: ['Ones task'], give: [] });
  } else if (text.startsWith('{')) {
    events.text('answer', await team!.propose(JSON.parse(text) as Plan));
  } else if (text.includes('The user writes:')) events.text('output', (await run(text.split('The user writes:').at(-1)!, folder, signal)) || 'done');
  else if (text.startsWith('You lead a team')) events.text('told', 'It is together.');
  else events.text('output', (await run(text, folder, signal)) || 'done');
});
const tasks = new Map<string, string>();

beforeEach(async () => {
  heard = [];
  reviews = [];
  tasks.clear();
  stop();
  await start(0, teamAgent, undefined, (store) => Object.assign(copiesOf(store), { isBusy: () => false })); // Not by how busy this one is now.
});

const planOf = (work: Record<string, string> | string, after: Record<string, string[]> = {}): string => typeof work === 'string' ? work :
  JSON.stringify({ reason: 'Side by side.', userWords: 'A team side by side', tasks: Object.entries(work).map(([name, text]) => ({ title: `${name}s task`, text, worker: name, after: (after[name] ?? []).map((one) => `${one}s task`) })) });

interface Team extends Begun {
  tasks: () => Record<string, Task>;
  copy: (name: string, index?: number) => string;
}

/** Lets a team do this work, each named worker a command. */
async function together(client: TestClient, projectId: string, work: Record<string, string> | string, { after, withReview = false, before, then }: { after?: Record<string, string[]>; withReview?: boolean; before?: string; then?: () => void } = {}): Promise<Team> {
  await hire(client, typeof work === 'string' ? ['One', 'Two', 'Three', 'Four'] : Object.keys(work));
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: before ?? planOf(work, after) });
  const ended = () => eventually(() => expect(client.chat(chatId).turns.at(-1)!.state).not.toBe('working'));
  const say = async (text: string) => {
    await client.ask('sendMessage', { chatId, text });
    await ended();
  };
  if (before !== undefined) {
    await ended();
    then?.();
    await client.ask('sendMessage', { chatId, text: planOf(work, after) });
  }
  const card = () => client.chat(chatId).items.findLast((item): item is TeamItem => item.kind === 'team');
  await eventually(() => expect(card()?.state).toBe('open'));
  const { workers, mode } = card()!;
  await client.ask('answerTeam', { ...naming(card()!), answer: { workers: workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId })), mode, withReview }, text: null });
  const team = () => client.chat(chatId).team!;
  return {
    client, chatId, say,
    tasks: () => Object.fromEntries(team().tasks.map((task) => [team().workers.find(({ chat }) => chat.id === task.workerId)!.chat.title, task])),
    copy: (name, index = 0) => (name === 'Lead' ? client.chat(chatId).chat : (team().workers.find(({ chat }) => chat.title === name)!.chat)).repositories[index]!.worktree!.folder,
  };
}
const isDone = ({ client, chatId }: Team) =>
  eventually(() => {
    expect(client.chat(chatId).chat.team).toMatchObject({ state: 'done' });
    expect(client.chat(chatId).turns.at(-1)!.state).toBe('done');
  }, 280_000); // Many turns, on a computer that can be busy.

/** For a command that has to wait: what it does until the test lets it go on. Time alone says nothing about who is first on a busy computer. */
const gate = () => {
  const file = join(home, 'go');
  return { closed: `while [ ! -e '${file}' ]; do sleep 0.1; done`, open: () => writeFileSync(file, '') };
};
const comesIn = (team: Team, name: string) => eventually(() => expect(team.tasks()[name]!.takenInAt).not.toBeNull(), 100_000);

async function openProject(settings: { test?: string; setup?: string; copies?: string[] } = {}) {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, project);
  if (Object.keys(settings).length) await client.ask('updateRepository', { repositoryId: firstOf(client, projectId).id, ...settings });
  return { client, projectId };
}

test('two workers in their own copies make one result, on top of what the chat had, and nothing of the user changes', async () => {
  const { client, projectId } = await openProject();
  const before = wholeOf(project);
  const team = await together(client, projectId, {
    One: 'echo one > one.txt; echo changed >> a.txt; git mv b.txt moved.txt; ls',
    Two: 'echo two > two.txt; rm -f nothing',
    Three: 'cat lead.txt one.txt two.txt moved.txt > three.txt',
  }, { after: { Three: ['One', 'Two'] }, before: 'echo lead > lead.txt', withReview: true });
  await isDone(team);
  expect(wholeOf(project)).toEqual(before);
  expect(filesIn(team)).toEqual(['changed a.txt', 'deleted b.txt', 'added lead.txt', 'added moved.txt', 'added one.txt', 'added three.txt', 'added two.txt']);
  expect(read('three.txt', team.copy('Lead'))).toBe('lead\none\ntwo\nb\n');
  // Each task has only what its own worker did.
  const { One, Two, Three } = team.tasks();
  expect(One!.changes[0]!.files.map(({ path }) => path)).toEqual(expect.arrayContaining(['a.txt', 'moved.txt', 'one.txt']));
  expect(One!.changes[0]!.files.some(({ path }) => path === 'lead.txt' || path === 'two.txt')).toBe(false);
  expect(Two!.changes[0]!.files).toEqual([expect.objectContaining({ path: 'two.txt', change: 'added' })]);
  expect(Three!.changes[0]!.files.map(({ path }) => path)).toEqual(['three.txt']);
  const { repositoryId } = One!.changes[0]!;
  expect(await client.ask('loadTaskDiff', { taskId: One!.id, repositoryId, path: 'one.txt' })).toMatchObject({ before: null, after: 'one\n' });
  // The reviewer saw all of it.
  const reviewer = client.chat(team.chatId).team!.workers.find(({ chat }) => chat.title === 'Reviewer')!;
  expect(reviewer.items.some((item) => item.kind === 'text' && item.text.includes('lead\none\ntwo'))).toBe(true);

  expect(await accept(team)).toMatchObject({ ok: true });
  expect([read('three.txt'), git('log', '--format=%s').split('\n').length]).toEqual(['lead\none\ntwo\nb\n', 2]);
});

test('a question after a finished team leaves its result as it is, to be accepted', async () => {
  const { client, projectId } = await openProject();
  const team = await together(client, projectId, { One: 'echo one > one.txt', Two: 'echo two > two.txt' });
  await isDone(team);
  await eventually(() => expect(result(team).state).toBe('open'));
  const before = result(team);
  await team.say('true');
  expect(result(team)).toEqual(before);
  expect(await accept(team)).toMatchObject({ ok: true });
  expect([read('one.txt'), read('two.txt')]).toEqual(['one\n', 'two\n']);
});

test('what clashes comes back to the one who was later, with markers, and is not taken in with them', async () => {
  const { client, projectId } = await openProject();
  const { closed, open } = gate();
  const team = await together(client, projectId, {
    First: 'echo first > a.txt',
    Later: `${closed}; echo later > a.txt THEN cat a.txt; printf "first\\nlater\\n" > a.txt`,
  });
  await comesIn(team, 'First');
  open();
  await isDone(team);
  // The last turns of the lead begin with what its workers say. That is not what the commit is called.
  expect(client.chat(team.chatId).turns.at(-1)!.startedBy).toBe('team');
  expect(result(team).repositories[0]!.message).toBe('{"reason":"Side by side.","userWords":"A team side by');
  const later = heard.filter((text) => text.includes('You are Later'));
  expect(later).toHaveLength(2);
  expect(later[1]).toContain('Others changed the same lines meanwhile');
  expect(later[1]).toContain('a.txt');
  const worker = client.chat(team.chatId).team!.workers.find(({ chat }) => chat.title === 'Later')!;
  expect(worker.items.some((item) => item.kind === 'text' && item.text.includes('<<<<<<<') && item.text.includes('first'))).toBe(true);
  expect(read('a.txt', team.copy('Lead'))).toBe('first\nlater\n');
  expect(await accept(team)).toMatchObject({ ok: true });
  expect(read('a.txt')).toBe('first\nlater\n');
});

test('each task is tested with what is there already, and what the tests leave behind is not taken in', async () => {
  const { client, projectId } = await openProject({ test: 'echo x > left-behind.txt; test ! -e one.txt || test ! -e two.txt || test -e both.txt', setup: 'echo set > set-up.txt; echo set >> a.txt' });
  const { closed, open } = gate();
  const team = await together(client, projectId, {
    One: 'cat set-up.txt; echo one > one.txt',
    Two: `${closed}; echo two > two.txt THEN echo both > both.txt`,
  });
  await comesIn(team, 'One');
  open();
  await isDone(team);
  // Each alone passes; together they do not.
  expect(heard.filter((text) => text.includes('The tests failed with your work and that of the others together'))).toHaveLength(1);
  expect(team.tasks().One!.check).toMatchObject({ state: 'passed', tests: [{ state: 'passed' }] });
  // Neither the setup nor the tests are work of the team.
  await eventually(() => expect(result(team).repositories[0]!.tests?.state).not.toBe('running'));
  expect(filesIn(team)).toEqual(['added both.txt', 'added one.txt', 'added two.txt']);
});

test('several repositories come together, and what the lead or its user changed meanwhile stays', async () => {
  const { client, projectId } = await openProject();
  const shop = make('shop');
  const { id: shopId } = firstOf(client, await openTrusted(client, shop));
  await client.ask('updateProject', { projectId, repositories: [{ repositoryId: firstOf(client, projectId).id, access: 'change' }, { repositoryId: shopId, access: 'change' }] });
  const before = [project, shop].map(wholeOf);
  const { closed, open } = gate();
  const team = await together(client, projectId, {
    One: 'echo one > ../shop/one.txt; echo one >> b.txt',
    Two: `${closed}; echo two > ../shop/two.txt`,
  }, { before: 'true' });
  // By hand in the copy of the lead, while the others work.
  await comesIn(team, 'One');
  write('by-hand.txt', 'mine\n', team.copy('Lead'));
  open();
  await isDone(team);
  expect([project, shop].map(wholeOf)).toEqual(before);
  expect(grouped(team)).toEqual({ garden: ['changed b.txt', 'added by-hand.txt'], shop: ['added one.txt', 'added two.txt'] });
  // It is not work of the second.
  expect(team.tasks().Two!.changes.flatMap(({ files }) => files.map(({ path }) => path))).toEqual(['two.txt']);
  expect(await accept(team)).toMatchObject({ ok: true });
  expect(gitIn(shop, 'show', '--stat', '--format=%s', 'main')).toContain('two.txt');
});

const turnWithPlan = ({ client, chatId }: Team) => client.chat(chatId).turns.find((turn) => client.chat(chatId).items.some((item) => item.turnId === turn.id && item.kind === 'team'))!;

test('a rewind to before the plan gives the lead the files of that moment, and its undo all of the work', async () => {
  const { client, projectId } = await openProject();
  const before = wholeOf(project);
  const team = await together(client, projectId, { One: 'echo one > one.txt', Two: 'echo two >> a.txt' }, { before: 'echo lead > lead.txt' });
  await isDone(team);
  const files = filesIn(team);
  await client.ask('rewind', { chatId: team.chatId, turnId: turnWithPlan(team).id });
  expect(filesIn(team)).toEqual(['added lead.txt']);
  expect(existsSync(`${team.copy('Lead')}/one.txt`)).toBe(false);
  expect(client.chat(team.chatId).chat.team).toBeUndefined();
  await client.ask('undoRewind', { chatId: team.chatId });
  expect(filesIn(team)).toEqual(files);
  expect(read('one.txt', team.copy('Lead'))).toBe('one\n');
  await client.ask('rewind', { chatId: team.chatId, turnId: turnWithPlan(team).id });

  // Another team begins with what is there now, and not with what was taken away.
  await hire(client, ['Three', 'Four']);
  await client.ask('sendMessage', { chatId: team.chatId, text: planOf({ Three: 'ls > seen.txt', Four: 'echo four > four.txt' }) });
  const card = () => client.chat(team.chatId).items.findLast((item): item is TeamItem => item.kind === 'team' && item.state === 'open')!;
  await eventually(() => expect(card()).toBeDefined());
  await client.ask('answerTeam', { ...naming(card()), answer: { workers: card().workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId })), mode: card().mode, withReview: false }, text: null });
  await eventually(() => expect(client.chat(team.chatId).chat.team).toBeDefined());
  await isDone(team);
  expect(filesIn(team)).toEqual(['added four.txt', 'added lead.txt', 'added seen.txt']);
  expect(read('seen.txt', team.copy('Lead'))).not.toContain('one.txt');
  expect(wholeOf(project)).toEqual(before);
}, 200_000);

test('tests that fail without a task as well do not send it back, and what they did is gone after it', async () => {
  // They fail from the start, and leave something behind each time.
  const { client, projectId } = await openProject({ test: 'ls > seen-by-tests.txt; echo x >> a.txt; echo it does not work; false' });
  const team = await together(client, projectId, { One: 'echo one > one.txt', Two: 'echo two > two.txt' });
  await isDone(team);
  expect(heard.filter((text) => text.includes('The tests failed'))).toEqual([]);
  expect(client.chat(team.chatId).chat.team!.testsFailAlready).toEqual([firstOf(client, projectId).id]);
  expect(filesIn(team)).toEqual(['added one.txt', 'added two.txt']);
});

test('the copies of workers go when the result is accepted, and what they did can still be seen', async () => {
  const { client, projectId } = await openProject();
  const team = await together(client, projectId, { One: 'echo one > one.txt', Two: 'echo two > two.txt' });
  await isDone(team);
  const [copy, one] = [team.copy('One'), team.tasks().One!];
  expect(existsSync(copy)).toBe(true);
  expect(await accept(team)).toMatchObject({ ok: true });
  await eventually(() => expect([existsSync(copy), existsSync(team.copy('Two'))]).toEqual([false, false]));
  expect(existsSync(team.copy('Lead'))).toBe(true);
  expect(await client.ask('loadTaskDiff', { taskId: one.id, repositoryId: one.changes[0]!.repositoryId, path: 'one.txt' })).toMatchObject({ after: 'one\n' });
});

test('on a busy computer the workers go one at a time', async () => {
  let most = 0;
  stop();
  await start(0, teamAgent, undefined, (store) => {
    const copies = copiesOf(store);
    copies.isBusy = () => {
      most = Math.max(most, store.allWorkers().filter(({ id }) => store.lastTurn(id)?.state === 'working').length);
      return true;
    };
    return copies;
  });
  const { client, projectId } = await openProject();
  const team = await together(client, projectId, { One: 'sleep 0.5; echo one > one.txt', Two: 'echo two > two.txt', Three: 'echo three > three.txt' });
  await isDone(team);
  expect(most).toBe(1);
  expect(filesIn(team)).toHaveLength(3);
});

test('an engine that dies while the tests run without a task loses nothing of it', async () => {
  const at = (name: string) => `${home}/${name}`;
  const { client, projectId } = await openProject({ test: `test -e '${at('fine')}' && exit 0; test -e one.txt && exit 1; touch '${at('without')}'; sleep 100` });
  const team = await together(client, projectId, { One: 'echo one > one.txt' });
  await eventually(() => expect(existsSync(at('without'))).toBe(true), 100_000);
  const copy = team.copy('One');
  expect(existsSync(`${copy}/one.txt`)).toBe(false);
  stop();
  write('../fine', '');
  await start(0, teamAgent, undefined, (store) => copiesOf(store));
  const later = await online(new TestClient());
  await eventually(() => expect(later.state.agents).toHaveLength(1));
  await later.ask('continueChat', { chatId: team.chatId });
  const again = { ...team, client: later };
  await isDone(again);
  expect(filesIn(again)).toEqual(['added one.txt']);
  expect(read('one.txt', copy)).toBe('one\n');
});

/** The first step, one in the middle, one late and the last, and with PUFFIN_EVERY_STEP=1 all of them. */
const chosenOf = (count: number) => [1, count >> 1, (count * 3) >> 2, count - 1];
test('after Stop at any step of taking a task in, the card has that task too', { timeout: 3_600_000 }, async () => {
  /** Does something at a step of taking in, while that waits. */
  let atStep: { at: number; count: number; work: () => Promise<void> } | null = null;
  stop();
  await start(0, teamAgent, undefined, (store) => {
    const copies = Object.assign(copiesOf(store), { isBusy: () => false });
    const takeIn = copies.takeIn.bind(copies);
    copies.takeIn = async (...given) => {
      const now = atStep;
      if (!now) return takeIn(...given);
      const meanwhile = async () => {
        if (++now.count === now.at) await now.work();
      };
      return (await withFaults({ isEveryGit: true, meanwhile }, () => takeIn(...given))).result;
    };
    return copies;
  });
  const { client, projectId } = await openProject();
  const steps = [1];
  for (let next = 0; next < steps.length; next++) {
    const at = steps[next]!;
    const marked: unknown[] = [];
    const work = { One: 'echo one > one.txt', Two: 'sleep 600' };
    const now = (atStep = { at, count: 0, work: () => Promise.resolve() });
    const team = await together(client, projectId, work, { before: 'echo zero > zero.txt' });
    now.work = async () => {
      await client.ask('stopTurn', { chatId: team.chatId });
      // Until somebody looked, nobody can accept what is there.
      marked.push(await accept(team), await client.request('throwAwayResult', naming(result(team))));
    };
    await eventually(() => expect(team.tasks().One!.takenInAt, `step ${at}`).not.toBeNull(), 300_000);
    if (now.count < at) {
      await client.ask('stopTurn', { chatId: team.chatId });
      break;
    }
    await eventually(() => expect([client.chat(team.chatId).chat.team!.state, result(team).problem, filesIn(team)], `step ${at}`).toEqual(['stopped', null, ['added one.txt', 'added zero.txt']]), 300_000);
    expect(marked, `step ${at}`).toMatchObject([{ ok: false }, { ok: false }]);
    expect(client.chat(team.chatId).turns.at(-1)!.isUnseen).toBe(false);
    expect(await accept(team), `step ${at}`).toMatchObject({ ok: true });
    expect(read('one.txt')).toBe('one\n');
    git('reset', '-q', '--hard', 'HEAD~1');
    // The first run says how many there are.
    if (next === 0) {
      expect(now.count).toBeGreaterThan(20);
      const every = Array.from({ length: now.count - 1 }, (_, step) => step + 2);
      steps.push(...(process.env.PUFFIN_EVERY_STEP ? every : chosenOf(now.count).slice(1)));
    }
  }
});

test('a task that is tested for nothing again and again stops the team, which says what keeps changing', async () => {
  const { client, projectId } = await openProject({ test: 'echo x >> ../tested; true' });
  let count = 0;
  stop();
  await start(0, teamAgent, undefined, (store) => {
    const copies = Object.assign(copiesOf(store), { isBusy: () => false });
    const takeIn = copies.takeIn.bind(copies);
    copies.takeIn = (lead, worker, task) => {
      write('log.txt', `${++count}\n`, lead.repositories[0]!.worktree!.folder);
      return takeIn(lead, worker, task);
    };
    return copies;
  });
  const again = await openProject();
  const team = await together(again.client, projectId, { One: 'echo one > one.txt' });
  const now = () => again.client.chat(team.chatId).chat.team!;
  await eventually(() => expect(now().state).toBe('stopped'), 280_000);
  expect(now().problem).toMatchObject({ message: expect.stringContaining('keeps changing files in the copy of this chat: log.txt.') as unknown });
  expect(count).toBe(4);
  void client;
});

test('what someone changes in the copy of a worker after it handed in is kept', async () => {
  const { client, projectId } = await openProject({ test: 'echo tests > by-tests.txt; echo ignored > ignored.log; echo again > two.txt' });
  write('.gitignore', '*.log\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'ignore');
  stop();
  await start(0, teamAgent, undefined, (store) => {
    const copies = Object.assign(copiesOf(store), { isBusy: () => false });
    const [beforeTests, takeIn] = [copies.beforeTests.bind(copies), copies.takeIn.bind(copies)];
    const folderOf = (worker: Parameters<typeof takeIn>[1]) => worker.repositories[0]!.worktree!.folder;
    copies.beforeTests = (worker, task) => {
      write('two.txt', 'by hand, before the tests\n', folderOf(worker));
      return beforeTests(worker, task);
    };
    copies.takeIn = (lead, worker, task) => {
      write('one.txt', 'by hand, after the tests\n', folderOf(worker));
      return takeIn(lead, worker, task);
    };
    return copies;
  });
  void client;
  const again = await openProject();
  const team = await together(again.client, projectId, { One: 'echo one > one.txt' });
  await isDone(team);
  expect(filesIn(team)).toEqual(['added one.txt']);
  const { kept } = await again.client.ask('listKept', {});
  const texts = kept.filter(({ kind }) => kind === 'brought-back').flatMap(({ place }) => readdirSync(place).map((name) => `${name}: ${readFileSync(join(place, name), 'utf8').trim()}`));
  expect(texts.sort()).toEqual(['by-tests.txt: tests', 'one.txt: by hand, after the tests', 'two.txt: again', 'two.txt: by hand, before the tests']);
});

test('tests that failed already and fail in another way with a task send it back once, and then the team says so', async () => {
  // One of them fails from the start. With two.txt there is a second one, until fixed.txt is there.
  const command = 'echo "× old"; [ ! -e two.txt ] || [ -e fixed.txt ] || echo "× new"; false';
  const { client, projectId } = await openProject({ test: command });
  const { id } = firstOf(client, projectId);
  const fixes = await together(client, projectId, { One: 'echo one > one.txt', Two: 'echo two > two.txt THEN echo > fixed.txt' });
  await isDone(fixes);
  const told = () => heard.filter((text) => text.includes('The tests failed before your work too'));
  expect(told()).toHaveLength(1);
  expect(told()[0]).toMatch(/or cannot be compared:\n\n× new\n\nWhen/);
  expect(client.chat(fixes.chatId).chat.team).toMatchObject({ testsFailAlready: [id] });
  expect(client.chat(fixes.chatId).chat.team!.testsMayFailAnew ?? []).toEqual([]);

  heard = [];
  const leaves = await together(client, projectId, { One: 'echo two > two.txt THEN true', Two: 'echo one > one.txt' }, { after: { Two: ['One'] } });
  await isDone(leaves);
  expect(told()).toHaveLength(1);
  expect(client.chat(leaves.chatId).chat.team).toMatchObject({ testsFailAlready: [id], testsMayFailAnew: [id] });
  expect(filesIn(leaves)).toEqual(['added one.txt', 'added two.txt']);
  await client.ask('loadMessages', { chatId: leaves.chatId });
  await eventually(() => expect(client.chat(leaves.chatId).team!.messages).not.toBeNull());
  expect(client.chat(leaves.chatId).team!.messages!.at(-1)!.text).toContain('failed before, and maybe in a new way now');
});

test('a task that waits for the tests of another team says so, and that time is not of its own tests', async () => {
  const before = LONGEST.time;
  const go = join(home, 'go');
  try {
    // Those of the first team go on until the user does something.
    const { client, projectId } = await openProject({ test: `[ ! -e long.txt ] || while [ ! -e '${go}' ]; do sleep 0.2; done` });
    const first = await together(client, projectId, { One: 'echo > long.txt', Two: 'true' }, { after: { Two: ['One'] } });
    await eventually(() => expect(first.tasks().One!.check?.tests[0]?.state).toBe('running'));
    const second = await together(client, projectId, { Three: 'echo three > three.txt', Four: 'true' }, { after: { Four: ['Three'] } });
    const three = () => second.tasks().Three!;
    const { title } = client.chat(first.chatId).chat;
    await eventually(() => expect(three().waitsFor).toEqual({ chatId: first.chatId, title, what: 'tests' }));
    expect(taskStatus(client.chat(second.chatId), three())).toMatchObject({ column: 'check', state: 'new', text: `Waits for the tests of “${title}”` });
    LONGEST.time = 20_000; // From here on, so not for those that run already.
    await sleep(21_000);
    expect(three().waitsFor).toMatchObject({ chatId: first.chatId });
    writeFileSync(go, '');
    await isDone(second);
    expect(three()).toMatchObject({ waitsFor: null, check: { state: 'passed', tests: [{ state: 'passed' }] } });
    await isDone(first);
  } finally {
    LONGEST.time = before;
  }
});

test('a link by full path into the project leads into the copy of each agent, and to the project in the result', async () => {
  symlinkSync(join(project, 'a.txt'), join(project, 'old'));
  git('add', 'old');
  git('commit', '-qm', 'a link');
  const { client, projectId } = await openProject();
  const before = wholeOf(project);
  const one = await together(client, projectId, { Ada: 'ln -s "$PWD/b.txt" new; echo ada >> old', Bo: 'readlink old new; echo bo >> new' }, { after: { Bo: ['Ada'] } });
  await isDone(one);
  const places = ['Lead', 'Ada', 'Bo'].map((name) => one.copy(name));
  expect(places.map((place) => ['old', 'new'].map((path) => lstatSync(join(place, path), { throwIfNoEntry: false }) && readlinkSync(join(place, path))))).toEqual([
    [join(places[0]!, 'a.txt'), join(places[0]!, 'b.txt')],
    [join(places[1]!, 'a.txt'), join(places[1]!, 'b.txt')],
    [join(places[2]!, 'a.txt'), join(places[2]!, 'b.txt')],
  ]);
  const changed = (name: string) => one.tasks()[name]!.changes.flatMap(({ files }) => files.map(({ path, change }) => `${change} ${path}`)).sort();
  expect([changed('Ada'), changed('Bo')]).toEqual([['added new', 'changed a.txt'], ['changed b.txt']]);
  expect(filesIn(one)!.sort()).toEqual(['added new', 'changed a.txt', 'changed b.txt']);
  // Nobody changed anything by hand.
  expect(client.chat(one.chatId).chat.repositories.flatMap(({ worktree }) => worktree!.kept)).toEqual([]);
  expect(client.chat(one.chatId).items.filter((item) => item.kind === 'step' && item.title.startsWith('Keep'))).toEqual([]);
  expect(wholeOf(project)).toEqual(before);
  expect(await accept(one)).toMatchObject({ ok: true });
  expect(['old', 'new'].map((path) => git('show', `main:${path}`))).toEqual([join(project, 'a.txt'), join(project, 'b.txt')]);
});

test.each(['project', 'chat'])('a message that waits while a task comes in stays when the %s is removed, and starts nothing', async (what) => {
  stop();
  let atTake = () => Promise.resolve();
  let store!: Store;
  await start(0, teamAgent, undefined, (own) => {
    store = own;
    const copies = Object.assign(copiesOf(own), { isBusy: () => false });
    const takeIn = copies.takeIn.bind(copies);
    copies.takeIn = async (...given) => {
      await atTake();
      return takeIn(...given);
    };
    return copies;
  });
  const { client, projectId } = await openProject();
  const { closed, open } = gate();
  const team = await together(client, projectId, { One: `${closed}; echo one > one.txt`, Two: 'echo two > two.txt' }, { after: { Two: ['One'] } });
  const { chatId } = team;
  const lead = team.copy('Lead');
  const turns = client.chat(chatId).turns.length;
  const said: unknown[] = [];
  atTake = async () => {
    said.push(await client.ask('lookAtProject', { projectId }));
    await client.ask('stopTurn', { chatId });
    said.push(await client.ask('lookAtProject', { projectId }));
    await client.ask('sendMessage', { chatId, text: 'echo later > later.txt' });
    if (what === 'project') await client.ask('removeProject', { projectId });
    else await client.ask('removeChat', { chatId });
  };
  open();
  // What waited went to the lead once Puffin had looked at the work that came in.
  await eventually(() => expect(store.lastItems(chatId).some((item) => item.kind === 'result')).toBe(true), 60_000);
  await sleep(500);
  expect(store.turns(chatId)).toHaveLength(turns);
  expect(said).toEqual([
    { goesOn: ['1 team is at work. It stops.'], stops: true },
    { goesOn: [expect.stringMatching(/^Puffin is still busy with the files of “.*”\. It finishes that\.$/)], stops: false },
  ]);
  if (what === 'project') await client.ask('restoreProject', { projectId });
  else await client.ask('restoreChat', { chatId });
  expect(client.chat(chatId).chat.waiting).toMatchObject([{ text: 'echo later > later.txt' }]);
  expect(client.chat(chatId).turns).toHaveLength(turns);
  expect(existsSync(join(lead, 'later.txt'))).toBe(false);
});

test('after Stop and a take that fails late, the board says that the task is in as soon as the card has it', async () => {
  stop();
  let stopNow = () => Promise.resolve();
  await start(0, teamAgent, undefined, (store) => {
    const copies = Object.assign(copiesOf(store), { isBusy: () => false });
    const takeIn = copies.takeIn.bind(copies);
    copies.takeIn = async (...given) => {
      // The lead has it, and what the worker gets of it fails.
      const { putOne } = copies as unknown as { putOne: (chatId: string, ...more: unknown[]) => Promise<unknown> };
      Object.assign(copies, {
        putOne: async (chatId: string, ...more: unknown[]) => {
          if (chatId === given[0].id) return putOne.call(copies, chatId, ...more);
          Object.assign(copies, { putOne });
          await stopNow();
          throw new Error('no room');
        },
      });
      return takeIn(...given);
    };
    return copies;
  });
  const { client, projectId } = await openProject();
  const team = await together(client, projectId, { One: 'echo one > one.txt', Two: 'sleep 600' });
  stopNow = async () => void (await client.ask('stopTurn', { chatId: team.chatId }));
  await eventually(() => expect(client.chat(team.chatId).chat.team!.state).toBe('stopped'), 60_000);
  await eventually(() => expect(filesIn(team)).toEqual(['added one.txt']), 60_000);
  await eventually(() => expect(team.tasks().One!.takenInAt).not.toBeNull());
  expect(result(team).problem).toBeNull();
});

test('what a worker did for a task that is dropped does not come in with its next one', async () => {
  const { client, projectId } = await openProject();
  const plan = JSON.parse(planOf({ One: 'echo is not needed > wrong.txt; echo wrong >> a.txt', Two: 'echo two > two.txt' })) as Plan;
  plan.tasks.push({ title: 'The next', text: 'echo right > right.txt; ls', worker: 'One', after: [] });
  const team = await together(client, projectId, JSON.stringify(plan));
  await isDone(team);
  expect(filesIn(team)).toEqual(['added right.txt', 'added two.txt']);
  expect(existsSync(`${team.copy('One')}/wrong.txt`)).toBe(false);
  // It is not lost, and the chat of the worker says where it is.
  const { kept } = await client.ask('listKept', {});
  const [place] = kept.filter(({ kind }) => kind === 'brought-back').map((one) => one.place);
  expect(readdirSync(place!).sort()).toEqual(['a.txt', 'wrong.txt']);
  expect(readFileSync(join(place!, 'wrong.txt'), 'utf8')).toBe('is not needed\n');
  const { chat } = client.chat(team.chatId).team!.workers.find((one) => one.chat.title === 'One')!;
  await client.ask('loadChat', { chatId: chat.id });
  const items = () => client.chat(team.chatId).team!.workers.find((one) => one.chat.title === 'One')!.items;
  await eventually(() => expect(items().length).toBeGreaterThan(0));
  expect(items()).toContainEqual(expect.objectContaining({ kind: 'step', title: 'Keep what was done for the dropped task', about: expect.stringContaining('wrong.txt') as string }));
});

test('a task that is dropped before its worker had it does not go to the worker again', async () => {
  const { client, projectId } = await openProject();
  const plan = JSON.parse(planOf({ One: 'SILENT', Two: 'echo two > two.txt' })) as Plan;
  plan.tasks.push({ title: 'The next', text: 'echo right > right.txt', worker: 'One', after: [] });
  const team = await together(client, projectId, JSON.stringify(plan));
  await eventually(() => expect(heard.filter((text) => text.includes('SILENT'))).toHaveLength(1));
  await client.ask('sendMessage', { chatId: team.chatId, text: 'DROP' });
  await isDone(team);
  expect(heard.filter((text) => text.includes('SILENT'))).toHaveLength(1);
  expect(heard.filter((text) => text.includes('Your task: The next'))).toHaveLength(1);
});

test('nor one that is taken away by going back', async () => {
  const { client, projectId } = await openProject();
  const plan = JSON.parse(planOf({ One: 'SILENT', Two: 'echo two > two.txt' })) as Plan;
  plan.tasks.push({ title: 'The next', text: 'echo right > right.txt', worker: 'One', after: [] });
  const team = await together(client, projectId, JSON.stringify(plan));
  await comesIn(team, 'Two');
  await eventually(() => expect(heard.filter((text) => text.includes('SILENT'))).toHaveLength(1));
  await client.ask('stopTurn', { chatId: team.chatId });
  await eventually(() => expect(client.chat(team.chatId).team!.workers.every(({ turns }) => turns.at(-1)?.state !== 'working')).toBe(true));
  // What going back does with a task of the turns that go away.
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.prepare(`update task set body = json_set(body, '$.removedAt', 1) where body ->> 'title' = 'Ones task'`).run();
  db.close();
  await client.ask('continueChat', { chatId: team.chatId });
  await eventually(() => expect(heard.filter((text) => text.includes('Your task: The next'))).toHaveLength(1));
  expect(heard.filter((text) => text.includes('SILENT'))).toHaveLength(1);
  await isDone(team);
});

test('nor under an earlier task of the same worker that the review sends back', async () => {
  const { client, projectId } = await openProject();
  const plan = JSON.parse(planOf({ One: 'echo is not needed > wrong.txt; echo wrong >> a.txt; echo wrong >> first.txt', Two: 'echo two > two.txt' })) as Plan;
  plan.tasks.unshift({ title: 'First', text: 'echo first > first.txt THEN echo better >> first.txt', worker: 'One', after: [] });
  reviews = [[{ task: 'First', text: 'It can be better.' }]];
  const team = await together(client, projectId, JSON.stringify(plan), { withReview: true });
  await isDone(team);
  expect(filesIn(team)).toEqual(['added first.txt', 'added two.txt']);
  expect(read('first.txt', team.copy('Lead'))).toBe('first\nbetter\n');
  const { kept } = await client.ask('listKept', {});
  expect(kept.filter(({ kind }) => kind === 'brought-back').flatMap(({ place }) => readdirSync(place)).sort()).toEqual(['a.txt', 'first.txt', 'wrong.txt']);
});

test('what the user writes right after Stop, while a task comes in, goes to the lead by itself', async () => {
  stop();
  let atTake = () => Promise.resolve();
  await start(0, teamAgent, undefined, (store) => {
    const copies = Object.assign(copiesOf(store), { isBusy: () => false });
    const takeIn = copies.takeIn.bind(copies);
    copies.takeIn = async (...given) => {
      await atTake();
      return takeIn(...given);
    };
    return copies;
  });
  const { client, projectId } = await openProject();
  const { closed, open } = gate();
  const team = await together(client, projectId, { One: `${closed}; echo one > one.txt`, Two: 'sleep 600' });
  atTake = async () => {
    await client.ask('stopTurn', { chatId: team.chatId });
    await client.ask('sendMessage', { chatId: team.chatId, text: 'echo later > later.txt' });
    expect(client.chat(team.chatId).chat.waiting).toHaveLength(1);
  };
  open();
  await eventually(() => expect(filesIn(team)).toEqual(['added later.txt', 'added one.txt']), 60_000);
  expect(client.chat(team.chatId).chat.waiting).toEqual([]);
  expect(client.chat(team.chatId).chat.team!.state).toBe('stopped');
});

test('what was in the copies before the team began stays out of its result, and what a worker changed of it is named', async () => {
  write('.gitignore', 'out/\n*.cfg\n');
  git('add', '.');
  git('commit', '-qm', 'ignore');
  for (const name of ['local', 'other', 'third']) write(`${name}.cfg`, `the private words of the user in ${name}\n`);
  const { client, projectId } = await openProject({ setup: 'mkdir -p out; echo built > out/app.js', copies: ['local.cfg', 'other.cfg', 'third.cfg'] });
  const team = await together(client, projectId, {
    One: 'echo "# nothing" > .gitignore; mv local.cfg shown.cfg; echo more >> other.cfg; echo mine > out/mine.js; mv out moved',
    Two: 'echo two > two.txt; git add -f out/app.js third.cfg; cp third.cfg same.txt',
  });
  await isDone(team);
  expect(filesIn(team)?.sort()).toEqual(['added other.cfg', 'added same.txt', 'added shown.cfg', 'added two.txt', 'changed .gitignore']);
  expect(result(team).repositories[0]!.notes).toEqual([
    'Left out, because the setup made it: out/.',
    'Left out, because Puffin copied them from your folder: local.cfg, third.cfg.',
    'What the agent made in this folder stays in its copy: out/.',
    'The same as third.cfg, which Puffin copied from your folder, so look whether others may see it: same.txt.',
    'With what Puffin copied from your folder, because the agent changed or moved it, so look whether others may see it: other.cfg, shown.cfg.',
  ]);
  // What the worker made in that folder is not in the result, so the chat of the lead says it, once.
  const about = 'What was in this folder before One began stays out of the result, and so does what One made in it: moved/. Ask for its own files in another place when you want them.';
  expect(client.chat(team.chatId).items.flatMap((item) => (item.kind === 'step' && item.title === 'Leave a folder of One in its copy' ? [item.about] : []))).toEqual([about]);
  // Nothing of it is lost.
  expect(['moved/app.js', 'moved/mine.js'].map((path) => read(path, team.copy('One')))).toEqual(['built\n', 'mine\n']);
});

test.each([
  ['after', 'echo "a first line of work by the lead" > first.txt'],
  ['before', 'true'],
])('a file of a large folder that the user changed %s the lead compared with it is named when a worker copies it', async (_, first) => {
  const most = LIMITS.files;
  onTestFinished(() => void (LIMITS.files = most));
  LIMITS.files = 2;
  write('.gitignore', 'big/\n');
  git('add', '.');
  git('commit', '-qm', 'ignore');
  for (const name of ['f1', 'f2', 'f3']) write(`big/${name}.txt`, `the private words of the user in ${name}\n`);
  const { client, projectId } = await openProject({ copies: ['big'] });
  const change = () => write('big/f2.txt', 'the new and longer private words of the user in f2\n');
  const team = await together(client, projectId, { One: 'cp big/f2.txt copy.txt', Two: 'echo two > two.txt' }, { before: first, then: change });
  await isDone(team);
  expect(read('copy.txt', team.copy('Lead'))).toContain('new and longer');
  expect(result(team).repositories[0]!.notes).toEqual(['The same as big/f2.txt, which Puffin copied from your folder, so look whether others may see it: copy.txt.']);
});

test('a file that a worker moves out of a large folder and changes is named on the card of the lead', async () => {
  const most = LIMITS.files;
  onTestFinished(() => void (LIMITS.files = most));
  LIMITS.files = 2;
  write('.gitignore', 'big/\n');
  git('add', '.');
  git('commit', '-qm', 'ignore');
  for (const name of ['f1', 'f2', 'f3']) write(`big/${name}.txt`, `the private words of the user in ${name}\n`);
  const { client, projectId } = await openProject({ copies: ['big'] });
  const team = await together(client, projectId, { One: 'mv big/f2.txt moved.txt; echo more >> moved.txt', Two: 'echo two > two.txt' });
  await isDone(team);
  expect(filesIn(team)?.sort()).toEqual(['added moved.txt', 'added two.txt']);
  expect(result(team).repositories[0]!.notes).toEqual(['With what Puffin copied from your folder, because the agent changed or moved it, so look whether others may see it: moved.txt.']);
});

test('a private file that the user changed after the lead got its copy is named when a worker copies it', async () => {
  write('.gitignore', '*.cfg\n');
  git('add', '.');
  git('commit', '-qm', 'ignore');
  write('local.cfg', 'the private words of the user\n');
  const { client, projectId } = await openProject({ copies: ['local.cfg'] });
  const team = await together(client, projectId, { One: 'cp local.cfg public.txt', Two: 'echo two > two.txt' }, { before: `echo 'the new private words of the user' > ${project}/local.cfg` });
  await isDone(team);
  expect(filesIn(team)?.sort()).toEqual(['added public.txt', 'added two.txt']);
  expect(result(team).repositories[0]!.notes).toEqual(['The same as local.cfg, which Puffin copied from your folder, so look whether others may see it: public.txt.']);
});

test('what a worker leaves running ends with its turn, and it is told so', async () => {
  const { client, projectId } = await openProject();
  const team = await together(client, projectId, { One: 'LEAVE sleep 90 > /dev/null 2>&1 < /dev/null & echo $! > pid.txt' });
  await isDone(team);
  expect(heard).toContainEqual(expect.stringContaining('What you leave running in the background is ended when your turn ends.'));
  expect(identify(Number(read('pid.txt', team.copy('Lead'))))).toBeNull();
});
