import { expect, test } from 'vitest';
import { AUTO_TURNED_OFF, type AgentAdapter } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { ProblemError, type AgentModel, type PlanItem } from '../src/protocol/index.ts';
import { Store } from '../src/engine/store.ts';
import { agentThat, eventually, firstOf, folder, naming, online, openTrusted, start, startChat, stop, until, type TestClient } from './engine-client.ts';

const modeOf = (client: TestClient, chatId: string) => client.chat(chatId).chat.modeId;
const last = (client: TestClient, chatId: string) => client.chat(chatId).items.at(-1)!;
const chat = async (client: TestClient, text: string, modeId?: string, modelId = 'fake-large') => {
  const projectId = await openTrusted(client, folder);
  return (await client.ask('startChat', { projectId, agentId: 'fake', modelId, effortId: null, modeId, text })).chatId;
};

test('a chat starts in “Accept edits”, or in the mode that the user chose for new chats, also after a restart', async () => {
  let client = await online();
  expect(client.state.agents[0]).toMatchObject({ defaultModeId: 'edits', modes: [{ id: 'ask' }, { id: 'edits' }, { id: 'plan' }, { id: 'auto' }, { id: 'guarded' }, { id: 'full' }] });
  expect(modeOf(client, await startChat(client, 'Hello'))).toBe('edits');
  await client.ask('setDefaultMode', { agentId: 'fake', modeId: 'auto' });
  expect(client.state.agents[0]!.defaultModeId).toBe('auto');
  expect(await client.request('setDefaultMode', { agentId: 'fake', modeId: 'nothing' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });

  stop();
  await start();
  client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  expect(modeOf(client, await chat(client, 'Hello'))).toBe('auto');
  expect(modeOf(client, await chat(client, 'Hello', 'ask'))).toBe('ask');
  // This model has no Auto. It then starts in the most careful one.
  expect(modeOf(client, await chat(client, 'Hello', undefined, 'fake-small'))).toBe('ask');
});

test('a mode that the model does not have is refused with the reason, and another model puts the mode on the most careful one', async () => {
  const client = await online();
  await client.ask('setDefaultMode', { agentId: 'fake', modeId: 'full' });
  const chatId = await chat(client, 'Hello', 'auto');
  await until(client, chatId, 'Done');
  expect(await client.request('startChat', { projectId: client.state.projects[0]!.id, agentId: 'fake', modelId: 'fake-small', effortId: null, modeId: 'auto', text: 'x' })).toMatchObject({
    ok: false, problem: { message: 'Fake Small cannot judge by itself what is safe.' },
  });
  await client.ask('updateChat', { chatId, modelId: 'fake-small' });
  expect(client.chat(chatId).chat).toMatchObject({ modelId: 'fake-small', modeId: 'ask' });
  expect(await client.request('updateChat', { chatId, modeId: 'auto', title: 'New' })).toMatchObject({ ok: false });
  expect(client.chat(chatId).chat).toMatchObject({ modeId: 'ask', title: 'Hello' });
});

test('another mode counts during the turn, and a question that is open stays', async () => {
  const client = await online();
  const chatId = await chat(client, 'Hello', 'ask');
  await until(client, chatId, 'Asks for approval');
  expect(last(client, chatId)).toMatchObject({ title: 'Change a file' });
  await client.ask('updateChat', { chatId, modeId: 'edits' });
  expect(client.status(chatId)).toBe('Asks for approval');
  await client.ask('answerApproval', { ...naming(last(client, chatId)), allowed: true });
  await until(client, chatId, 'Done');
  expect(client.chat(chatId).items.filter(({ kind }) => kind === 'approval')).toHaveLength(1);
});

test('when the agent refuses a mode, the chat keeps the one it has; what the agent changes itself is shown', async () => {
  let finish = () => {};
  stop();
  await start(0, agentThat((_, events) => {
    events.onMode(() => Promise.reject(new ProblemError('agent-failed', 'Not now.')));
    events.mode('plan');
    return new Promise((resolve) => (finish = resolve));
  }));
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await eventually(() => expect(modeOf(client, chatId)).toBe('plan'));
  expect(await client.request('updateChat', { chatId, modeId: 'full' })).toMatchObject({ ok: false, problem: { message: 'Not now.' } });
  expect(modeOf(client, chatId)).toBe('plan');
  finish();
  await until(client, chatId, 'Done');
  await client.ask('updateChat', { chatId, modeId: 'full' });
  expect(modeOf(client, chatId)).toBe('full');
});

test('a plan can be changed, and is carried out in the mode that the user chooses', async () => {
  const client = await online();
  const chatId = await chat(client, 'Hello', 'plan');
  const plan = async (count: number) => {
    const plans = () => client.chat(chatId).items.filter((item): item is PlanItem => item.kind === 'plan');
    await eventually(() => expect(plans()).toHaveLength(count));
    expect(client.status(chatId)).toBe('Has a plan');
    return naming(plans().at(-1)!);
  };
  await client.ask('answerPlan', { ...(await plan(1)), modeId: null, text: 'Use Oslo' });
  const second = await plan(2);
  expect(last(client, chatId)).toMatchObject({ text: expect.stringContaining('Use Oslo') as unknown });
  expect(await client.request('answerPlan', { ...second, modeId: 'plan', text: null })).toMatchObject({ ok: false });
  expect(await client.request('answerApproval', { ...second, allowed: true })).toMatchObject({ ok: false });
  expect(modeOf(client, chatId)).toBe('plan');
  await client.ask('answerPlan', { ...second, modeId: 'edits', text: null });
  await until(client, chatId, 'Done');
  expect(modeOf(client, chatId)).toBe('edits');
  expect(client.chat(chatId).items.some((item) => item.kind === 'step' && item.action === 'edit')).toBe(true);
});

test('a push asks in Ask and Accept edits, and goes without a question of Puffin in Auto and Full access', async () => {
  const client = await online();
  for (const mode of ['ask', 'edits']) await until(client, await chat(client, 'push', mode), 'Asks for approval');
  for (const mode of ['auto', 'full']) await until(client, await chat(client, 'push', mode), 'Done');
});

test('the sandbox is off until the user turns it on, and the agent hears of it in the next turn', async () => {
  const seen: { sandbox: boolean; modeId: string | null }[] = [];
  stop();
  await start(0, agentThat(({ repositories: [{ sandbox }], modeId }) => Promise.resolve(void seen.push({ sandbox, modeId }))));
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  await client.ask('updateRepository', { repositoryId: firstOf(client).id, sandbox: true });
  expect(firstOf(client).sandbox).toBe(true);
  await client.ask('sendMessage', { chatId, text: 'Again' });
  await eventually(() => expect(seen).toEqual([{ sandbox: false, modeId: 'edits' }, { sandbox: true, modeId: 'edits' }]));
});

test('chats and repositories of before this version keep loading, with “Accept edits” and without the sandbox', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  const { chat: body } = client.chat(chatId);
  const known = firstOf(client);
  stop();
  const store = new Store(folder);
  const without = (record: object, field: string) => JSON.parse(JSON.stringify({ ...record, [field]: undefined })) as never;
  store.putChat(without(body, 'modeId'));
  store.putRepository(without(known, 'sandbox'));
  store.close();
  await start();
  const again = await online();
  expect(modeOf(again, chatId)).toBe('edits');
  expect(firstOf(again)).toMatchObject({ sandbox: false, folder: known.folder });
});

