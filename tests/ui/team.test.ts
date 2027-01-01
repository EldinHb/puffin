import { beforeAll, expect, test, vi } from 'vitest';
import { WRITE_PULLS } from '../../src/plugins/git/contract.ts';
import { Agent, emptyState, nextState, ResultItem, Task, TeamItem, type ChatState, type Item, type Team } from '../../src/protocol/index.ts';
import { broughtBy, lookOf, membersOf, peopleBefore } from '../../src/ui/team/members.ts';
import { redBefore, proposalWaits, teamNotes } from '../../src/ui/team/notes.ts';
import { approvedMode, backTo, fitOf, fitWords, fullWords, laterWords, namesOf, nobodyHas, otherSentences, otherwise, startsIn, worksIn, sameMaker, unpriced, whyNotMode, withAgent, type Choice } from '../../src/ui/team/plan.ts';
import { aChat, aTurn } from '../records.ts';

let boardOf: typeof import('../../src/ui/plugins/board/cards.ts').boardOf;
beforeAll(async () => {
  vi.stubGlobal('window', { puffin: { listen: () => {} } });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('addEventListener', () => {});
  ({ boardOf } = await import('../../src/ui/plugins/board/cards.ts'));
});

const mode = (kind: 'ask' | 'edits' | 'auto' | 'full', more = {}) => ({ id: kind, name: { ask: 'Careful', edits: 'Edits', auto: 'Auto', full: 'All' }[kind], kind, description: '', ...more });
const agent = (id: string, more: object) => Agent.parse({ id, name: id, defaultModelId: null, problem: null, ...more });
const model = (id: string, more = {}) => ({ id, name: id, efforts: [{ id: 'low', name: 'Low' }], defaultEffortId: 'low', ...more });
const one = agent('One', { models: [model('m')], modes: [mode('ask'), mode('edits'), mode('auto', { workersWarning: 'It may judge wrong.' })] });
const two = agent('Two', { models: [model('n', { hasPrice: false, efforts: [], defaultEffortId: null })], modes: [mode('ask'), mode('auto')] });
const given = (name: string, { id, models }: Agent): Choice => ({ name, agentId: id, modelId: models[0]!.id, effortId: 'low' });

test('a way of asking is there as soon as one worker can have it, and who gets something else is named', () => {
  expect(whyNotMode([one, two], [given('B', two)], 'edits')).toBe('Two does not have Accept edits.');
  expect(whyNotMode([one, two], [given('A', one), given('B', two)], 'edits')).toBeNull();
  expect(otherwise([one, two], [given('A', one), given('B', two)], 'edits')).toEqual(['Accept edits is not there for B, so it gets Ask. Two does not have Accept edits.']);
});

test('another agent brings a model and an effort of its own, and says when a limit does not count it', () => {
  const next = withAgent(given('A', one), two);
  expect(next).toEqual({ name: 'A', agentId: 'Two', modelId: 'n', effortId: null });
  expect(unpriced([one, two], [next, given('B', one)])).toBe('The price of n is not known, so a limit does not count it.');
  expect(unpriced([one, two], [given('B', one)])).toBeNull();
});

test('another specialist in the plan brings its name, and two of one kind are told apart', () => {
  const workers = [{ name: 'Backend', specialistId: 'backend' }, { name: 'Frontend', specialistId: 'frontend' }];
  const all = [{ id: 'backend', name: 'Backend' }, { id: 'frontend', name: 'Frontend' }];
  expect(namesOf(workers, {}, all)).toEqual({ Backend: 'Backend', Frontend: 'Frontend' });
  expect(namesOf(workers, { Backend: { ...given('Backend', one), specialistId: 'frontend' } }, all)).toEqual({ Backend: 'Frontend 2', Frontend: 'Frontend' });
  // For a team at work: also not the name of who builds there already.
  expect(namesOf(workers.slice(0, 1), { Backend: { ...given('Backend', one), specialistId: 'frontend' } }, all, ['Frontend'])).toEqual({ Backend: 'Frontend 2' });
});

