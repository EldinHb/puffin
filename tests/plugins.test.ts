import { expect, test } from 'vitest';
import type { Place } from '../src/protocol/index.ts';
import * as filesPart from '../src/plugins/files/contract.ts';
import * as gitPart from '../src/plugins/git/contract.ts';
import * as searchPart from '../src/plugins/search/contract.ts';
import * as terminalPart from '../src/plugins/terminal/contract.ts';
import { eventually, firstOf, folder, naming, online, openTrusted, start, startChat, stop, until, type TestClient } from './engine-client.ts';

const files = { manifest: filesPart.manifest, contract: filesPart.files };
const search = { manifest: searchPart.manifest, contract: searchPart.search };
const terminal = { manifest: terminalPart.manifest, contract: terminalPart.terminal };
const git = { manifest: gitPart.manifest, contract: gitPart.git };

const own: Place = { kind: 'own', repositoryId: 'r' };
const copy: Place = { kind: 'copy', chatId: 'c', repositoryId: 'r' };
const pluginOf = (client: TestClient, id: string) => client.state.plugins.find((one) => one.id === id)!;
const refusal = async (work: Promise<unknown>) => (await work.then(() => null, (error: Error) => error.message)) ?? 'It worked.';
const agent = { agentId: 'fake', modelId: 'fake-large', effortId: null };

/** Client, project and repository, with everything of GitHub for the first pull requests. */
async function atWork() {
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const repositoryId = firstOf(client, projectId).id;
  const watch = (number: number) => client.call(git, 'watch', { repositoryId, projectId, number, ...agent, mostRounds: 5, limit: null, signature: 'Written by an agent', comments: [], asksFirst: false });
  return { client, projectId, repositoryId, watch };
}

test('a plugin that is off is gone: its calls are refused, what it sent ends, what ran in it stops, also after a restart', async () => {
  let client = await online();
  expect(client.state.plugins.map(({ id, isOn }) => [id, isOn])).toEqual([['files', true], ['search', true], ['git', true], ['terminal', true], ['board', true], ['schedules', true], ['browser', true], ['ledger', true]]);
  const { id: terminalId } = await client.call(terminal, 'open', { place: own, columns: 80, rows: 24 });
  const all = await client.watch(terminal, 'all', {});
  await client.call(terminal, 'write', { terminalId, text: 'serve\r' });
  expect(pluginOf(client, 'terminal').running).toEqual(['a program in a terminal']);

  const before = all.length;
  await client.ask('setPlugin', { pluginId: 'terminal', isOn: false });
  expect(pluginOf(client, 'terminal')).toMatchObject({ isOn: false, running: [] });
  expect(all).toHaveLength(before);
  expect(await client.request('callPlugin', { pluginId: 'terminal', name: 'write', params: { terminalId, text: 'x' } })).toMatchObject({ ok: false, problem: { code: 'plugin-off' } });
  expect(await client.request('watchPlugin', { watchId: 'w', pluginId: 'terminal', topic: 'all', params: {} })).toMatchObject({ ok: false, problem: { code: 'plugin-off' } });

  client.close();
  stop();
  await start();
  client = await online();
  expect(pluginOf(client, 'terminal').isOn).toBe(false);
  await client.ask('setPlugin', { pluginId: 'terminal', isOn: true });
  expect(await client.watch(terminal, 'all', {})).toEqual([{ terminals: [] }]);
});

