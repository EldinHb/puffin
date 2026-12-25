import { expect, test } from 'vitest';
import { FULL_ACCESS, schedules as contract, type When } from '../src/plugins/schedules/contract.ts';
import { notTrusted, World } from './schedule-host.ts';

const every = [1, 2, 3, 4, 5, 6, 7];
const daily = (time = '09:00'): When => ({ kind: 'days', days: every, time });
const refusal = async (work: () => unknown) => {
  try {
    await work();
    return 'It worked.';
  } catch (error) {
    return (error as Error).message;
  }
};
const one = (world: World) => world.shown[0]!;

// Friday 25 December 2026, 08:00 in Amsterdam.
const morning = () => new World('2026-12-25T07:00:00Z');

test('it runs at its time, once, and says the next one', async () => {
  const world = morning();
  const id = await world.make(daily());
  expect(one(world)).toMatchObject({ isOn: true, words: 'Every day at 09:00', next: '2026-12-25T09:00', due: null, lastRun: null, needsUser: false });
  expect(world.half.running!()).toEqual(['1 schedule is on']);
  await world.awake(59 * 60);
  expect(world.started()).toEqual([]);
  await world.awake(5 * 60);
  expect(world.started()).toEqual(['Packages, 25 December at 12-25T09:00']);
  expect(world.runs(id)).toMatchObject([{ id: '2026-12-25T09:00', meantFor: '2026-12-25T09:00', chatId: 'chat-0' }]);
  expect(one(world)).toMatchObject({ next: '2026-12-26T09:00', due: null, lastRun: { chatId: 'chat-0' } });
  expect(() => contract.topics.list.value.parse({ schedules: world.shown })).not.toThrow();
});

test('three days asleep are one run, half a minute after waking', async () => {
  const world = morning();
  await world.make(daily());
  world.at = Date.parse('2026-12-28T09:30:00Z');
  await world.look();
  expect(world.started()).toEqual([]);
  expect(one(world).due).toEqual({ meantFor: '2026-12-28T09:00', waits: { kind: 'soon' } });
  await world.awake(15);
  expect(world.started()).toEqual([]);
  await world.awake(45);
  expect(world.started()).toEqual(['Packages, 28 December at 12-28T10:30']);
});

test('two runs never overlap, and one that waits for the user stays marked at Schedules', async () => {
  const world = morning();
  await world.make({ kind: 'hours', every: 1, between: null, days: every });
  await world.awake(61 * 60);
  expect(world.started()).toEqual(['Packages, 25 December, 09:00 at 12-25T09:00']);
  await world.awake(2 * 60 * 60);
  expect(one(world)).toMatchObject({ due: { meantFor: '2026-12-25T11:00', waits: { kind: 'run', chatId: 'chat-0', isAsking: false } }, needsUser: false });
  world.doing.set('chat-0', 'asking');
  await world.awake(15);
  expect(one(world)).toMatchObject({ due: { waits: { isAsking: true } }, needsUser: true });
  expect(await refusal(() => world.half.calls.runNow({ scheduleId: one(world).id }))).toBe('The last run waits for you.');
  world.end('chat-0');
  await world.awake(15);
  expect(world.started().slice(1)).toEqual(['Packages, 25 December, 11:00 at 12-25T11:01']);
  expect(one(world).needsUser).toBe(false);
});

test('an agent that is signed out, a folder that is away and one without trust: it waits, says why, and starts when that is solved', async () => {
  const world = morning();
  await world.make(daily());
  world.problem = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: null };
  await world.asleepUntil('2026-12-25T10:00:00Z');
  const since = Date.parse('2026-12-25T10:00:30Z');
  expect(one(world)).toMatchObject({ due: { waits: { kind: 'problem', problem: { message: 'Nobody is signed in.' }, since } }, needsUser: true });
  const asked = world.asked;
  await world.awake(20 * 60);
  expect(world.asked - asked).toBe(4); // Each look starts the program of the agent.
  expect(one(world)).toMatchObject({ due: { waits: { since } } });
  world.problem = null;
  world.folder = '/not/there';
  await world.awake(15);
  expect(one(world)).toMatchObject({ due: { waits: { problem: { code: 'folder-missing' } } } });
  world.folder = '/';
  world.breaks = { when: 'before', error: notTrusted() };
  await world.awake(15);
  expect(one(world)).toMatchObject({ due: { waits: { problem: { code: 'not-trusted' } } }, needsUser: true });
  await world.awake(15);
  expect(world.started()).toHaveLength(1);
  expect(one(world)).toMatchObject({ due: null, needsUser: false });
  expect(world.faults).toEqual([]);
});

