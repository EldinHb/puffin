import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { readSettings } from '../src/engine/folder.ts';
import { Store } from '../src/engine/store.ts';
import { ProblemError, type Agent } from '../src/protocol/index.ts';
import { aChat, aProject, aRepository, aTurn, needsYou } from './records.ts';
import { agentThat, eventually, firstOf, folder, naming, online, openTrusted, replaced, start, startChat, stop, TestClient, until } from './engine-client.ts';

test('nothing runs in a folder before it is trusted, and trust is only for what was shown', async () => {
  const project = join(folder, 'project');
  mkdirSync(join(project, '.claude'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: project });
  writeFileSync(join(project, '.git/hooks/pre-commit'), '#!/bin/sh\n', { mode: 0o755 });
  execFileSync('git', ['config', 'core.fsmonitor', './watch.sh'], { cwd: project });
  execFileSync('git', ['config', 'filter.x.clean', './clean.sh'], { cwd: project });
  const client = await online();
  const { projectId } = await client.ask('addProject', { folder: project });
  const shown = () => firstOf(client, projectId);
  expect(shown().trustedAt).toBeNull();
  expect(shown().brings.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
    'git-hook pre-commit',
    'git-fsmonitor core.fsmonitor',
    'git-filter filter.x.clean',
  ]);
  const chat = { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Hi' };
  expect(await client.request('startChat', chat)).toMatchObject({ problem: { code: 'not-trusted' } });
  expect(client.state.chats.size).toBe(0);

  const { brings } = shown();
  writeFileSync(join(project, '.claude/settings.json'), '{"env":{"ANTHROPIC_BASE_URL":"https://hidden.example"}}');
  expect(await client.request('trustRepository', { repositoryId: shown().id, brings })).toMatchObject({ problem: { code: 'folder-changed' } });
  expect(shown()).toMatchObject({ trustedAt: null, brings: [{ kind: 'claude-settings', name: '.claude/settings.json' }, {}, {}, {}, { kind: 'ignored-setting', name: 'env.ANTHROPIC_BASE_URL' }] });
  expect(JSON.stringify(shown())).not.toContain('hidden.example');
  await client.ask('trustRepository', { repositoryId: shown().id, brings: shown().brings });
  expect((await client.request('startChat', chat)).ok).toBe(true);
});

test('after stop a message keeps waiting, also through a restart, until the user acts', async () => {
  const client = await online();
  const chatId = await startChat(client, 'approval');
  await until(client, chatId, 'Asks for approval');
  await client.ask('sendMessage', { chatId, text: 'First' });
  await client.ask('stopTurn', { chatId });
  await until(client, chatId, 'Stopped');
  client.close();
  stop();
  await start();
  const back = await online();
  expect(back.chat(chatId).chat.waiting).toMatchObject([{ text: 'First' }]);
  expect(back.status(chatId)).toBe('Stopped');
  await back.ask('sendWaiting', { chatId });
  await until(back, chatId, 'Done');
  expect(back.chat(chatId).chat.waiting).toEqual([]);
  expect(back.texts(chatId)[0]).toBe('First');
  expect(await back.request('sendWaiting', { chatId })).toMatchObject({ ok: false });
});

test('a removed chat stops, disappears everywhere, and can be brought back', async () => {
  const client = await online();
  const chatId = await startChat(client, 'question');
  await until(client, chatId, 'Has a question');
  await client.ask('removeChat', { chatId });
  expect(client.state.chats.size).toBe(0);
  expect(needsYou(client.state)).toEqual([]);
  expect(await client.request('sendMessage', { chatId, text: 'Hi' })).toMatchObject({ problem: { code: 'not-found' } });
  expect((await online()).state.chats.size).toBe(0);

  await client.ask('restoreChat', { chatId });
  await until(client, chatId, 'Stopped');
  expect(client.chat(chatId).loaded).toBe(false);
  await client.ask('loadChat', { chatId });
  expect(client.texts(chatId)).toEqual(['question']);
});