test('a yes for the chat counts only there and with the safeguards, stands with the other choices, and goes with the chat', async () => {
  let client = await online();
  const projectId = await openTrusted(client, folder);
  // Only a model without an Auto of its own has this mode.
  const safeguarded = async () => (await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-small', effortId: null, modeId: 'guarded', text: 'push the own branch' })).chatId;
  const asked = (chatId: string) => client.chat(chatId).items.filter((item) => item.kind === 'approval');
  const chatId = await safeguarded();
  await until(client, chatId, 'Asks for approval');
  expect(asked(chatId)[0]).toMatchObject({ forChat: 'pushes to acme/garden', always: null });
  for (const wrong of [{ allowed: false, forChat: true }, { allowed: true, forProject: true }, { allowed: true, forChat: true, toAuto: true }]) expect(await client.request('answerApproval', { ...naming(asked(chatId)[0]!), ...wrong })).toMatchObject({ problem: { code: 'invalid' } });
  await client.ask('answerApproval', { ...naming(asked(chatId)[0]!), allowed: true, forChat: true });
  await until(client, chatId, 'Done');
  expect(asked(chatId)[0]).toMatchObject({ allowed: true, wasForChat: true, forProject: false });
  expect(firstOf(client).allowed).toMatchObject([{ chatId, rule: expect.stringMatching(/^pushes to acme\/garden, only in the chat “.+” while it is in Auto with Puffin’s safeguards$/) as string }]);

  stop();
  await start();
  client = await online();
  await client.ask('loadChat', { chatId });
  const again = async () => {
    const { length } = client.chat(chatId).turns;
    await client.ask('sendMessage', { chatId, text: 'push the own branch' });
    await eventually(() => expect(client.chat(chatId).turns.length).toBeGreaterThan(length));
  };
  await again();
  await until(client, chatId, 'Done');
  expect(asked(chatId)).toHaveLength(1);
  expect((await client.ask('listDone', {})).all.map(({ facts }) => facts[1])).toEqual(['You allowed this kind of thing for the whole chat, so nobody asked again.', 'You allowed it in the chat.']);
  const other = await safeguarded();
  await until(client, other, 'Asks for approval');
  await client.ask('answerApproval', { ...naming(asked(other)[0]!), allowed: false });
  await until(client, other, 'Done');

  // It never goes to the agent as a rule of its own.
  const { allowed, id: repositoryId } = firstOf(client);
  await client.ask('forgetAllowed', { repositoryId, id: allowed[0]!.id });
  await again();
  await until(client, chatId, 'Asks for approval');
  await client.ask('answerApproval', { ...naming(asked(chatId).at(-1)!), allowed: true, forChat: true });
  await until(client, chatId, 'Done');
  expect(firstOf(client).allowed).toHaveLength(1);
  await client.ask('removeChat', { chatId });
  expect(firstOf(client).allowed).toEqual([]);
});

test('“always” is kept for the project, also after a restart, and can be taken back', async () => {
  let client = await online();
  const chatId = await startChat(client, 'approval');
  const asked = () => client.chat(chatId).items.filter((item) => item.kind === 'approval');
  await until(client, chatId, 'Asks for approval');
  expect(asked()[0]).toMatchObject({ always: 'any single `npm install …` command, in this project', address: null });
  expect(await client.request('answerApproval', { ...naming(asked()[0]!), allowed: false, forProject: true })).toMatchObject({ problem: { code: 'invalid' } });
  await client.ask('answerApproval', { ...naming(asked()[0]!), allowed: true, forProject: true });
  await until(client, chatId, 'Done');
  expect(asked()[0]).toMatchObject({ forProject: true });
  const kept = firstOf(client).allowed;
  expect(kept).toMatchObject([{ agentId: 'fake', rule: 'any single `npm install …` command, in this project', rules: ['npm install *'] }]);

  stop();
  await start();
  client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  await client.ask('loadChat', { chatId });
  await client.ask('sendMessage', { chatId, text: 'approval' });
  await until(client, chatId, 'Done');
  expect(asked()).toHaveLength(1);
  await client.ask('forgetAllowed', { repositoryId: firstOf(client).id, id: kept[0]!.id });
  expect(firstOf(client).allowed).toEqual([]);
  await client.ask('sendMessage', { chatId, text: 'approval' });
  await until(client, chatId, 'Asks for approval');
});

test('an approval without “always” cannot be kept', async () => {
  const client = await online();
  const chatId = await startChat(client, 'helper with approval');
  await until(client, chatId, 'Asks for approval');
  const item = last(client, chatId);
  expect(item).toMatchObject({ detail: 'rm .env', always: null });
  expect(await client.request('answerApproval', { ...naming(item), allowed: true, forProject: true })).toMatchObject({ problem: { code: 'invalid' } });
});

test('a mode that an agent only takes between two turns is told beforehand, and refused during one', async () => {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  const only = client.state.agents.map(({ id, modes }) => [id, modes.filter(({ onlyBetweenTurns }) => onlyBetweenTurns).map((mode) => mode.id)]);
  expect(only).toEqual([['fake', []], ['codex', []], ['antigravity', ['auto']]]);

  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'antigravity', modelId: 'fake-gemini', effortId: null, modeId: 'ask', text: 'Hello' });
  await until(client, chatId, 'Asks for approval');
  expect(await client.request('updateChat', { chatId, modeId: 'auto' })).toMatchObject({ ok: false, problem: { message: 'Fake Antigravity can only go to Auto between two turns.' } });
  await client.ask('stopTurn', { chatId });
  await until(client, chatId, 'Stopped');
  await client.ask('updateChat', { chatId, modeId: 'auto' });
  expect(modeOf(client, chatId)).toBe('auto');

  // The answer to a plan can choose it.
  const { chatId: planned } = await client.ask('startChat', { projectId, agentId: 'antigravity', modelId: 'fake-gemini', effortId: null, modeId: 'plan', text: 'Hello' });
  await until(client, planned, 'Has a plan');
  await client.ask('answerPlan', { ...naming(last(client, planned)), modeId: 'auto', text: null });
  await until(client, planned, 'Done');
  expect(modeOf(client, planned)).toBe('auto');
});