test('while the agent itself says that nobody is signed in no run starts, however often it is due, and the user can try it', async () => {
  const world = morning();
  const id = await world.make({ kind: 'hours', every: 1, between: null, days: every });
  world.saysNo = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: null };
  await world.awake(8 * 60 * 60);
  expect(world.started()).toEqual([]);
  expect(one(world)).toMatchObject({ due: { waits: { kind: 'problem', problem: { message: 'Nobody is signed in.' } } }, needsUser: true });
  expect(world.signInAsks).toBeLessThan(8 * 12 + 2); // Each time starts the program of the agent.
  await world.half.calls.runNow({ scheduleId: id });
  expect(world.started()).toHaveLength(1);
  world.end('chat-0');
  world.saysNo = null;
  await world.awake(6 * 60);
  expect(world.started()).toHaveLength(2);
  expect(one(world)).toMatchObject({ due: null, needsUser: false });
});

test('it says that it goes on by itself, and does so at once when the user comes back', async () => {
  const world = morning();
  await world.make({ kind: 'hours', every: 1, between: null, days: every });
  world.saysNo = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: 'Sign in there. Then choose Continue.' };
  await world.awake(61 * 60);
  expect(one(world)).toMatchObject({ due: { waits: { problem: { fix: 'Sign in there. The run starts by itself after that.' } } } });
  world.saysNo = null;
  await world.awake(5 * 60); // Whenever it was asked last, it is asked again within this time.
  expect(world.started()).toHaveLength(1);

  world.end('chat-0');
  world.saysNo = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: null };
  await world.awake(61 * 60);
  const { signInAsks } = world;
  world.userIsHere();
  await world.look();
  world.userIsHere();
  await world.look();
  expect(world.signInAsks - signInAsks).toBeLessThan(2);
  world.at += 11_000;
  world.saysNo = null;
  world.userIsHere();
  await world.look();
  expect(world.started()).toHaveLength(2);
});

test('it goes on at once when the engine hears that somebody signed in', async () => {
  const world = morning();
  await world.make({ kind: 'hours', every: 1, between: null, days: every });
  world.saysNo = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: null };
  await world.awake(61 * 60);
  world.saysNo = null;
  world.signedIn('other');
  await new Promise((done) => setTimeout(done, 20));
  expect(world.started()).toEqual([]);
  world.signedIn('fake');
  await new Promise((done) => setTimeout(done, 20));
  expect(world.started()).toHaveLength(1);
});

test('after five runs in a row that failed on signing in it waits, until the user runs it or the agent said no and then yes', async () => {
  const problem = { code: 'agent-not-signed-in' as const, message: 'Nobody is signed in.', fix: null };
  const fail = (world: World) => {
    for (const { id } of world.chats.values()) {
      if (!world.doing.has(id)) continue;
      world.failures.set(id, problem);
      world.end(id);
    }
  };
  const failing = async () => {
    const world = morning();
    const id = await world.make({ kind: 'hours', every: 1, between: null, days: every });
    for (let minutes = 0; minutes < 8 * 60; minutes += 5) {
      await world.awake(5 * 60);
      fail(world);
    }
    expect(world.started()).toHaveLength(5);
    expect(one(world)).toMatchObject({ due: { waits: { problem: { message: 'The last 5 runs could not begin, because nobody was signed in to Fake.', fix: 'Sign in there, then choose Run now.' } } }, needsUser: true });
    return { world, id };
  };
  const byHand = await failing();
  await byHand.world.half.calls.runNow({ scheduleId: byHand.id });
  byHand.world.end('chat-5');
  await byHand.world.awake(60 * 60);
  expect(byHand.world.started().length).toBeGreaterThan(6);

  const { world } = await failing();
  world.saysNo = problem;
  await world.awake(6 * 60);
  world.begin(); // Also after a restart.
  world.saysNo = null;
  await world.awake(6 * 60);
  expect(world.started()).toHaveLength(6);
});

test('agents that are not known yet, just after the start, are no problem to show', async () => {
  const world = morning();
  await world.make(daily());
  world.isKnown = false;
  await world.asleepUntil('2026-12-25T10:00:00Z');
  expect(one(world)).toMatchObject({ due: { waits: { kind: 'soon' } }, needsUser: false });
  world.isKnown = true;
  await world.awake(15);
  expect(world.started()).toHaveLength(1);
});