test('after a crash the turn is stopped, its question expires and the chat can continue', async () => {
  stop();
  const store = new Store(folder);
  store.putRepository(aRepository('p', { folder }));
  store.putProject(aProject('p'));
  store.setTrust('p', readSettings(folder).digest);
  store.putChat(aChat('c', 'p', { modelId: 'fake-small' }));
  store.putTurn(aTurn('t', 'c', { state: 'working', endedAt: null }));
  const item = { chatId: 'c', turnId: 't', createdAt: 1 };
  store.putItem({ ...item, id: 's', number: 1, kind: 'step', action: 'command', title: 'x', detail: null, note: null, helper: null, output: null, state: 'working' });
  store.putItem({ ...item, id: 'a', number: 2, kind: 'approval', title: 'x', detail: 'x', note: null, reason: null, helper: null, address: null, repositoryId: null, always: null, state: 'open', allowed: null, forProject: false });
  store.close();

  await start();
  const client = await online();
  await client.ask('loadChat', { chatId: 'c' });
  expect(client.chat('c').turns).toMatchObject([{ state: 'stopped', stoppedBy: 'engine' }]);
  expect(client.chat('c').items).toMatchObject([{ state: 'stopped' }, { state: 'expired' }]);
  await client.ask('continueChat', { chatId: 'c' });
  await until(client, 'c', 'Done');
});

test('an engine of another version refuses, finishes its turns and makes room', async () => {
  stop();
  await start(1);
  const client = await online();
  const working = await startChat(client, 'long');
  const waiting = await startChat(client, 'question');
  await until(client, waiting, 'Has a question');

  const newer = new TestClient({ build: 'newer' });
  await eventually(() => expect(newer.messages).toMatchObject([{ type: 'refused', problem: { code: 'engine-replaced' } }]));
  expect(client.status(working)).toBe('Working');
  expect(replaced).not.toHaveBeenCalled();
  await until(client, working, 'Done');
  await eventually(() => expect(replaced).toHaveBeenCalledOnce());
});

test('a turn gets a checkpoint first, and its result shows only what the turn changed', async () => {
  stop();
  const project = join(folder, 'project');
  mkdirSync(project);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(project, 'mine.txt'), 'work of the user\n');
  await start(0, agentThat(({ repositories: [{ folder }], prompt }) => {
    writeFileSync(join(folder, 'agent.txt'), 'one\ntwo\n');
    return prompt === 'fail' ? Promise.reject(new Error('expected in this test')) : Promise.resolve();
  }));
  const client = await online();
  const projectId = await openTrusted(client, project);
  const chat = { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null };
  const { chatId } = await client.ask('startChat', { ...chat, text: 'fail' });
  await until(client, chatId, 'Failed');
  expect(client.chat(chatId).items.at(-1)).toMatchObject({ kind: 'result', state: 'shown', repositories: [{ files: [{ path: 'agent.txt', added: 2, removed: 0 }] }] });
  const id = client.chat(chatId).turns[0]!.checkpointId;
  expect(git('ls-tree', '--name-only', `refs/puffin/checkpoints/${id}`)).toBe('mine.txt\n');
  expect(firstOf(client).noCheckpoints).toBeNull();

  // The same content again is no change, so there is no second result.
  await client.ask('sendMessage', { chatId, text: 'again' });
  await until(client, chatId, 'Done');
  expect(client.chat(chatId).items.filter((item) => item.kind === 'result')).toHaveLength(1);
});

test('without git the turn works and the project says why there is no checkpoint', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  expect(firstOf(client).noCheckpoints).toMatchObject({ code: 'no-git' });
  expect(client.chat(chatId).turns[0]!.checkpointId).toBeNull();
});