const inMode = async (client: TestClient, agentId: string, modelId: string, modeId: string, text: string) => {
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId, modelId, effortId: null, modeId, text });
  await until(client, chatId, 'Asks for approval');
  return { chatId, item: last(client, chatId) };
};

test('a yes can put the chat in Auto, and then the same turn asks no more', async () => {
  const client = await online();
  const { chatId, item } = await inMode(client, 'fake', 'fake-large', 'ask', 'Hello');
  expect(item).toMatchObject({ canGoToAuto: true });
  expect(await client.request('answerApproval', { ...naming(item), allowed: false, toAuto: true })).toMatchObject({ problem: { code: 'invalid' } });
  await client.ask('answerApproval', { ...naming(item), allowed: true, toAuto: true });
  await until(client, chatId, 'Done');
  expect(modeOf(client, chatId)).toBe('auto');
  expect(client.chat(chatId).items.filter(({ kind }) => kind === 'approval')).toMatchObject([{ allowed: true, wentToAuto: true, state: 'answered' }]);
  expect(await client.request('answerApproval', { ...naming(item), allowed: true, toAuto: true })).toMatchObject({ problem: { code: 'already-answered' } });
});

test('Auto is not offered for an address, without Auto in the model, or by an agent that only takes it between two turns', async () => {
  const client = await online();
  const offered = async (modelId: string, modeId: string, text: string) => (await inMode(client, 'fake', modelId, modeId, text)).item;
  // Puffin asks nothing of its own in Auto, so a yes to a push can go there too.
  expect(await offered('fake-large', 'edits', 'push')).toMatchObject({ canGoToAuto: true });
  const address = await offered('fake-large', 'edits', 'network');
  expect(address).not.toHaveProperty('canGoToAuto');
  expect(await client.request('answerApproval', { ...naming(address), allowed: true, toAuto: true })).toMatchObject({ problem: { message: 'This chat cannot go to Auto now.' } });
  expect(last(client, address.chatId)).toMatchObject({ state: 'open' });
  expect(await offered('fake-small', 'ask', 'Hello')).not.toHaveProperty('canGoToAuto');
  expect((await inMode(client, 'antigravity', 'fake-gemini', 'ask', 'Hello')).item).not.toHaveProperty('canGoToAuto');
  // The user can also choose a model without Auto while the question is there.
  const asked = await offered('fake-large', 'ask', 'Hello');
  await client.ask('updateChat', { chatId: asked.chatId, modelId: 'fake-small' });
  expect(await client.request('answerApproval', { ...naming(asked), allowed: true, toAuto: true })).toMatchObject({ problem: { code: 'invalid' } });
});

