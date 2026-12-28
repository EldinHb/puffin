import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import type { Host } from '../src/plugin-api/index.ts';
import { manifest, schedules as contract, type When } from '../src/plugins/schedules/contract.ts';
import { schedulesPlugin } from '../src/plugins/schedules/engine.ts';
import { identify } from '../src/engine/leftovers.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import type { AgentAdapter } from '../src/engine/agents/agent.ts';
import type { Item, TeamItem } from '../src/protocol/index.ts';
import { agentThat, eventually, firstOf, folder, naming, online, openTrusted, replaced, start, stop, until, type TestClient } from './engine-client.ts';

// Scheduled runs in a real engine, with a clock that the test sets.

const part = { manifest, contract };
const HOUR = 60 * 60 * 1000;
const clock = { ahead: 0, now: () => Date.now() + clock.ahead, zone: () => 'UTC', every: (look: () => Promise<void>) => {
  const timer = setInterval(() => void look(), 20);
  return () => clearInterval(timer);
} };
const everyHour: When = { kind: 'hours', every: 1, between: null, days: [1, 2, 3, 4, 5, 6, 7] };

// Five past the hour, so that the next one is far away.
beforeEach(() => void (clock.ahead = (65 - new Date().getUTCMinutes()) * 60_000));

/** A jump is sleep, and half a minute later what is due begins. */
async function later(time: number) {
  clock.ahead += time;
  await new Promise((resolve) => setTimeout(resolve, 60));
  clock.ahead += 31_000;
}

async function again({ idleTime, pace = 0, plugin = schedulesPlugin(clock), agent }: { idleTime?: number; pace?: number; plugin?: ReturnType<typeof schedulesPlugin>; agent?: AgentAdapter } = {}) {
  stop();
  const copies = new ScriptedCopies(0);
  await start(0, agent ?? new FakeAgent(pace, 'fake', copies), idleTime, () => copies, [plugin]);
  const client = await online();
  await eventually(() => expect(client.state.agents.map(({ id }) => id)).toEqual(['fake']));
  return client;
}

const written = (projectId: string, text: string) => ({ name: 'Packages', text, projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'edits', limit: null, when: everyHour });

async function make(client: TestClient, text = 'Look for old packages', isOn = true) {
  const projectId = await openTrusted(client, folder);
  const { scheduleId } = await client.call(part, 'save', { ...written(projectId, text) });
  if (isOn) await client.call(part, 'turn', { scheduleId, isOn });
  return scheduleId;
}

/** The schedule as a window has it now. */
const last = async (client: TestClient) => {
  const values = await client.watch(part, 'list', {});
  return () => values.at(-1)!.schedules[0]!;
};

test('a run is an ordinary chat that knows its schedule, and what is always allowed in one counts in the next', async () => {
  const client = await again();
  const scheduleId = await make(client, 'Ask for approval', false);
  const shown = await last(client);
  const { chatId } = await client.call(part, 'runNow', { scheduleId });
  await until(client, chatId, 'Asks for approval');
  expect(client.chat(chatId).chat).toMatchObject({ schedule: { id: scheduleId, name: 'Packages' }, modeId: 'edits', limit: null });
  expect(client.chat(chatId).chat.title).toMatch(/^Packages, \d+ \w+, \d\d:\d\d$/);

  // The next time comes while nobody answered.
  await client.call(part, 'turn', { scheduleId, isOn: true });
  await later(HOUR);
  await eventually(() => expect(shown()).toMatchObject({ needsUser: true, due: { waits: { kind: 'run', chatId, isAsking: true } } }));
  expect(client.state.chats.size).toBe(1);

  const item = client.chat(chatId).items.find((one): one is Extract<Item, { kind: 'approval' }> => one.kind === 'approval')!;
  await client.ask('answerApproval', { ...naming(item), allowed: true, forProject: true });
  await eventually(() => expect(client.state.chats.size).toBe(2));
  const next = shown().lastRun!.chatId;
  expect(next).not.toBe(chatId);
  await eventually(() => expect(client.chat(next).turns.at(-1)).toMatchObject({ state: 'done' }));
  expect(client.chat(next).items.map(({ kind }) => kind)).not.toContain('approval');
  expect(shown()).toMatchObject({ needsUser: false, due: null });
});