test('who reads what the same maker built says so', () => {
  expect(sameMaker([one, two], given('R', one), [given('A', one), given('B', two)])).toBe('One built a part of this too, and now also checks it.');
  expect(sameMaker([one, two], given('R', two), [given('A', one)])).toBeNull();
});

const who = (name: string, isReviewer = false) => ({ name, isReviewer });

test('a name gives a picture, and two beside each other differ in shape', () => {
  expect([lookOf(who('Backend'), 0), lookOf(who('Interface'), 1), lookOf(who('Someone'), 2), lookOf(who('Reviewer', true), 0)]).toEqual([
    { shape: 'b', icon: 'database' }, { shape: 'c', icon: 'web' }, { shape: 'b', icon: 'build' }, { shape: 'd', icon: 'rule' },
  ]);
});

const DAY = 24 * 60 * 60 * 1000;
const task = (id: string, more: Partial<Task> = {}) =>
  Task.parse({ id, chatId: 'lead', workerId: 'w', number: 1, title: id, text: '', after: [], isReview: false, createdAt: 1, startedAt: 1, question: null, handedInAt: null, summary: null, check: null, changes: [], takenInAt: null, findings: [], reviewedAt: null, droppedAt: null, ...more });
const result = (state: ResultItem['state']) => ResultItem.parse({ id: 'res', chatId: 'lead', turnId: 't', number: 2, createdAt: 2, kind: 'result', repositories: [], state, problem: null, canBringBack: false });
const stateWith = (state: Team['state'], tasks: Task[], items: Item[] = []) =>
  nextState(emptyState, { type: 'welcome', seq: 0, snapshot: {
    projects: [], repositories: [], agents: [], plugins: [], prompts: [], specialists: [], withSpecialists: 'ask', safeguards: [], lowRoom: null, programs: [], tasks, items, later: [], summary: null, remote: emptyState.remote,
    chats: [aChat('lead', 'p', { team: { itemId: 'card', state, problem: null, messages: 0 } })],
    workers: [aChat('w', 'p', { lead: { chatId: 'lead', itemId: 'card', name: 'Backend', isReviewer: false, taskId: null } })],
    turns: [aTurn('t', 'lead')],
  } });

test('the board: what waits to be accepted needs the user, accepted leaves after a week, thrown away at once', () => {
  const tasks = [task('links', { takenInAt: 3 })];
  const at = (state: ResultItem['state'], now: number) => boardOf(stateWith('done', tasks, [result(state)]), 'p', now).map(({ text, asks }) => [text, asks?.itemId]);
  expect(at('open', 30 * DAY)).toEqual([['Ready to accept', 'res']]);
  expect(boardOf(stateWith('done', tasks, [{ ...result('accepted'), acceptedAt: 5 * DAY }]), 'p', 11 * DAY)).toHaveLength(1); // Accepted long after it came in.
  expect(at('accepted', 6 * DAY)).toEqual([['Accepted', undefined]]);
  expect(at('accepted', 8 * DAY)).toEqual([]);
  expect(at('thrown-away', DAY)).toEqual([]);
  expect(boardOf(stateWith('done', tasks), 'another', DAY)).toEqual([]);
});

test('tests that failed before are named, and apart from those that maybe fail in a new way', () => {
  const said = (repositories: string[], team: Partial<Team>) =>
    redBefore({ chat: aChat('lead', 'p', { repositories: repositories.map((repositoryId) => ({ repositoryId, access: 'change', worktree: null })), team: { itemId: 'card', state: 'done', problem: null, messages: 0, ...team } }), team: null, turns: [], items: [] } as unknown as ChatState, [{ id: 'w', name: 'web' }, { id: 'a', name: 'api' }]);
  expect(said(['w'], {})).toBeNull();
  expect(said(['w'], { testsFailAlready: ['w'] })).toBe('The tests also fail without the work of the team, so they held no task back.');
  expect(said(['w'], { testsFailAlready: ['w'], testsMayFailAnew: ['w'] })).toBe('The tests failed before the team began, and maybe fail in a new way now. Look at what they say.');
  expect(said(['w', 'a'], { testsFailAlready: ['w', 'a'], testsMayFailAnew: ['a'] })).toBe(
    'The tests of web also fail without the work of the team, so they held no task back. The tests of api failed before the team began, and maybe fail in a new way now. Look at what they say.',
  );
});