test('without its project it turns itself off and says why, until the user does something with it', async () => {
  const world = morning();
  const id = await world.make(daily());
  world.projects.clear();
  await world.awake(62 * 60);
  expect(one(world)).toMatchObject({ isOn: false, offBecause: 'Its project is not there any more.', needsUser: true, due: null });
  expect(world.half.running!()).toEqual([]);
  world.projects.add('p');
  await world.half.calls.turn({ scheduleId: id, isOn: true });
  expect(one(world)).toMatchObject({ isOn: true, offBecause: null, needsUser: false });
});

test('another time, or turning it on, counts from now; another text does not', async () => {
  const world = morning();
  const scheduleId = await world.make(daily('07:00'));
  await world.awake(60);
  expect(world.started()).toEqual([]);
  const { text, projectId, agentId, modelId, effortId, modeId, limit, name } = one(world);
  const same = { scheduleId, name, projectId, agentId, modelId, effortId, modeId, limit, text };
  await world.half.calls.save({ ...same, when: daily('07:30') });
  await world.awake(60);
  expect(world.started()).toEqual([]);
  // After its run of today it can have another one today.
  await world.half.calls.save({ ...same, when: daily('08:10') });
  await world.awake(20 * 60);
  world.end('chat-0');
  await world.half.calls.save({ ...same, when: daily('15:00') });
  world.problem = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: null };
  await world.asleepUntil('2026-12-25T15:00:00Z');
  expect(one(world).due).toMatchObject({ meantFor: '2026-12-25T15:00' });
  world.problem = null;
  await world.half.calls.save({ ...same, text: 'Another text', when: daily('15:00') });
  await world.awake(15);
  expect(world.started()).toHaveLength(2);
  expect([...world.chats.values()].at(-1)!.text).toBe('Another text');
  await world.half.calls.turn({ scheduleId, isOn: false });
  await world.asleepUntil('2026-12-28T15:00:00Z');
  await world.half.calls.turn({ scheduleId, isOn: true });
  await world.awake(60);
  expect(world.started()).toHaveLength(2);
});

test('once is once, and then it is off', async () => {
  const world = morning();
  const scheduleId = await world.make({ kind: 'once', date: '2026-12-26', time: '10:00' });
  await world.asleepUntil('2027-01-10T10:00:00Z');
  expect(world.started()).toEqual(['Packages, 26 December at 01-10T11:00']);
  expect(one(world)).toMatchObject({ isOn: false, offBecause: null, next: null, needsUser: false });
  expect(await refusal(() => world.half.calls.turn({ scheduleId, isOn: true }))).toBe('This time is over already.');
});

test('summer time: a time that does not exist is caught up at once, and one that comes twice counts once', async () => {
  const world = new World('2027-03-28T00:00:00Z');
  await world.make(daily('02:30'));
  await world.awake(3 * 60 * 60);
  expect(world.started()).toEqual(['Packages, 28 March at 03-28T03:00']);
  world.end('chat-0');
  await world.asleepUntil('2027-10-30T12:00:00Z');
  world.end('chat-1');
  await world.awake(16 * 60 * 60);
  expect(world.started().slice(1)).toEqual(['Packages, 30 October at 10-30T14:00', 'Packages, 31 October at 10-31T02:30']);
});

test('who travels has 09:00 where they are, and never the same time twice', async () => {
  const world = morning();
  await world.make(daily());
  await world.awake(65 * 60);
  world.end('chat-0');
  world.zone = 'America/New_York'; // Now it is 03:05 of the same day.
  await world.awake(8 * 60 * 60);
  expect(world.started()).toHaveLength(1);
  await world.awake(24 * 60 * 60);
  expect(world.started().slice(1)).toEqual(['Packages, 26 December at 12-26T09:00']);
});

test('a clock that was wrong for a while does no harm', async () => {
  const world = morning();
  await world.make(daily());
  await world.asleepUntil('2040-01-01T12:00:00Z');
  world.end('chat-0');
  await world.asleepUntil('2026-12-25T07:30:00Z');
  await world.awake(60 * 60);
  expect(world.started()).toEqual(['Packages, 1 January at 01-01T13:00', 'Packages, 25 December at 12-25T09:00']);
});

