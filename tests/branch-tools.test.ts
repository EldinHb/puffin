import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import type { ApprovalItem, TextItem } from '../src/protocol/index.ts';
import { eventually, firstOf, naming, online, openTrusted, start, stop } from './engine-client.ts';
import { doneOf } from './went-out.ts';
import { copiesOf, git, gitIn, project, settled, write } from './worktree-client.ts';

// The tools with which an agent cleans up old branches, with a whole engine, real git and the fake agent.

/** `done` is merged, `zones` has a commit of its own, and `theirs` is only on the remote. The remote is beside the project: Puffin asks none in the temporary folder. */
function branches() {
  const base = join(import.meta.dirname, '../.test-work');
  mkdirSync(base, { recursive: true });
  const place = realpathSync.native(mkdtempSync(join(base, 'b-')));
  onTestFinished(() => rmSync(place, { recursive: true, force: true }));
  const remote = join(place, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main');
  for (const name of ['done', 'zones', 'theirs']) {
    git('switch', '-q', '-c', name, 'main');
    write(`${name}.txt`, `${name}\n`);
    git('add', '.');
    git('commit', '-qm', name);
    git('push', '-q', 'origin', name);
    git('switch', '-q', 'main');
  }
  git('merge', '-q', 'done');
  git('push', '-q', 'origin', 'main');
  git('branch', '-q', '-D', 'theirs');
  return { remote, zones: git('rev-parse', 'zones'), tips: () => ({ here: gitIn(project, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'), there: gitIn(remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n') }) };
}
const ALL = { here: ['done', 'main', 'zones'], there: ['done', 'main', 'theirs', 'zones'] };

async function chatWith(text: string, more: { modeId?: string; access?: 'read' } = {}) {
  stop();
  await start(0, new FakeAgent(1), undefined, (store, queue) => copiesOf(store, queue));
  const client = await online();
  await eventually(() => expect(client.state.agents).not.toHaveLength(0));
  const projectId = await openTrusted(client, project);
  const repositoryId = firstOf(client, projectId).id;
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text, ...(more.modeId && { modeId: more.modeId }), ...(more.access && { repositories: [{ repositoryId, access: more.access }] }) });
  const questions = () => client.chat(chatId).items.filter((item): item is ApprovalItem => item.kind === 'approval');
  const said = () => client.chat(chatId).items.filter((item): item is TextItem => item.kind === 'text' && item.from === 'agent').at(-1)!.text;
  return {
    client, chatId, repositoryId, questions, said,
    asked: async () => {
      await eventually(() => expect(questions()).toHaveLength(1));
      return questions()[0]!;
    },
    ended: () => settled(client, chatId, 1),
    answer: (allow: boolean) => client.ask('answerApproval', { ...naming(questions()[0]!), allowed: allow }),
  };
}

test('the agent sees the branches, and listing changes and asks nothing', async () => {
  const { tips } = branches();
  const chat = await chatWith('list branches');
  await chat.ended();
  const said = chat.said();
  expect(said).toContain('- done — here: main has all of it; on origin: main has all of it.');
  expect(said).toContain('- zones — here: 1 commit that main does not have; on origin: 1 commit that main does not have.');
  expect(said).toContain('- theirs — on origin: 1 commit that main does not have.');
  expect(said).not.toContain('- main');
  expect([chat.questions(), tips()]).toEqual([[], ALL]);
});