test('in the chat of a review, a team at work says that the review waits for it', () => {
  const said = (state: Team['state'], isOfOthers: boolean, items: object[] = []) =>
    proposalWaits({ chat: aChat('lead', 'p', { repositories: [{ repositoryId: 'w', access: 'read', worktree: null, ...(isOfOthers && { ofOthers: { commit: 'a', base: 'b' } }) }], team: { itemId: 'card', state, problem: null, messages: 0 } }), items: items as Item[] });
  expect(said('working', true)).toBe('A review to post waits until the team is done.');
  expect(said('working', true, [{ kind: 'review', state: 'dropped' }])).toBe('A review to post waits until the team is done.');
  expect(said('working', true, [{ kind: 'review', state: 'open' }])).toBeNull();
  expect(said('done', true)).toBeNull();
  expect(said('working', false)).toBeNull();
});

test('a pull request that the agent was asked to write waits for the team too', () => {
  const said = (state: Team['state'], ...items: object[]) => proposalWaits({ chat: aChat('lead', 'p', { team: { itemId: 'card', state, problem: null, messages: 0 } }), items: items as Item[] });
  const asked = { kind: 'text', from: 'user', text: WRITE_PULLS.one };
  expect(said('working', asked, { kind: 'team' })).toBe('A pull request to open waits until the team is done.');
  expect(said('working', { kind: 'pull-request', state: 'done' }, { ...asked, text: WRITE_PULLS.many })).toBe('A pull request to open waits until the team is done.');
  expect(said('working', asked, { kind: 'pull-request', state: 'dropped' })).toBeNull();
  expect(said('working', { ...asked, from: 'agent' })).toBeNull();
  expect(said('done', asked)).toBeNull();
});

test('who joins later is told apart from who was there, and keeps the picture of the plan', () => {
  const card = (id: string, number: number, names: string[], isMore?: true) =>
    TeamItem.parse({ id, chatId: 'lead', turnId: 't', number, createdAt: 1, kind: 'team', note: '', state: 'answered', answer: { isStarted: true, text: null }, workers: names.map((name) => ({ name, agentId: 'fake', modelId: 'm', effortId: null, isReviewer: name === 'Reviewer' })), tasks: [], ...(isMore && { isMore }), withoutAgents: [], mode: 'edits', suggestedLimit: 5 });
  const [earlier, first, more] = [card('old', 1, ['Writer'], true), card('card', 5, ['Backend', 'Reviewer']), card('more', 9, ['Writer'], true)];
  const lead = (...names: string[]): ChatState => {
    const state = stateWith('working', [], [earlier, first, more]).chats.get('lead')!;
    const [one] = state.team!.workers;
    return { ...state, team: { ...state.team!, workers: names.map((name) => ({ ...one!, chat: aChat(name, 'p', { title: name, lead: { chatId: 'lead', itemId: 'card', name, isReviewer: name === 'Reviewer', taskId: null } }) })) } };
  };
  const [before, after] = [lead('Backend', 'Reviewer'), lead('Backend', 'Reviewer', 'Writer')];
  expect([peopleBefore(before, first), peopleBefore(before, more), peopleBefore(after, more)]).toEqual([0, 2, 2]);
  expect(membersOf(after).at(-1)!.look).toEqual(lookOf(who('Writer'), peopleBefore(before, more)));
  expect([earlier, first, more].map((item) => [...broughtBy(after, item).values()].map(({ chat }) => chat.title))).toEqual([[], ['Backend', 'Reviewer'], ['Writer']]);

  // Another specialist in the place of one has a name of its own.
  const other = lead('Tester', 'Security');
  const [tester, security] = other.team!.workers;
  security!.chat.lead!.isReviewer = true;
  other.team!.tasks = [task('links', { workerId: tester!.chat.id })];
  const came = broughtBy(other, { ...first, tasks: [{ title: 'links', text: '', worker: 'Backend', after: [] }] });
  expect([...came].map(([name, { chat }]) => [name, chat.title])).toEqual([['Backend', 'Tester'], ['Reviewer', 'Security']]);
});