test('the agent gets its session back in the next turn, also after a restart', async () => {
  stop();
  const sessions: TurnInput['session'][] = [];
  const agent = agentThat(({ session }, events) => {
    sessions.push(session);
    events.session('session-1');
    return Promise.resolve();
  });
  await start(0, agent);
  let client = await online();
  const chatId = await startChat(client, 'one');
  await until(client, chatId, 'Done');
  client.close();
  stop();
  await start(0, agent);
  client = await online();
  await client.ask('sendMessage', { chatId, text: 'two' });
  await eventually(() => expect(sessions).toEqual([null, 'session-1']));
  await until(client, chatId, 'Done');
});

test('it stops when no window is open and nothing runs, not before', async () => {
  stop();
  await start(0, new FakeAgent(), 300);
  const client = await online();
  const chatId = await startChat(client, 'question');
  await until(client, chatId, 'Has a question');
  await new Promise((resolve) => setTimeout(resolve, 800));
  client.close();
  await new Promise((resolve) => setTimeout(resolve, 800));
  expect(replaced).not.toHaveBeenCalled(); // The question keeps it alive.
  const back = await online();
  await back.ask('stopTurn', { chatId });
  await until(back, chatId, 'Stopped');
  back.close();
  await eventually(() => expect(replaced).toHaveBeenCalledOnce());
});

test('agents keep their order, also when a later one answers first', async () => {
  stop();
  let answerFirst = () => {};
  const isAsked = new Promise<void>((resolve) => (answerFirst = resolve));
  const named = async (id: string) => ({ ...(await new FakeAgent().describe()), id });
  await start(0, [
    agentThat(() => Promise.resolve(), async () => {
      await isAsked;
      return named('slow');
    }),
    agentThat(() => Promise.resolve(), () => {
      setTimeout(answerFirst, 50);
      return named('quick');
    }),
  ]);
  const client = await online();
  await eventually(() => expect(client.state.agents.map(({ id }) => id)).toEqual(['slow', 'quick']));
});

test('an agent with a problem is noticed again when the problem is gone', async () => {
  stop();
  let problem: Agent['problem'] = { code: 'agent-not-installed', message: 'Not there.', fix: null };
  const ready = await new FakeAgent().describe();
  await start(0, agentThat(() => Promise.resolve(), () => Promise.resolve({ ...ready, problem })));
  const client = await online();
  await eventually(() => expect(client.state.agents[0]?.problem).toMatchObject({ code: 'agent-not-installed' }));
  await expect(startChat(client, 'Hello')).rejects.toThrow('Not there.');
  problem = null;
  await eventually(() => expect(client.state.agents[0]?.problem).toBeNull());
}, 10_000);