test('when the agent does not go to Auto, nothing is answered', async () => {
  stop();
  await start(0, agentThat(async (_, events) => {
    events.onMode(() => Promise.reject(new ProblemError('agent-failed', 'It did not go to the other mode.')));
    events.text('said', String(await events.approve({ title: 'Run a command', detail: 'npm test', reason: null, inAuto: true })));
  }));
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const chatId = await chat(client, 'Hello', 'ask');
  await until(client, chatId, 'Asks for approval');
  const item = last(client, chatId);
  expect(await client.request('answerApproval', { ...naming(item), allowed: true, toAuto: true })).toMatchObject({ problem: { message: 'It did not go to the other mode.' } });
  expect([modeOf(client, chatId), last(client, chatId)]).toMatchObject(['ask', { state: 'open', allowed: null }]);
  await client.ask('answerApproval', { ...naming(item), allowed: true });
  await until(client, chatId, 'Done');
  expect(client.texts(chatId)).toContain('true');
});

test('in Auto Puffin asks nothing itself, also not before a push, and says so where it writes down what went out', async () => {
  const client = await online();
  const chatId = await chat(client, 'push --force it', 'auto');
  await until(client, chatId, 'Done');
  expect(client.chat(chatId).items.filter(({ kind }) => kind === 'approval')).toEqual([]);
  expect((await client.ask('listDone', {})).all).toMatchObject([{ by: 'itself', facts: [expect.any(String) as string, 'The agent’s own check of Auto judged it, and nobody was asked.', expect.any(String) as string] }]);
});