test('a result of a team says what is not in it, not reviewed, and still open', () => {
  const notes = (state: Team['state'], ...tasks: Task[]) => teamNotes(stateWith(state, tasks).chats.get('lead')!);
  const review = task('review', { isReview: true, number: 9 });
  expect(notes('stopped', task('links', { takenInAt: 3 }), task('button', { number: 2 }), review)).toEqual([
    'Not in here yet: “button”. Accept ends the team, so that will not be done.', 'No other agent has reviewed all of this.',
  ]);
  const found = [{ text: 'It still works', round: 2, isSolved: false }];
  expect(notes('done', task('links', { takenInAt: 3, reviewedAt: 4, findings: found }), review)).toEqual(['The reviewer found something that is still open: “It still works”.']);
  expect(notes('done', task('links', { takenInAt: 3 }))).toEqual([]);
});

const effort = (id: string) => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1) });
const big = model('big', { name: 'Big 2', efforts: [effort('medium'), effort('high')], defaultEffortId: 'medium' });
const small = model('small', { name: 'Small 1', efforts: [], defaultEffortId: null });
const ada = agent('Ada', { models: [big, small], modes: [] });
const usual = { modelId: 'small', effortId: null };
const chose = { name: 'Backend', specialistId: 'backend', agentId: 'Ada', modelId: 'big', effortId: 'high', isReviewer: false, fit: { why: 'strangers could get in.', usual } };

test('the line says what of the setting the lead chose otherwise, and why, with one full stop', () => {
  expect(fitWords([ada], chose, chose.fit, 'gives')).toBe('Your agent chose this model and effort: strangers could get in. The setting gives Small 1.');
  const effortOnly = { why: 'only three short texts', usual: { modelId: 'big', effortId: 'medium' } };
  expect(fitWords([ada], chose, effortOnly, 'gave')).toBe('Your agent chose this effort: only three short texts. The setting gave Medium.');
  expect(fitWords([ada], { ...chose, effortId: null }, effortOnly, 'gives')).toContain('this effort');
  expect(fitWords([ada], { ...chose, modelId: 'small', effortId: null }, { why: 'small', usual: { modelId: 'big', effortId: 'high' } }, 'gives')).toBe('Your agent chose this model and effort: small. The setting gives Big 2, High.');
  // The model of the setting is gone, so there is nothing to name.
  expect(fitWords([ada], chose, { why: 'hard', usual: { modelId: 'old', effortId: 'high' } }, 'gives')).toBe('Your agent chose this model: hard.');
});

test('the reason counts only for exactly what the lead chose', () => {
  expect(fitOf(chose, { ...chose })).toBe(chose.fit);
  for (const other of [{ specialistId: 'frontend' }, { agentId: 'Bo' }, { modelId: 'small' }, { effortId: 'medium' }]) expect(fitOf(chose, { ...chose, ...other })).toBeUndefined();
});

test('one row of the menu goes to the setting and back, as long as that can be chosen', () => {
  expect(backTo([ada], [], chose, chose)).toMatchObject({ text: 'Back to the setting', sub: 'Small 1', choice: { agentId: 'Ada', ...usual } });
  expect(backTo([ada], [], chose, { ...chose, ...usual })).toMatchObject({ text: 'Back to what your agent chose', sub: 'Big 2, High', choice: { modelId: 'big', effortId: 'high' } });
  // Something else again is the user's own, and can still go to the setting.
  expect(backTo([ada], [], chose, { ...chose, effortId: 'medium' })?.text).toBe('Back to the setting');
  expect(backTo([ada], [], chose, { ...chose, specialistId: 'frontend' })).toBeNull();
  expect(backTo([ada], [{ agentId: 'Ada' }], chose, chose)).toBeNull();
  expect(backTo([agent('Ada', { models: [big], modes: [] })], [], chose, chose)).toBeNull();
  expect(backTo([ada], [], { ...chose, fit: undefined }, chose)).toBeNull();
});

const wide = agent('Wide', { models: [model('w')], modes: [mode('ask'), mode('edits'), mode('auto'), mode('full')] });