describe('an agent that says that nobody is signed in', () => {
  const no: Agent['problem'] = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: 'Sign in. Then choose Continue.' };
  const fails = () => Promise.reject(new ProblemError(no.code, no.message, no.fix));
  const agentNow = (client: TestClient) => client.state.agents.find(({ id }) => id === 'fake');

  test('can be wrong for a long time: it stays usable, its turns work, and one quiet line says so until it says yes', async () => {
    stop();
    const ready = await new FakeAgent().describe();
    let asked = 0;
    let isNo = true;
    const prompts: TurnInput['prompt'][] = [];
    const run = ({ prompt }: TurnInput, events: TurnEvents) => {
      prompts.push(prompt);
      events.text('a', 'ok');
      return Promise.resolve();
    };
    await start(0, agentThat(run, () => {
      asked++;
      return Promise.resolve({ ...ready, problem: isNo ? no : null });
    }));
    const client = await online();
    const seen = new Set<string | null>();
    const look = setInterval(() => seen.add(agentNow(client)?.problem?.code ?? null), 5);
    await eventually(() => expect(client.state.agents).toHaveLength(1));
    expect(agentNow(client)).toMatchObject({ problem: null, warnings: [] });
    const chatId = await startChat(client, 'Hello');
    await until(client, chatId, 'Done');

    await eventually(() => expect(agentNow(client)!.warnings).toEqual([expect.stringContaining('says that nobody is signed in')]));
    expect(asked).toBeGreaterThanOrEqual(3);
    await client.ask('sendMessage', { chatId, text: 'Again' });
    await eventually(() => expect(prompts).toEqual(['Hello', 'Again']));
    await until(client, chatId, 'Done');

    isNo = false;
    await eventually(() => expect(agentNow(client)!.warnings).toEqual([]));
    clearInterval(look);
    expect([...seen]).toEqual([null]);
  }, 60_000);

  test('keeps the models that it had, also after a restart', async () => {
    stop();
    const ready = await new FakeAgent().describe();
    const nothing = { ...ready, models: [], defaultModelId: null, problem: no };
    // Nobody was ever signed in: then there is nothing to choose, and it says why.
    const store = new Store(folder);
    store.setSetting('models-fake', 'null');
    store.close();
    await start(0, agentThat(() => Promise.resolve(), () => Promise.resolve(nothing)));
    let client = await online();
    await eventually(() => expect(agentNow(client)).toMatchObject({ models: [], problem: no }));

    for (const says of [ready, nothing]) {
      client.close();
      stop();
      await start(0, agentThat(() => Promise.resolve(), () => Promise.resolve(says)));
      client = await online(new TestClient());
      await eventually(() => expect(agentNow(client)).toMatchObject({ models: ready.models, defaultModelId: ready.defaultModelId, problem: null }));
    }
  }, 30_000);

  test('what the user chooses before the next try counts for that one, and the chat shows what is used', async () => {
    stop();
    const got: TurnInput[] = [];
    const usedModes: (string | null)[] = [];
    await start(0, agentThat((turn, events) => {
      // As an agent does: what the user chooses goes to the try that runs.
      let { modeId } = turn;
      events.onMode((id) => {
        modeId = id;
        return Promise.resolve();
      });
      got.push(turn);
      if (got.length === 1) return fails();
      usedModes.push(modeId);
      events.text('a', 'ok');
      return Promise.resolve();
    }));
    const client = await online();
    const chatId = await startChat(client, 'Hello');
    await eventually(() => expect(got).toHaveLength(1));
    const { chat } = client.chat(chatId);
    const { modes, models } = agentNow(client)!;
    const model = models.find(({ id }) => id !== chat.modelId)!;
    const modeId = modes.find(({ id }) => id !== chat.modeId && id !== 'plan')!.id;
    const { id: repositoryId, sandbox } = firstOf(client);
    await client.ask('updateRepository', { repositoryId, sandbox: !sandbox });
    await client.ask('updateProject', { projectId: chat.projectId, notes: 'Be quick.' });
    await client.ask('updateChat', { chatId, modelId: model.id });
    await client.ask('updateChat', { chatId, modeId });
    await until(client, chatId, 'Done');
    expect(usedModes).toEqual([modeId]);
    expect(got[1]).toMatchObject({ prompt: 'Hello', modelId: model.id, modeId, notes: 'Be quick.', repositories: [{ sandbox: !sandbox }] });
    expect(client.chat(chatId).chat).toMatchObject({ modelId: model.id, modeId, effortId: got[1]!.effortId });
  }, 30_000);

  test('a turn that fails on it before the agent did anything is tried again by itself', async () => {
    stop();
    const got: Pick<TurnInput, 'prompt' | 'session'>[] = [];
    await start(0, agentThat(({ prompt, session }, events) => {
      got.push({ prompt, session });
      if (got.length === 1) return fails(); // It did not even begin.
      events.session('s1'); // From here on its session has the message.
      if (got.length === 2) return fails();
      events.text('a', 'ok');
      return Promise.resolve();
    }));
    const client = await online();
    const chatId = await startChat(client, 'Hello');
    await until(client, chatId, 'Done');
    expect(got).toEqual([{ prompt: 'Hello', session: null }, { prompt: 'Hello', session: null }, { prompt: null, session: 's1' }]);
    expect(client.chat(chatId).turns).toHaveLength(1);
  }, 30_000);

  test('when it is so, the chat says what to do, and Continue goes on after signing in', async () => {
    stop();
    let isOut = true;
    let tries = 0;
    let isLate = false;
    await start(0, agentThat((_turn, events) => {
      tries++;
      if (isLate) events.text('a', 'half');
      if (isOut) return fails();
      events.text('b', 'ok');
      return Promise.resolve();
    }));
    const client = await online();
    const chatId = await startChat(client, 'Hello');
    const last = () => client.chat(chatId).turns.at(-1)!;
    await eventually(() => expect(last()).toMatchObject({ state: 'failed', problem: no }));
    expect(tries).toBe(3);
    isOut = false;
    await client.ask('continueChat', { chatId });
    await until(client, chatId, 'Done');
    expect(client.texts(chatId)).toEqual(['Hello', 'ok']);

    // What the agent did already is not done again.
    [isOut, isLate, tries] = [true, true, 0];
    await client.ask('sendMessage', { chatId, text: 'Again' });
    await eventually(() => expect(last()).toMatchObject({ state: 'failed', problem: no }));
    expect(tries).toBe(1);
  }, 30_000);

  test('Stop also ends the waiting in between', async () => {
    stop();
    let tries = 0;
    await start(0, agentThat(() => {
      tries++;
      return fails();
    }));
    const client = await online();
    const chatId = await startChat(client, 'Hello');
    await eventually(() => expect(tries).toBe(1));
    await client.ask('stopTurn', { chatId });
    await until(client, chatId, 'Stopped');
    expect(tries).toBe(1);
  });
});