test('a window looks at a plugin, installs it, updates it, goes back and removes it', async () => {
  const client = await online();
  const look = async () => (await client.ask('lookAtPlugin', { from: 'https://example.com/app-size' })).proposal;
  await client.ask('installPlugin', { proposalId: (await look()).id });
  expect(pluginOf(client, 'app-size')).toMatchObject({ isOn: true, manifest: { version: '1.0' } });
  const { proposal } = await client.ask('lookForUpdate', { pluginId: 'app-size' });
  expect(proposal).toMatchObject({ needsYes: false, before: { version: '1.0' } });
  await client.ask('installPlugin', { proposalId: proposal.id });
  await client.ask('usePluginVersion', { pluginId: 'app-size', hash: pluginOf(client, 'app-size').outside!.versions[1]!.hash });
  expect(pluginOf(client, 'app-size').manifest.version).toBe('1.0');
  expect(await client.request('callPlugin', { pluginId: 'app-size', name: 'x', params: {} })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  await client.ask('removePlugin', { pluginId: 'app-size' });
  expect(pluginOf(client, 'app-size')).toMatchObject({ isOn: false, outside: { removed: { daysLeft: 14 } } });
  expect((await online()).state.plugins.at(-1)).toMatchObject({ id: 'app-size', isOn: false });
  await client.ask('undoRemovePlugin', { pluginId: 'app-size' });
  await client.ask('removePlugin', { pluginId: 'app-size', isForGood: true });
  expect(pluginOf(client, 'app-size')).toBeUndefined();
  expect(await client.request('lookAtPlugin', { from: 'https://example.com/private' })).toMatchObject({ ok: false, problem: { code: 'no-access' } });
  expect((await client.ask('lookAtPlugin', { from: 'https://example.com/broken' })).proposal).toMatchObject({ mayInstall: false, manifest: null });
});

test('what a plugin does not know, or gets in the wrong shape, is refused', async () => {
  const client = await online();
  const ask = (pluginId: string, name: string, params: unknown) => client.request('callPlugin', { pluginId, name, params });
  expect(await ask('nothing', 'find', {})).toMatchObject({ ok: false, problem: { code: 'not-found' } });
  expect(await ask('files', 'constructor', {})).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  expect(await ask('files', 'find', { place: { kind: 'own' }, text: '' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  expect(await ask('files', 'find', { place: own, text: '', extra: 1 })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
});

test('following ends when it is asked, and with the connection; another window then gets everything again', async () => {
  const first = await online();
  const values = await first.watch(files, 'file', { place: own, path: 'README.md' }, 'one');
  const [was] = values;
  expect(was).toMatchObject({ text: expect.stringContaining('Garden') as string, canWrite: true });
  await first.call(files, 'write', { place: own, path: 'README.md', text: 'New', version: was!.version });
  expect(values).toHaveLength(2);
  await first.ask('unwatchPlugin', { watchId: 'one' });
  await first.call(files, 'write', { place: own, path: 'README.md', text: 'Newer', version: values[1]!.version });
  expect(values).toHaveLength(2);
  first.close();
  const second = await online();
  expect(await second.watch(files, 'file', { place: own, path: 'README.md' })).toMatchObject([{ text: 'Newer' }]);
});

test('Files: never over a change of someone else, a copy is only for reading, and what is removed comes back', async () => {
  const client = await online();
  const at = { place: own, path: 'src/frost/warning.ts' };
  const file = await client.watch(files, 'file', at);
  const { version } = await client.call(files, 'write', { ...at, text: 'for somebody else\n', version: file[0]!.version });
  await eventually(() => expect(file.at(-1)!.text).toContain('a line of somebody else'));
  expect(await refusal(client.call(files, 'write', { ...at, text: 'mine', version }))).toContain('changed on the disk');
  expect(await refusal(client.call(files, 'write', { ...at, text: 'mine', version: null }))).toContain('changed on the disk');
  expect(await refusal(client.call(files, 'write', { ...at, place: copy, text: 'mine', version }))).toContain('files of the chat');
  expect(await refusal(client.call(files, 'move', { ...at, to: 'src/plants.ts' }))).toContain('there already');

  const top = await client.watch(files, 'folder', { place: own, path: '' });
  expect(top[0]!.entries.map(({ name }) => name)).toEqual(['node_modules', 'public', 'src', 'package.json', 'README.md']);
  const { undo } = await client.call(files, 'remove', { place: own, path: 'src' });
  expect(file.at(-1)).toBeNull();
  await client.call(files, 'bringBack', { undo });
  expect(file.at(-1)!.text).toContain('somebody');
  await client.call(files, 'makeFolder', { place: own, path: 'docs' });
  expect(top.at(-1)!.entries).toContainEqual(expect.objectContaining({ name: 'docs', kind: 'folder' }));
});

test('Search: finds in parts and says where, stops at 5,000, and says what is wrong with a pattern', async () => {
  const client = await online();
  const found = await client.watch(search, 'results', { places: [own, copy], text: 'dayIn' } as never);
  await eventually(() => expect(found.at(-1)).toEqual({ type: 'done', isCut: false }));
  expect(found[0]).toMatchObject({ found: [{ place: copy, path: 'src/frost/warning.ts', line: 2, matches: [[16, 21]] }, { path: 'src/frost/zones.ts' }] });
  const many = await client.watch(search, 'results', { places: [own], text: 'plant\\d+', isPattern: true } as never);
  await eventually(() => expect(many.at(-1)).toEqual({ type: 'done', isCut: true }));
  expect(many.flatMap((one) => (one.type === 'found' ? one.found : []))).toHaveLength(5000);
  expect(await client.watch(search, 'results', { places: [own], text: '(', isPattern: true } as never)).toMatchObject([{ type: 'wrong' }]);
});

test('Terminal: a window that comes back gets the whole screen, and a program waits for a window that cannot follow', async () => {
  const first = await online();
  const { id: terminalId } = await first.call(terminal, 'open', { place: own, columns: 80, rows: 24 });
  await first.call(terminal, 'write', { terminalId, text: 'hello\r' });
  first.close();
  const client = await online();
  const screen = await client.watch(terminal, 'screen', { terminalId });
  expect(screen).toMatchObject([{ type: 'all', text: expect.stringContaining('You typed: hello') as string, columns: 80 }]);
  const length = () => screen.reduce((sum, one) => sum + (one.type === 'ended' ? 0 : one.text.length), 0);
  await client.call(terminal, 'write', { terminalId, text: 'flood\r' });
  const stoppedAt = length();
  expect(stoppedAt).toBeLessThan(520_000);
  await client.call(terminal, 'drawn', { terminalId, characters: stoppedAt });
  expect(length()).toBeGreaterThan(stoppedAt);
  await client.call(terminal, 'write', { terminalId, text: '\x03exit\r' });
  expect(screen.at(-1)).toEqual({ type: 'ended', code: 0 });
});

test('Git: a commit takes what is ticked, a push only what the user saw, and two sides are never brought together unasked', async () => {
  const { client, repositoryId } = await atWork();
  const state = await client.watch(git, 'state', { repositoryId });
  await client.call(git, 'stage', { repositoryId, paths: ['notes.txt'], isStaged: true });
  const plan = await client.call(git, 'planPush', { repositoryId });
  await client.call(git, 'commit', { repositoryId, message: 'Notes' });
  expect(state.at(-1)!.files.map(({ path }) => path)).toEqual(['src/frost/warning.ts', 'src/plants.ts']);
  expect(await refusal(client.call(git, 'push', { repositoryId, planId: plan!.planId }))).toContain('Something changed since you looked');
  await client.call(git, 'fetch', { repositoryId });
  expect(state.at(-1)!.upstream).toMatchObject({ ahead: 2, behind: 2 });
  expect(await client.request('callPlugin', { pluginId: 'git', name: 'pull', params: { repositoryId, how: null } })).toMatchObject({ ok: false, problem: { code: 'diverged' } });
  await client.call(git, 'pull', { repositoryId, how: 'rebase' });
  const next = await client.call(git, 'planPush', { repositoryId });
  const [once, twice] = await Promise.all([1, 2].map(() => refusal(client.call(git, 'push', { repositoryId, planId: next!.planId }))));
  expect([once, twice]).toEqual(['It worked.', expect.stringContaining('Nothing was pushed')]);
  expect(await client.call(git, 'planPush', { repositoryId })).toBeNull();
});

test('Git: all commits come in pages, and a new one moves nothing', async () => {
  const { client, repositoryId } = await atWork();
  const first = await client.call(git, 'log', { repositoryId, after: null });
  await client.call(git, 'commit', { repositoryId, message: 'Notes' });
  const second = await client.call(git, 'log', { repositoryId, after: first.next });
  const third = await client.call(git, 'log', { repositoryId, after: second.next });
  expect([first, second, third].map(({ commits }) => commits.length)).toEqual([100, 100, 50]);
  expect([new Set([first, second, third].flatMap(({ commits }) => commits.map(({ id }) => id))).size, third.next]).toEqual([250, null]);
  expect((await client.call(git, 'log', { repositoryId, after: null })).commits[0]!.title).toBe('Notes');
});

test('GitHub: a chat starts from an issue, and not while Git is off', async () => {
  const { client, projectId, repositoryId } = await atWork();
  const { source } = await client.call(git, 'read', { repositoryId, link: 'https://example.com/garden/greenhouse/issues/12' });
  const { chatId } = await client.ask('startChat', { projectId, ...agent, text: 'Solve this', source });
  expect(client.chat(chatId).items[0]).toMatchObject({ kind: 'text', from: 'user', source: { kind: 'issue', number: 12 } });
  await client.ask('setPlugin', { pluginId: 'git', isOn: false });
  expect(await client.request('startChat', { projectId, ...agent, text: 'Solve this', source })).toMatchObject({ ok: false, problem: { code: 'plugin-off' } });
});

test('a pull request: only after Accept into a new branch, one for each repository, and trying again opens only what is not open', async () => {
  const { client } = await atWork();
  const chatId = await startChat(client, 'A job that stops halfway');
  await until(client, chatId, 'Ready to accept');
  const result = client.chat(chatId).items.at(-1)!;
  expect(await refusal(client.call(git, 'draftPulls', naming(result)))).toContain('no new branch');
  await client.ask('acceptResult', { ...naming(result), newBranch: 'time-zone' });
  expect(client.chat(chatId).items.at(-1)).toMatchObject({ state: 'accepted', repositories: [{ accepted: { branch: 'time-zone', isNewBranch: true } }] });
  await client.call(git, 'draftPulls', naming(result));
  await until(client, chatId, 'Pull request to open');
  const item = client.chat(chatId).items.at(-1)!;
  if (item.kind !== 'pull-request') throw new Error('No draft.');
  const drafts = item.drafts.map(({ repositoryId, text }) => ({ repositoryId, title: 'My title', text, isDraft: false }));
  await client.call(git, 'openPulls', { ...naming(item), drafts });
  expect(client.chat(chatId).items.at(-1)).toMatchObject({ state: 'done', drafts: [{ title: 'My title', opened: { number: 50 } }] });
  expect(await refusal(client.call(git, 'openPulls', { ...naming(item), drafts }))).toContain('already answered');
});

test('a review is posted once, with what the user kept', async () => {
  const { client, projectId, repositoryId } = await atWork();
  const { chatId } = await client.call(git, 'startReview', { repositoryId, projectId, number: 38, ...agent });
  await until(client, chatId, 'Review to look at');
  const post = () => refusal(client.call(git, 'postReview', { ...naming(client.chat(chatId).items.at(-1)!), says: 'comment', commit: '38c0ffee', text: '', comments: [{ id: 'r1', text: null }, { id: 'r2', text: 'Mine' }] }));
  expect((await Promise.all([post(), post()])).sort()).toEqual(['It worked.', 'This was already answered.']);
  expect(client.chat(chatId).items.at(-1)).toMatchObject({ state: 'done', posted: { comments: ['r2'] } });
});

test('a watch works on comments without a question and ends when the pull request is merged', async () => {
  const { client, watch } = await atWork();
  const states = await client.watch(git, 'watches', {});
  const { chatId } = await watch(41);
  // Its first round may have begun by now, so only what comes first is certain.
  expect(client.chat(chatId).turns[0]).toMatchObject({ state: 'done' });
  expect(client.chat(chatId).items[0]).toMatchObject({ text: 'Watch pull request 41' });
  expect(await watch(41)).toEqual({ chatId });
  await eventually(() => expect(states.at(-1)!.watches).toMatchObject([{ state: 'ended', rounds: 1 }]));
  expect([...new Set(states.map(({ watches }) => watches[0]?.state))]).toEqual([undefined, 'watching', 'working', 'sending', 'ended']);
  expect(client.chat(chatId).turns).toMatchObject([{}, { startedBy: 'watch', state: 'done' }]);
  expect(client.chat(chatId).items.some(({ kind }) => kind === 'approval' || kind === 'watch')).toBe(false);
  // All of it can be seen in the chat, without looking on GitHub.
  expect(client.chat(chatId).items.filter(({ kind }) => kind === 'round')).toMatchObject([{
    round: 1, state: 'done', comments: [{ author: 'noor' }], files: [{ path: 'src/frost/warning.ts' }], tests: { state: 'passed' }, pushed: { branch: 'work-41' },
    answers: [{ commentId: 'c1', text: expect.stringMatching(/\n\nWritten by an agent$/) as string, url: expect.stringContaining('#answer') as string, isResolved: true }], askedAgain: ['noor'],
  }]);
  expect(states[0]).toMatchObject({ notWith: [{ agentId: 'antigravity' }], means: [expect.any(String), expect.stringContaining('sandbox'), expect.any(String), expect.stringContaining('never merges')] });
});

test.each([[42, 'disagrees'], [43, 'stranger']])('pull request %i stops because of “%s”, waits for the user over a restart, and goes on when the user says so', async (number, why) => {
  const work = await atWork();
  let { client } = work;
  const { chatId } = await work.watch(number);
  await until(client, chatId, 'Its pull request needs you');
  client.close();
  stop();
  await start();
  client = await online();
  expect(client.status(chatId)).toBe('Its pull request needs you');
  expect(pluginOf(client, 'git').running).toEqual(['watching 1 pull request']);
  const item = client.chat(chatId).items.at(-1)!;
  expect(item).toMatchObject({ kind: 'watch', why, state: 'open', comments: [{}] });
  const states = await client.watch(git, 'watches', {});
  await client.call(git, 'answerWatch', { ...naming(item), goOn: true, text: 'Do it.', also: ['visitor'] });
  await eventually(() => expect(states.at(-1)!.watches).toMatchObject([{ state: 'ended', rounds: 1, alsoFrom: ['visitor'] }]));
  expect(await refusal(client.call(git, 'answerWatch', { ...naming(item), goOn: true, text: null, also: [] }))).toContain('already answered');
});

test('prompts are kept, changed and removed, and an agent says what it can do by name', async () => {
  const { client, projectId } = await atWork();
  const { id } = await client.ask('savePrompt', { name: 'Tidy', text: 'Tidy this up', projectId: null });
  await client.ask('savePrompt', { id, name: 'Tidy up', text: 'Tidy this up', projectId });
  const { id: other } = await client.ask('savePrompt', { name: 'Notes', text: 'Write notes', projectId: null });
  await client.ask('removePrompt', { id: other });
  expect(client.state.prompts).toEqual([{ id, name: 'Tidy up', text: 'Tidy this up', projectId }]);
  expect((await online()).state.prompts).toEqual(client.state.prompts);
  expect((await client.ask('agentCommands', { agentId: 'fake', projectId })).commands).toMatchObject([{ name: 'review' }, { name: 'frost-notes' }]);
  await eventually(() => expect(client.state.agents.map(({ subscription }) => subscription?.windows.length)).toEqual([2, 1, undefined]));
});