test('a run lasts until its team is done: no second run beside it, also not while it waits for the user', async () => {
  let chats: Host['chats'];
  const real = schedulesPlugin(clock);
  const client = await again({ pace: 5, plugin: { ...real, start: (host) => ((chats = host.chats), real.start(host)) } });
  const scheduleId = await make(client, 'Share a garden, with a team');
  const shown = await last(client);
  const runs = () => [...client.state.chats.values()].filter(({ chat }) => chat.schedule);
  const { chatId } = await client.call(part, 'runNow', { scheduleId });
  await eventually(() => expect(client.chat(chatId).turns.at(-1)?.state).toBe('done'));
  await client.ask('sendMessage', { chatId, text: 'Now with a team: approval' }); // Only the user can want one.
  await until(client, chatId, 'Proposes a team');
  expect(chats!.now(chatId)).toBe('asking');
  const said: string[] = [];
  void chats!.afterTurn(chatId).then((turn) => said.push(`${chats.get(chatId)!.team!.state} ${turn.number}`));
  const card = client.chat(chatId).items.find((item): item is TeamItem => item.kind === 'team')!;
  await client.ask('answerTeam', { ...naming(card), answer: { workers: card.workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId })), mode: card.mode, withReview: true }, text: null });
  await until(client, chatId, 'Asks for approval');

  // The lead is done with its turn, and the next time comes.
  await later(HOUR);
  await eventually(() => expect(shown().due?.waits).toMatchObject({ kind: 'run', chatId, isAsking: false }));
  // The others got as far as they can without the one that asks.
  await eventually(() => expect(chats!.now(chatId)).toBe('asking'));
  await eventually(() => expect(shown()).toMatchObject({ needsUser: true, due: { waits: { kind: 'run', chatId, isAsking: true } } }));
  expect(client.chat(chatId).turns.at(-1)!.state).toBe('done');
  expect([runs().length, said]).toEqual([1, []]);

  const item = client.chat(chatId).team!.workers.flatMap(({ items }) => items).find((one) => one.kind === 'approval' && one.state === 'open')!;
  await client.ask('answerApproval', { ...naming(item), allowed: true });
  await eventually(() => expect(runs()).toHaveLength(2));
  const [first, second] = runs().sort((a, b) => a.chat.createdAt - b.chat.createdAt);
  expect(first!.chat.team!.state).toBe('done');
  // The last turn of the lead, in which it says what the team did.
  const end = first!.turns.at(-1)!;
  expect(end.number).toBeGreaterThan(1);
  expect(second!.chat.createdAt).toBeGreaterThanOrEqual(end.endedAt!);
  expect(said).toEqual([`done ${end.number}`]);
});

test('the engine stays for a schedule that is on, starts its chat without any window, and ends when it is off', async () => {
  const client = await again({ idleTime: 100 });
  const scheduleId = await make(client);
  expect(client.state.plugins.find(({ id }) => id === 'schedules')!.running).toEqual(['1 schedule is on']);
  client.close();
  await new Promise((resolve) => setTimeout(resolve, 600));
  await later(HOUR);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(replaced).not.toHaveBeenCalled();
  const back = await online();
  expect([...back.state.chats.values()].map(({ chat }) => chat.schedule?.id)).toEqual([scheduleId]);
  await eventually(() => expect([...back.state.chats.values()][0]!.turns.at(-1)!.state).toBe('done'));
  await back.call(part, 'turn', { scheduleId, isOn: false });
  back.close();
  await eventually(() => expect(replaced).toHaveBeenCalled());
});

test('without trust, or with an agent that is signed out, it waits and starts by itself once that is solved', async () => {
  const problem = { code: 'agent-not-signed-in' as const, message: 'Nobody is signed in.', fix: null };
  let isOut = false;
  const fake = new FakeAgent(0);
  const agent: AgentAdapter = { run: (...all) => fake.run(...all), describe: async () => ({ ...(await fake.describe()), problem: isOut ? problem : null }) };
  const client = await again({ agent });
  const { projectId } = await client.ask('addProject', { folder });
  const { scheduleId } = await client.call(part, 'save', written(projectId, 'Look around'));
  await client.call(part, 'turn', { scheduleId, isOn: true });
  const shown = await last(client);
  await later(HOUR);
  await eventually(() => expect(shown()).toMatchObject({ needsUser: true, due: { waits: { kind: 'problem', problem: { code: 'not-trusted' } } } }));
  expect(client.state.chats.size).toBe(0);
  const { id, brings } = firstOf(client, projectId);
  await client.ask('trustRepository', { repositoryId: id, brings });
  await eventually(() => expect(client.state.chats.size).toBe(1));

  await eventually(() => expect(client.chat(shown().lastRun!.chatId).turns.at(-1)!.state).toBe('done'));
  client.close();
  isOut = true;
  const second = await again({ agent });
  const now = await last(second);
  await later(HOUR);
  await eventually(() => expect(now()).toMatchObject({ due: { waits: { problem } } }));
  isOut = false;
  await later(6 * 60_000);
  await eventually(() => expect(second.state.chats.size).toBe(2));
});