test('what an agent lacks goes to Accept edits and never to Auto, in one sentence for all with the same reason', () => {
  const all = [given('A', one), given('B', one), given('C', wide)];
  expect(otherwise([one, wide], all, 'full')).toEqual(['Full access is not there for A and B, so they get Accept edits. One does not have Full access.']);
  expect(otherSentences('auto', [{ name: 'A', mode: 'edits', why: 'No.' }, { name: 'B', mode: 'ask', why: 'No.' }])).toEqual(['Auto is not there for A, so it gets Accept edits. No.', 'Auto is not there for B, so it gets Ask. No.']);
  expect(whyNotMode([one, wide], [given('A', one)], 'full')).toBe('One does not have Full access.');
  expect(whyNotMode([one, wide], all, 'full')).toBeNull();
  // In Settings there is no plan: grey only when nobody here has it.
  expect(nobodyHas([one, two], 'full')).toBe('One does not have Full access.');
  expect(nobodyHas([one, two, wide], 'full')).toBeNull();
  // One that is not on this computer has no models. It does not count as one that can.
  const missing = agent('Missing', { models: [], modes: [], problem: { code: 'agent-not-installed', message: 'It is not installed.', fix: 'Install it.' } });
  expect(nobodyHas([one, missing], 'full')).toBe('One does not have Full access.');
  expect(nobodyHas([missing], 'full')).toBeNull();
});

test('a plan from before the user could choose starts in Accept edits, and never says that the team had Auto', () => {
  const before = { id: 'i', chatId: 'c', turnId: 't', number: 1, createdAt: 1, kind: 'team', note: '', tasks: [], withoutAgents: [], suggestedLimit: 10, workers: [], mode: 'auto' };
  expect(startsIn(TeamItem.parse({ ...before, state: 'open', answer: null }).mode)).toBe('edits');
  expect(approvedMode(TeamItem.parse({ ...before, state: 'answered', answer: { isStarted: true, text: null } }))).toBeUndefined();
  expect(approvedMode(TeamItem.parse({ ...before, state: 'answered', answer: { isStarted: true, text: null, mode: 'auto' } }))).toBe('auto');
});

test('a team starts careful, and what is wider is said with the names of who has it', () => {
  expect(['ask', 'edits', 'plan', 'auto', 'full', undefined].map(startsIn)).toEqual(['ask', 'edits', 'edits', 'edits', 'edits', 'edits']);
  expect(worksIn('full', null)).toBe('They work in Full access and ask nothing, also not before a push.');
  expect(worksIn('full', ['Backend'])).toBe('Backend works in Full access and asks nothing, also not before a push.');
  expect(worksIn('auto', ['A', 'B'])).toBe('A and B work in Auto: another model judges what they do, and not you.');
  expect(fullWords(null)).toMatch(/^Everyone who changes files will do anything/);
  expect(fullWords({ where: 'a new chat' })).toMatch(/^When your agent starts a team by itself in a new chat, everyone who changes files will do anything/);
  expect(fullWords({ builder: 'Backend' })).toBe('Backend will do anything without asking, also push, post under your name and change files outside its own copy. Puffin cannot take back what it does outside its copy.');
});

test('“only from its next turn” is about the turn that ran then, and is gone with it', () => {
  const later = { mode: 'auto' as const, turns: [{ chatId: 'a', name: 'Backend', turnId: '1' }, { chatId: 'b', name: 'Frontend', turnId: '2' }] };
  const at = (turnId: string, chatId: string, isWorking = true) => ({ chatId, turnId, isWorking });
  expect(laterWords(later, [at('1', 'a'), at('2', 'b')])).toBe('For Backend and Frontend, Auto only fully counts from their next turns.');
  // Backend went on with another task: it has Auto there.
  expect(laterWords(later, [at('3', 'a'), at('2', 'b')])).toBe('For Frontend, Auto only fully counts from its next turn.');
  expect(laterWords(later, [at('3', 'a'), at('2', 'b', false)])).toBeNull();
  expect(laterWords({ ...later, mode: null }, [at('1', 'a')])).toBe('For Backend, this only fully counts from its next turn.');
});