test('two at a time; who asks something does not count, and who is due longest goes first', async () => {
  const world = morning();
  const names = ['c', 'a', 'd', 'b'];
  for (const [index, name] of names.entries()) await world.make(daily(`09:0${index}`), true, { name });
  await world.asleepUntil('2026-12-25T10:00:00Z');
  const started = () => [...world.chats.values()].map(({ title }) => title[0]);
  expect(started()).toEqual(['c', 'a']);
  expect(world.shown.map(({ due }) => due?.waits.kind)).toEqual([undefined, undefined, 'soon', 'soon']);
  world.doing.set('chat-0', 'asking');
  await world.awake(15);
  expect(started()).toEqual(['c', 'a', 'd']);
  world.end('chat-1');
  await world.awake(15);
  expect(started()).toEqual(['c', 'a', 'd', 'b']);
});

test('Run now also works while it is off, takes nothing from the next time, and tells the user what is wrong', async () => {
  const world = morning();
  const scheduleId = await world.make(daily(), false);
  world.problem = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: null };
  expect(await refusal(() => world.half.calls.runNow({ scheduleId }))).toBe('Nobody is signed in.');
  world.problem = null;
  expect(await world.half.calls.runNow({ scheduleId })).toEqual({ chatId: 'chat-0' });
  expect(await refusal(() => world.half.calls.runNow({ scheduleId }))).toBe('The last run is still working.');
  expect(world.runs(scheduleId)).toMatchObject([{ meantFor: null }]);
  world.end('chat-0');
  await world.half.calls.turn({ scheduleId, isOn: true });
  await world.awake(62 * 60);
  expect(world.started()).toHaveLength(2);
});

test('Full access has to be agreed to, each time that it is chosen', async () => {
  const world = morning();
  expect(await refusal(() => world.make(daily(), false, { modeId: 'full' }))).toBe(FULL_ACCESS);
  const scheduleId = await world.make(daily(), false, { modeId: 'full', agreesToFull: true });
  await world.make(daily(), false, { scheduleId, modeId: 'full', name: 'Other', text: 'Something else' });
  // Somewhere else, or by somebody else, it is another thing to agree to.
  world.projects.add('q');
  for (const more of [{ projectId: 'q' }, { agentId: 'codex' }]) {
    expect(await refusal(() => world.make(daily(), false, { scheduleId, modeId: 'full', ...more }))).toBe(FULL_ACCESS);
    await world.make(daily(), false, { scheduleId, modeId: 'full', agreesToFull: true, ...more });
    await world.make(daily(), false, { scheduleId, modeId: 'full', agreesToFull: true });
  }
  await world.make(daily(), false, { scheduleId });
  expect(await refusal(() => world.make(daily(), false, { scheduleId, modeId: 'full' }))).toBe(FULL_ACCESS);
});

test('what cannot be is refused, and an empty one can be saved but not be on', async () => {
  const world = morning();
  const scheduleId = await world.make(daily(), false, { text: ' ' });
  expect(await refusal(() => world.half.calls.turn({ scheduleId, isOn: true }))).toBe('First say what to do.');
  expect(await refusal(() => world.half.calls.runNow({ scheduleId }))).toBe('First say what to do.');
  expect(await refusal(() => world.make(daily(), false, { modelId: 'other' }))).toBe('Fake does not have this model.');
  expect(await refusal(() => world.make(daily(), false, { modeId: 'auto' }))).toBe('Fake does not have this mode.');
  expect(await refusal(() => world.make(daily(), false, { projectId: 'other' }))).toBe('This project does not exist any more.');
  expect(await world.half.calls.preview({ when: { kind: 'month', day: 31, time: '09:00' } })).toEqual({ words: 'Every month on day 31, or the last day, at 09:00', next: ['2026-12-31T09:00', '2027-01-31T09:00', '2027-02-28T09:00'] });
});

test('one that is removed does nothing, comes back within a day, and is gone after that', async () => {
  const world = morning();
  const scheduleId = await world.make(daily());
  await world.half.calls.remove({ scheduleId });
  expect(world.shown).toEqual([]);
  await world.asleepUntil('2026-12-25T12:00:00Z');
  await world.half.calls.undoRemove({ scheduleId });
  await world.awake(60);
  expect(world.started()).toEqual([]);
  expect(one(world)).toMatchObject({ isOn: true, next: '2026-12-26T09:00' });
  await world.half.calls.remove({ scheduleId });
  world.at += 25 * 60 * 60 * 1000;
  world.begin();
  expect(await refusal(() => world.half.calls.undoRemove({ scheduleId }))).toBe('This schedule is not there any more.');
  expect([...world.data.keys()]).toEqual([]);
});