/** The engine is killed at this step of the plugin: right before it is stored or started, or right after. */
function killedAt(step: number, isAfter: boolean) {
  const world = { isDead: false, steps: 0 };
  const count = <T>(work: () => T): T => {
    if (world.isDead) throw new Error('dead');
    const isIt = ++world.steps === step;
    if (isIt && !isAfter) {
      world.isDead = true;
      throw new Error('dead');
    }
    const value = work();
    if (isIt) {
      world.isDead = true;
      throw new Error('dead');
    }
    return value;
  };
  const plugin = schedulesPlugin(clock);
  const start = (host: Host) => plugin.start({
    ...host,
    fault: () => {},
    store: { ...host.store, write: (changes) => count(() => host.store.write(changes)) },
    chats: {
      ...host.chats,
      of: (messageId) => (world.isDead ? undefined : host.chats.of(messageId)),
      start: async (...all) => {
        if (world.isDead) throw new Error('dead');
        const isIt = ++world.steps === step;
        if (isIt) world.isDead = true;
        if (isIt && !isAfter) throw new Error('dead');
        const chatId = await host.chats.start(...all);
        if (isIt) throw new Error('dead');
        return chatId;
      },
    },
  });
  return { world, plugin: { ...plugin, start } };
}

test('killed at any step of a start, the next engine has one chat and one run for that time', async () => {
  let client = await again();
  const scheduleId = await make(client);
  let chats = 0;
  let deaths = 0;
  for (let step = 1, isReached = true; isReached; step++) {
    for (const isAfter of [false, true]) {
      client.close();
      const { world, plugin } = killedAt(step, isAfter);
      client = await again({ plugin });
      chats++;
      await later(HOUR);
      await eventually(() => expect(world.isDead || client.state.chats.size === chats).toBe(true));
      isReached = world.isDead;
      if (isReached) deaths++;
      client.close();

      client = await again();
      clock.ahead += 31_000;
      const [runs, list] = [await client.watch(part, 'runs', { scheduleId }), await client.watch(part, 'list', {})];
      await eventually(() => expect([step, isAfter, client.state.chats.size, runs.at(-1)!.runs.length, list.at(-1)!.schedules[0]!.due]).toEqual([step, isAfter, chats, chats, null]));
      await new Promise((resolve) => setTimeout(resolve, 100)); // Nothing more comes.
      expect(client.state.chats.size).toBe(chats);
      expect(new Set(runs.at(-1)!.runs.map(({ chatId }) => chatId)).size).toBe(chats);
    }
  }
  expect(deaths).toBeGreaterThanOrEqual(6);
}, 60_000);

test('what a run leaves running ends with its turn', async () => {
  const client = await again();
  const place = join(folder, 'pid');
  const scheduleId = await make(client, `Go.\nleave running: sh -c 'echo $$ > ${place}; exec sleep 90'`, false);
  const { chatId } = await client.call(part, 'runNow', { scheduleId });
  await until(client, chatId, 'Done');
  expect(identify(Number(readFileSync(place, 'utf8')))).toBeNull();
  expect(client.chat(chatId)).not.toHaveProperty('programs');
});

test('a run never begins a team, also when new chats do that by themselves, and has no tool for it', async () => {
  const tools: string[][] = [];
  const agent = agentThat((input) => (tools.push(input.tools!.map(({ name }) => name)), Promise.resolve()));
  const client = await again({ agent });
  await client.ask('setWithSpecialists', { withSpecialists: 'itself' });
  const scheduleId = await make(client, 'Share a garden, with a team', false);
  const { chatId } = await client.call(part, 'runNow', { scheduleId });
  await eventually(() => expect(client.chat(chatId).turns.at(-1)?.state).toBe('done'));
  expect(tools[0]).not.toContain('propose_team');
  expect(tools[0]).not.toContain('ask_specialist'); // Nobody sees that it asks, or stops it.
  await client.ask('sendMessage', { chatId, text: 'Now with a team' }); // The user is there.
  await eventually(() => expect(tools).toHaveLength(2));
  expect(tools[1]).toContain('propose_team');
  expect(tools[1]).toContain('ask_specialist');
});
