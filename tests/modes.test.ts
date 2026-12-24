import { expect, test } from 'vitest';
import { ProblemError, type PlanItem } from '../src/protocol/index.ts';
import type { TurnInput } from '../src/engine/agents/agent.ts';
import { Store } from '../src/engine/store.ts';
import { agentThat, eventually, folder, naming, online, openTrusted, start, startChat, stop, type TestClient, until } from './engine-client.ts';

const modeOf = (client: TestClient, chatId: string) => client.chat(chatId).chat.modeId;
const last = (client: TestClient, chatId: string) => client.chat(chatId).items.at(-1)!;
const chat = async (client: TestClient, text: string, modeId?: string, modelId = 'fake-large') => {
  const projectId = await openTrusted(client, folder);
  return (await client.ask('startChat', { projectId, agentId: 'fake', modelId, effortId: null, modeId, text })).chatId;
};

test('a chat starts in “Accept edits”, or in the mode that the user chose for new chats, also after a restart', async () => {
  let client = await online();
  expect(client.state.agents[0]).toMatchObject({ defaultModeId: 'edits', modes: [{ id: 'ask' }, { id: 'edits' }, { id: 'plan' }, { id: 'auto' }, { id: 'full' }] });
  expect(modeOf(client, await startChat(client, 'Hello'))).toBe('edits');
  await client.ask('setDefaultMode', { agentId: 'fake', modeId: 'auto' });
  expect(client.state.agents[0]!.defaultModeId).toBe('auto');
  expect(await client.request('setDefaultMode', { agentId: 'fake', modeId: 'nothing' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });

  stop();
  await start();
  client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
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

test('only Full access lets a push go without a question', async () => {
  const client = await online();
  for (const mode of ['ask', 'edits', 'auto']) await until(client, await chat(client, 'push', mode), 'Asks for approval');
  await until(client, await chat(client, 'push', 'full'), 'Done');
});

test('the sandbox is off until the user turns it on, and the agent hears of it in the next turn', async () => {
  const seen: Pick<TurnInput, 'sandbox' | 'modeId'>[] = [];
  stop();
  await start(0, agentThat(({ sandbox, modeId }) => Promise.resolve(void seen.push({ sandbox, modeId }))));
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  await client.ask('updateProject', { projectId: client.state.projects[0]!.id, sandbox: true });
  expect(client.state.projects[0]!.sandbox).toBe(true);
  await client.ask('sendMessage', { chatId, text: 'Again' });
  await eventually(() => expect(seen).toEqual([{ sandbox: false, modeId: 'edits' }, { sandbox: true, modeId: 'edits' }]));
});

test('chats and projects of before this version keep loading, with “Accept edits” and without the sandbox', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  const { chat: body } = client.chat(chatId);
  const project = client.state.projects[0]!;
  stop();
  const store = new Store(folder);
  const without = (record: object, field: string) => JSON.parse(JSON.stringify({ ...record, [field]: undefined })) as never;
  store.putChat(without(body, 'modeId'));
  store.putProject(without(project, 'sandbox'));
  store.close();
  await start();
  const again = await online();
  expect(modeOf(again, chatId)).toBe('edits');
  expect(again.state.projects[0]).toMatchObject({ sandbox: false, folder: project.folder });
});

test('“always” is kept for the project, also after a restart, and can be taken back', async () => {
  let client = await online();
  const chatId = await startChat(client, 'approval');
  const asked = () => client.chat(chatId).items.filter((item) => item.kind === 'approval');
  await until(client, chatId, 'Asks for approval');
  expect(asked()[0]).toMatchObject({ always: '`npm install`, with any options or words after it but no other command, in this project', address: null });
  expect(await client.request('answerApproval', { ...naming(asked()[0]!), allowed: false, forProject: true })).toMatchObject({ problem: { code: 'invalid' } });
  await client.ask('answerApproval', { ...naming(asked()[0]!), allowed: true, forProject: true });
  await until(client, chatId, 'Done');
  expect(asked()[0]).toMatchObject({ forProject: true });
  const kept = client.state.projects[0]!.allowed;
  expect(kept).toMatchObject([{ agentId: 'fake', rule: '`npm install`, with any options or words after it but no other command, in this project', rules: ['npm install *'] }]);

  stop();
  await start();
  client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  await client.ask('loadChat', { chatId });
  await client.ask('sendMessage', { chatId, text: 'approval' });
  await until(client, chatId, 'Done');
  expect(asked()).toHaveLength(1);
  await client.ask('forgetAllowed', { projectId: client.state.projects[0]!.id, id: kept[0]!.id });
  expect(client.state.projects[0]!.allowed).toEqual([]);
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