test('a start that breaks off before or after its chat is there, with or without a crash, gives one chat', async () => {
  for (const when of ['before', 'after'] as const) {
    for (const crashes of [false, true]) {
      const world = morning();
      const scheduleId = await world.make(daily());
      world.breaks = { when, error: new Error('gone') };
      world.at = Date.parse('2026-12-25T08:00:00Z');
      await world.look();
      world.at += 30_000;
      await world.look();
      if (crashes) {
        await world.half.stop();
        world.begin();
        await world.look();
      }
      await world.awake();
      expect(world.started()).toHaveLength(1);
      expect(world.runs(scheduleId)).toMatchObject([{ id: '2026-12-25T09:00', chatId: 'chat-0' }]);
      expect(one(world).due).toBe(null);
    }
  }
});

test('without a copy to work in it cannot be saved or turned on, and one that was fine waits and says why', async () => {
  const world = morning();
  const scheduleId = await world.make(daily());
  const off = await world.make(daily('10:00'), false);
  world.noCopy = { code: 'no-commits', message: 'A schedule needs a copy to work in, and garden has no commit yet.', fix: 'Make a first commit.' };
  expect(await refusal(() => world.make(daily(), false))).toBe(world.noCopy.message);
  expect(await refusal(() => world.half.calls.turn({ scheduleId: off, isOn: true }))).toBe(world.noCopy.message);
  expect(await refusal(() => world.half.calls.runNow({ scheduleId }))).toBe(world.noCopy.message);
  await world.awake(61 * 60);
  expect(world.started()).toEqual([]);
  expect(one(world)).toMatchObject({ needsUser: true, due: { meantFor: '2026-12-25T09:00', waits: { kind: 'problem', problem: world.noCopy } } });
  await world.half.calls.turn({ scheduleId, isOn: false }); // That always works.
  await world.half.calls.turn({ scheduleId: off, isOn: false });
  world.noCopy = null;
  await world.half.calls.turn({ scheduleId, isOn: true });
  await world.asleepUntil('2026-12-26T08:00:00Z');
  expect(world.started()).toHaveLength(1);
});

test('what the user does while another one starts counts: off, removed, another time or another text', async () => {
  const changes: [string, (world: World, scheduleId: string) => unknown][] = [
    ['off', (world, scheduleId) => world.half.calls.turn({ scheduleId, isOn: false })],
    ['removed', (world, scheduleId) => world.half.calls.remove({ scheduleId })],
    ['another time', (world, scheduleId) => world.make(daily('21:00'), false, { scheduleId, name: 'second' })],
  ];
  const text = (world: World, scheduleId: string) => world.make(daily(), false, { scheduleId, name: 'second', text: 'Something else' });
  /** Whether it changes while the first one starts, while Puffin looks for its agent, or while its own chat is being made. */
  const at = async (moment: 'first' | 'agent' | 'own', change: (world: World, scheduleId: string) => unknown) => {
    const world = morning();
    if (moment === 'first') await world.make(daily(), true, { name: 'first' });
    world.at += 1000;
    const scheduleId = await world.make(daily(), true, { name: 'second' });
    const act = () => change(world, scheduleId);
    if (moment === 'agent') {
      world.problem = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: null };
      world.whileLooking = () => ((world.problem = null), act());
    } else world.meanwhile = act;
    await world.asleepUntil('2026-12-25T08:00:30Z');
    await world.awake(60);
    return [...world.chats.values()].filter(({ title }) => title.startsWith('second')).map((chat) => chat.text);
  };
  for (const moment of ['first', 'agent', 'own'] as const) {
    for (const [name, change] of changes) expect([moment, name, await at(moment, change)]).toEqual([moment, name, []]);
    expect([moment, await at(moment, text)]).toEqual([moment, ['Something else']]);
  }
});

test('after the clock was set back, any run that still works holds up the next one', async () => {
  const world = morning();
  const scheduleId = await world.make({ kind: 'hours', every: 1, between: null, days: every });
  await world.awake(61 * 60);
  // An hour and a half back, and a run of the user that is over at once: it seems older than the one that works.
  world.at -= 90 * 60 * 1000;
  world.end('chat-0');
  const { chatId } = await world.half.calls.runNow({ scheduleId });
  world.end(chatId);
  world.doing.set('chat-0', 'working');
  expect(await refusal(() => world.half.calls.runNow({ scheduleId }))).toBe('The last run is still working.');
  world.end('chat-0');
  world.doing.set(chatId, 'working');
  await world.asleepUntil('2026-12-25T11:00:00Z');
  expect([...world.doing.keys()]).toEqual([chatId]);
  expect(one(world).due?.waits).toEqual({ kind: 'run', chatId, isAsking: false });
});