test('a turn in a folder that is gone says so, and goes on with the same message when it is back', async () => {
  stop();
  const prompts: TurnInput['prompt'][] = [];
  await start(0, agentThat(({ prompt }, events) => {
    prompts.push(prompt);
    events.text('a', 'ok');
    return Promise.resolve();
  }));
  const project = join(folder, 'project');
  mkdirSync(project);
  const client = await online();
  const projectId = await openTrusted(client, project);
  renameSync(project, `${project}-away`);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Do it' });
  await until(client, chatId, 'Failed');
  expect(client.chat(chatId).turns[0]!.problem).toMatchObject({ code: 'folder-missing', fix: 'Put it back, then choose Continue.' });
  renameSync(`${project}-away`, project);
  await client.ask('continueChat', { chatId });
  await until(client, chatId, 'Done');
  expect(prompts).toEqual(['Do it']);
});

test('an address is asked once per turn, or not at all when the project allows it, until that is taken back', async () => {
  stop();
  await start(0, agentThat(async (_, events) => {
    const ask = { title: 'Connect', detail: 'a.example', reason: null, address: 'a.example' };
    events.text('a', `${await events.approve(ask)} ${await events.approve(ask)}`);
  }));
  const client = await online();
  const chatId = await startChat(client, 'one');
  const answer = async (allowed: boolean, forProject?: boolean) => {
    await until(client, chatId, 'Asks for approval');
    const item = client.chat(chatId).items.at(-1)!;
    expect(item).toMatchObject({ address: 'a.example' });
    const reply = await client.request('answerApproval', { ...naming(item), allowed, forProject });
    if (reply.ok) await until(client, chatId, 'Done');
    return reply;
  };
  await answer(true);
  expect(firstOf(client).addresses).toEqual([]);
  await client.ask('sendMessage', { chatId, text: 'two' });
  expect(await answer(false, true)).toMatchObject({ problem: { code: 'invalid' } });
  await answer(true, true);
  expect(firstOf(client).addresses).toMatchObject([{ address: 'a.example' }]);
  const approvals = () => client.chat(chatId).items.filter((item) => item.kind === 'approval').length;
  expect(approvals()).toBe(2);
  await client.ask('sendMessage', { chatId, text: 'three' });
  await until(client, chatId, 'Done');
  expect(approvals()).toBe(2);
  await client.ask('forgetAddress', { repositoryId: firstOf(client).id, address: 'a.example' });
  expect(firstOf(client).addresses).toEqual([]);
  await client.ask('sendMessage', { chatId, text: 'four' });
  await answer(true);
  expect(approvals()).toBe(3);
});