test('Auto with Puffin’s safeguards is only for who has no Auto, and nobody goes between the two without choosing it', async () => {
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const start = (modelId: string, modeId: string) => client.request('startChat', { projectId, agentId: 'fake', modelId, effortId: null, modeId, text: 'Hello' });
  expect(await start('fake-large', 'guarded')).toMatchObject({ ok: false, problem: { message: 'This has an Auto of its own.' } });
  const chatId = await chat(client, 'Hello', 'guarded', 'fake-small');
  await until(client, chatId, 'Done');
  await client.ask('updateChat', { chatId, modelId: 'fake-large' });
  expect(modeOf(client, chatId)).toBe('ask');
  const other = await chat(client, 'Hello', 'auto');
  await until(client, other, 'Done');
  await client.ask('updateChat', { chatId: other, modelId: 'fake-small' });
  expect(modeOf(client, other)).toBe('ask');
});

test('a chat of which the mode was turned off since it was chosen does not work in it any more, and says so', async () => {
  const ran: (string | null)[] = [];
  let off: AgentModel['withoutModes'] = [];
  let listed: AgentModel['withoutModes'] = [];
  const adapter = (): AgentAdapter => ({
    ...agentThat(
      (turn) => (ran.push(turn.modeId), Promise.resolve()),
      async () => {
        const said = await new FakeAgent().describe();
        return { ...said, models: said.models.map((model) => ({ ...model, withoutModes: [...listed, ...model.withoutModes] })) };
      },
    ),
    turnedOff: () => Promise.resolve(off),
  });
  const restart = async () => {
    stop();
    await start(0, adapter());
    const client = await online();
    await eventually(() => expect(client.state.agents).toHaveLength(1));
    return client;
  };
  const again = async (client: TestClient, chatId: string) => {
    const turns = ran.length;
    await client.ask('sendMessage', { chatId, text: 'Again' });
    await eventually(() => expect(ran).toHaveLength(turns + 1));
    await until(client, chatId, 'Done');
    return ran.at(-1);
  };
  const told = (client: TestClient, chatId: string) => client.chat(chatId).items.flatMap((item) => (item.kind === 'step' && item.title === 'Work in Ask' ? [item.about] : []));

  let client = await restart();
  const guarded = await chat(client, 'Hello', 'guarded', 'fake-small');
  const careful = await chat(client, 'Hello', 'edits', 'fake-small');
  await until(client, guarded, 'Done');
  await until(client, careful, 'Done');
  expect(ran).toEqual(['guarded', 'edits']);

  // Turned off while Puffin runs: the list that was made at the start still offers it.
  off = [AUTO_TURNED_OFF];
  expect(await again(client, guarded)).toBe('ask');
  expect(modeOf(client, guarded)).toBe('ask');
  expect(told(client, guarded)).toEqual([expect.stringContaining(AUTO_TURNED_OFF.reason) as string]);
  expect(await again(client, guarded)).toBe('ask');
  expect(told(client, guarded)).toHaveLength(1);
  expect(await again(client, careful)).toBe('edits');

  // Turned off before a restart: then the list says so.
  off = [];
  await client.ask('updateChat', { chatId: guarded, modeId: 'guarded' });
  listed = [AUTO_TURNED_OFF];
  client = await restart();
  expect(await again(client, guarded)).toBe('ask');
  // The window has here what came since the restart.
  expect(told(client, guarded)).toHaveLength(1);
});