test('it starts after one wait, also when the system lets it look only once in a while', async () => {
  const world = morning();
  await world.make(daily());
  for (const at of ['08:00:10', '08:01:11']) {
    expect(world.started()).toEqual([]);
    world.at = Date.parse(`2026-12-25T${at}Z`);
    await world.look();
  }
  expect(world.started()).toHaveLength(1);
});

test('one for once that comes back after its time is off and says so, so that it keeps nothing going', async () => {
  const world = morning();
  const scheduleId = await world.make({ kind: 'once', date: '2026-12-25', time: '09:00' });
  await world.half.calls.remove({ scheduleId });
  await world.asleepUntil('2026-12-25T12:00:00Z');
  await world.half.calls.undoRemove({ scheduleId });
  expect(one(world)).toMatchObject({ isOn: false, offBecause: 'Its time has passed.', needsUser: true, due: null, next: null });
  expect(world.half.running!()).toEqual([]);
  // One that an earlier Puffin left on.
  world.data.set(`schedule:${scheduleId}`, JSON.stringify({ ...(JSON.parse(world.data.get(`schedule:${scheduleId}`)!) as object), isOn: true, offBecause: null }));
  await world.half.stop();
  world.begin();
  await world.look();
  expect(one(world)).toMatchObject({ isOn: false, offBecause: 'Its time has passed.' });
  await world.make({ kind: 'once', date: '2026-12-26', time: '09:00' }, true, { scheduleId });
  expect(one(world)).toMatchObject({ isOn: true, offBecause: null, next: '2026-12-26T09:00' });
});

test('a year of sleep, travel, wrong clocks, crashes and slow runs: each time at most once, never two at a time, and none forgotten', async () => {
  let seed = Number(process.env.PUFFIN_SEED ?? 1);
  const random = () => ((seed = (seed * 48271) % 2147483647), seed / 2147483647);
  const zones = ['Europe/Amsterdam', 'America/New_York', 'Asia/Kolkata', 'Pacific/Auckland', 'America/St_Johns'];
  const world = new World('2027-01-01T00:00:00Z');
  const all = [
    await world.make(daily('02:30'), true, { name: 'daily' }),
    await world.make({ kind: 'days', days: [1, 2, 3, 4, 5], time: '23:55' }, true, { name: 'week' }),
    await world.make({ kind: 'hours', every: 3, between: { from: '20:00', to: '05:00' }, days: [2, 5, 6] }, true, { name: 'night' }),
    await world.make({ kind: 'month', day: 31, time: '09:00' }, true, { name: 'month' }),
  ];
  const seen = new Set<string>();
  while (world.at < Date.parse('2028-01-01T00:00:00Z')) {
    world.at += random() ** 4 * 5 * 24 * 60 * 60 * 1000;
    if (random() < 0.02) world.zone = zones[Math.floor(random() * zones.length)]!;
    if (random() < 0.02) world.at -= random() * 3 * 60 * 60 * 1000;
    if (random() < 0.05) world.breaks = { when: random() < 0.5 ? 'before' : 'after', error: new Error('gone') };
    if (random() < 0.05) {
      await world.half.stop();
      world.begin();
    }
    await world.look();
    await world.awake(75);
    const busy = [...world.doing.keys()];
    expect(busy.length).toBeLessThanOrEqual(2);
    for (const { id, name, due, lastRun } of world.shown) {
      // Whoever is due waits for a run of its own, or for the others.
      if (due) expect([name, due.waits]).toEqual([name, due.waits.kind === 'run' ? { kind: 'run', chatId: lastRun!.chatId, isAsking: false } : { kind: 'soon' }]);
      if (due?.waits.kind === 'soon') expect(busy).toHaveLength(2);
      for (const run of world.runs(id)) seen.add(`${id} ${run.id}`);
    }
    for (const chatId of busy) if (random() < 0.7) world.end(chatId);
  }
  expect(seen.size).toBe(world.chats.size); // The host throws when the same time starts twice.
  expect(all.map((id) => [...seen].some((key) => key.startsWith(id)))).toEqual([true, true, true, true]);
  // Every month had its run, or has it now that somebody else is ready.
  const months = [...world.runs(all[3]!).map(({ meantFor }) => meantFor), world.shown[3]!.due?.meantFor].flatMap((moment) => moment?.slice(0, 7) ?? []);
  expect(new Set(months).size).toBeGreaterThanOrEqual(12);
});