test('it asks with what would go, and after a yes exactly that goes', async () => {
  const { remote, zones, tips } = branches();
  const chat = await chatWith('clean up branches: done, zones, main, nothing');
  const question = await chat.asked();
  expect(question).toMatchObject({ title: 'Remove 2 branches', reason: 'The agent wants to remove branches of yours. 1 of 2 has commits that main does not have. Others lose 2 branches on origin.', repositoryId: chat.repositoryId, allowed: null });
  expect(question.detail).toBe([
    'Repository: garden',
    `On this computer:\n- done at ${git('rev-parse', 'done')}\n- zones at ${zones}: 1 commit that main does not have`,
    `On origin (${remote}):\n- done at ${git('rev-parse', 'done')}\n- zones at ${zones}: 1 commit that main does not have`,
    'Others who use origin no longer find those branches there.\nPuffin keeps the commits that main does not have in your repository, so such a branch can be made again.',
  ].join('\n\n'));
  expect(tips()).toEqual(ALL);
  await chat.answer(true);
  await chat.ended();
  expect(tips()).toEqual({ here: ['main'], there: ['main', 'theirs'] });
  const said = chat.said();
  expect(said).toContain('Removed:\n- done on this computer and on origin\n- zones on this computer and on origin\n');
  expect(said).toContain('- main: Puffin does not remove the default branch or a branch that people share.\n- nothing: There is no branch with this name that can be removed.');
  const [, ref] = /git branch zones (refs\/puffin\/removed\/\w+\/zones)/.exec(said)!;
  expect(git('rev-parse', ref!)).toBe(zones);
  expect(await doneOf(chat.client)).toMatchObject([
    { what: 'push', by: 'yes', chatId: chat.chatId, about: 'done', facts: ['You allowed it in the chat.', `The branch was removed from ${remote}.`, 'The default branch has all of it.'] },
    { what: 'push', by: 'yes', chatId: chat.chatId, about: 'zones' },
  ]);
});

test('after a no nothing goes', async () => {
  const { tips } = branches();
  const chat = await chatWith('clean up branches remote: theirs, done');
  const question = await chat.asked();
  expect(question.detail).not.toContain('On this computer');
  await chat.answer(false);
  await chat.ended();
  expect(chat.said()).toBe('The user did not allow this. Do not try it another way.');
  expect([tips(), await doneOf(chat.client)]).toEqual([ALL, []]);
});

test('a branch that moved while the user was asked stays, and the others go', async () => {
  const { tips } = branches();
  const chat = await chatWith('clean up branches here: done, zones');
  await chat.asked();
  git('branch', '-q', '-f', 'zones', 'main');
  await chat.answer(true);
  await chat.ended();
  expect(tips()).toEqual({ here: ['main', 'zones'], there: ALL.there });
  expect(chat.said()).toContain('Stays:\n- zones on this computer: zones has another last commit on this computer than you saw. Nothing was removed there.');
});

test('in Full access nobody is asked, and it is written down as done by itself', async () => {
  const { tips } = branches();
  const chat = await chatWith('clean up branches: done, theirs', { modeId: 'full' });
  await chat.ended();
  expect([chat.questions(), tips()]).toEqual([[], { here: ['main', 'zones'], there: ['main', 'zones'] }]);
  expect((await doneOf(chat.client)).map(({ by, about, facts }) => [by, about, facts[0]])).toEqual([['itself', 'done', 'The chat works in Full access.'], ['itself', 'theirs', 'The chat works in Full access.']]);
});

test('what cannot be removed is not asked about, and a repository that the chat only reads keeps its branches', async () => {
  const { tips } = branches();
  git('switch', '-q', 'zones');
  const open = await chatWith('clean up branches here: zones');
  await open.ended();
  expect(open.said()).toContain('Nothing was removed, and the user was not asked.\nStays:\n- zones on this computer: It is open in your folder. Switch to another branch first.');
  git('switch', '-q', 'main');
  const reading = await chatWith('clean up branches: done', { access: 'read', modeId: 'full' });
  await reading.ended();
  expect(reading.said()).toBe('The user lets this chat only read garden, so no branch of it is removed.');
  expect([open.questions(), reading.questions(), tips()]).toEqual([[], [], ALL]);
});

test('when a branch stays on this computer, what brings the other one back gets a name of its own', async () => {
  branches();
  const moved = git('commit-tree', 'zones^{tree}', '-p', 'zones', '-m', 'more');
  const chat = await chatWith('clean up branches: zones');
  await chat.asked();
  git('update-ref', 'refs/heads/zones', moved);
  await chat.answer(true);
  await chat.ended();
  expect(chat.said()).toMatch(/- git branch zones-removed refs\/puffin\/removed\/\w+\/zones/);
});