test('a mode with safeguards that was turned off is not chosen from a list of before, by a change or to carry a plan out', async () => {
  let off: AgentModel['withoutModes'] = [];
  const answers: (string | null)[] = [];
  stop();
  await start(0, {
    ...agentThat(async (input, events) => {
      if (input.prompt?.includes('Plan it')) answers.push((await events.plan({ text: 'Do it.' })).modeId);
    }),
    turnedOff: () => Promise.resolve(off),
  });
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const chatId = await chat(client, 'Plan it', 'plan', 'fake-small');
  await eventually(() => expect(client.status(chatId)).toBe('Has a plan'));
  const plan = naming(client.chat(chatId).items.find((item): item is PlanItem => item.kind === 'plan')!);

  off = [AUTO_TURNED_OFF];
  await expect(client.ask('updateChat', { chatId, modeId: 'guarded' })).rejects.toThrow(AUTO_TURNED_OFF.reason);
  await expect(client.ask('answerPlan', { ...plan, modeId: 'guarded', text: null })).rejects.toThrow(AUTO_TURNED_OFF.reason);
  // Nothing changed, and the plan waits still.
  expect([modeOf(client, chatId), client.status(chatId), answers]).toEqual(['plan', 'Has a plan', []]);
  await client.ask('answerPlan', { ...plan, modeId: 'edits', text: null });
  await until(client, chatId, 'Done');
  expect([modeOf(client, chatId), answers]).toEqual(['edits', ['edits']]);
});

test('each safeguard asks when it is on and not when it is off, one does not open another, and it counts from the next call', async () => {
  const client = await online();
  const asked = async (text: string) => {
    const chatId = await chat(client, text, 'guarded', 'fake-small');
    await eventually(() => expect(['Asks for approval', 'Done']).toContain(client.status(chatId)));
    const isAsked = client.status(chatId) === 'Asks for approval';
    if (isAsked) await client.ask('stopTurn', { chatId });
    return isAsked;
  };
  expect([await asked('push it'), await asked('helper with approval')]).toEqual([true, true]);
  // What no safeguard is about runs.
  expect([await asked('approval'), await asked('Hello')]).toEqual([false, false]);
  await client.ask('setSafeguard', { id: 'push', isOn: false });
  expect([await asked('push it'), await asked('helper with approval')]).toEqual([false, true]);
  expect(client.state.safeguards.filter(({ isOn }) => !isOn).map(({ id }) => id)).toEqual(['push']);
  await client.ask('setSafeguard', { id: 'lost', isOn: false });
  expect([await asked('push it'), await asked('helper with approval')]).toEqual([false, false]);
  await client.ask('resetSafeguards', {});
  expect([await asked('push it'), await asked('helper with approval')]).toEqual([true, true]);
  // The other modes do not look at them.
  await client.ask('setSafeguard', { id: 'lost', isOn: false });
  const inAsk = await chat(client, 'helper with approval', 'ask', 'fake-small');
  await until(client, inAsk, 'Asks for approval');
});

test('the safeguards are kept over a restart, and a damaged or unknown stored value leaves them on', async () => {
  let client = await online();
  await client.ask('setSafeguard', { id: 'outside', isOn: false });
  expect(await client.request('setSafeguard', { id: 'everything' as 'push', isOn: false })).toMatchObject({ ok: false });
  stop();
  await start();
  client = await online();
  const off = () => client.state.safeguards.filter(({ isOn }) => !isOn).map(({ id }) => id);
  await eventually(() => expect(client.state.safeguards).toHaveLength(9));
  expect(off()).toEqual(['outside']);
  for (const damaged of ['{', '"push"', '{"push":false}', '["someday",7]']) {
    stop();
    const store = new Store(folder);
    store.setSetting('safeguardsOff', damaged);
    store.close();
    await start();
    client = await online();
    await eventually(() => expect(client.state.safeguards).toHaveLength(9));
    expect([damaged, off()]).toEqual([damaged, []]);
  }
});
