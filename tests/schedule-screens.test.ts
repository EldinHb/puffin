import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { When } from '../src/plugins/schedules/contract.ts';
import type { Agent, AgentMode, ChatState, Repository, ResultItem } from '../src/protocol/index.ts';
import { runStatus, withoutOldRuns } from '../src/ui/chat/runs.ts';
import type { Written } from '../src/ui/plugins/schedules/draft.ts';
import { meantFor, nameOf, shortMoment } from '../src/ui/plugins/schedules/words.ts';
import { newsOfChats } from '../src/ui/shell/news.ts';
import { aChat, aTurn } from './records.ts';

vi.stubGlobal('window', { puffin: { listen: () => {} } });
vi.stubGlobal('addEventListener', () => {}); // What is saved listens to the page.
const { NO_CHOICE } = await import('../src/ui/chat/drafts.ts');
const { hasAgreed, newSchedule, whyNoCopy, readDraft, toggleDay, whenAs, whenProblem, withAgent } = await import('../src/ui/plugins/schedules/draft.ts');

const mode = (id: string, kind: AgentMode['kind']) => ({ id, kind, name: id, description: '' }) as AgentMode;
const model = (id: string, withoutModes: { modeId: string; reason: string }[] = []) => ({ id, name: id, efforts: [], defaultEffortId: null, hasPrice: true, withoutModes });
const agent = (id: string, modes: AgentMode[], defaultModeId: string) => ({ id, name: id, modes, defaultModeId, models: [model(`${id}-one`), model(`${id}-two`, [{ modeId: 'auto', reason: 'No.' }])], defaultModelId: `${id}-one`, problem: null }) as unknown as Agent;

const has = {
  repositories: [{ id: 'r', noWorktrees: null }, { id: 'bare', noWorktrees: { code: 'no-git', message: 'This folder is not in a git repository.', fix: null } }] as unknown as Repository[],
  projects: [{ id: 'p', name: 'Garden', createdAt: 1, repositories: [{ repositoryId: 'r', access: 'change' as const }], notes: null, studio: null }],
  agents: [agent('a', [mode('ask', 'ask'), mode('edits', 'edits'), mode('auto', 'auto'), mode('full', 'full')], 'full'), agent('b', [mode('full', 'full'), mode('workspace', 'edits')], 'full')],
};
const made = (): Written => newSchedule(has, { ...NO_CHOICE, modeId: 'full', stop: { at: 25 } })!;

test('a new schedule never takes over the mode or the limit of a chat', () => {
  expect(made()).toMatchObject({ modeId: 'edits', limit: null, projectId: 'p', agentId: 'a' });
  expect(newSchedule({ ...has, projects: [] }, NO_CHOICE)).toBeNull();
  expect(newSchedule({ ...has, agents: [] }, NO_CHOICE)).toBeNull();
});

test('a new schedule rather begins in a project that can have copies', () => {
  const bare = { ...has.projects[0]!, id: 'q', repositories: [{ repositoryId: 'bare', access: 'change' as const }] };
  expect(newSchedule({ ...has, projects: [...has.projects, bare] }, { ...NO_CHOICE, projectId: 'q' })).toMatchObject({ projectId: 'p' });
  expect(whyNoCopy(has, bare)).toBe('Not in a git repository');
  expect(whyNoCopy(has, has.projects[0]!)).toBeNull();
  // The engine looks again, and says why not.
  expect(newSchedule({ ...has, projects: [bare] }, NO_CHOICE)).toMatchObject({ projectId: 'q' });
});

test('a yes to full access is for one project and one agent', () => {
  const saved = { ...made(), modeId: 'full' };
  expect(hasAgreed(saved, { ...saved, modeId: 'edits', text: 'Other' }, 'full')).toBe(true);
  expect(hasAgreed(saved, { ...saved, projectId: 'q' }, 'full')).toBe(false);
  expect(hasAgreed(saved, { ...saved, agentId: 'b' }, 'full')).toBe(false);
  expect(hasAgreed(made(), made(), 'full')).toBe(false);
});

test('another agent begins careful too, and another model keeps the mode when it has it', () => {
  expect(withAgent({ ...made(), modeId: 'full' }, has, { agentId: 'b' })).toMatchObject({ agentId: 'b', modelId: 'b-one', modeId: 'workspace' });
  expect(withAgent({ ...made(), modeId: 'ask' }, has, { modelId: 'a-two' })).toMatchObject({ modelId: 'a-two', modeId: 'ask' });
  expect(withAgent({ ...made(), modeId: 'auto' }, has, { modelId: 'a-two' })).toMatchObject({ modeId: 'edits' });
});

test('another rhythm keeps the time and the days that it can, and at least one day stays', () => {
  const days: When = { kind: 'days', days: [1, 3], time: '18:30' };
  expect(whenAs('hours', days, '2026-12-26')).toEqual({ kind: 'hours', every: 2, between: null, days: [1, 3] });
  expect(whenAs('month', days, '2026-12-26')).toEqual({ kind: 'month', day: 1, time: '18:30' });
  expect(whenAs('once', days, '2026-12-26')).toEqual({ kind: 'once', date: '2026-12-26', time: '18:30' });
  expect(whenAs('days', days, '2026-12-26')).toBe(days);
  expect(toggleDay([1, 3], 2)).toEqual([1, 2, 3]);
  expect(toggleDay([1, 3], 3)).toEqual([1]);
  expect(toggleDay([1], 1)).toBeNull();
  expect(whenProblem(days)).toBeNull();
  expect(whenProblem({ ...days, time: '' })).toBe('Write the time as 09:00.');
});

test('a draft comes back after a restart, and a half typed time does not cost the rest', () => {
  const saved = made();
  const written = { ...saved, text: 'Look', when: { ...saved.when, time: '' } };
  expect(readDraft({ written, agreesToFull: true }, saved)).toEqual({ written: { ...saved, text: 'Look' }, agreesToFull: true });
  expect(readDraft({ written: { text: 3 } }, saved)).toBeNull();
  expect(readDraft(undefined, saved)).toBeNull();
});

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-25T12:00') }));
afterEach(() => vi.useRealTimers());

test('times and names in words', () => {
  expect(shortMoment('2026-12-25T18:00')).toBe('18:00');
  expect(shortMoment('2026-12-28T09:00')).toBe('Mon 09:00');
  expect(shortMoment('2027-01-15T09:00')).toBe('15 January 2027');
  const at = Date.parse('2026-12-25T09:01');
  expect(meantFor('2026-12-25T09:00', at)).toBeNull();
  expect(meantFor('2026-12-25T07:00', at)).toBe('Meant for 07:00');
  expect(meantFor('2026-12-23T07:00', at)).toBe('Meant for 23 December at 07:00');
  expect(meantFor(null, at)).toBe('Started by you');
  expect(nameOf({ name: ' ', text: 'Look for old packages\nand more' })).toBe('Look for old packages');
  expect(nameOf({ name: '', text: '' })).toBe('New schedule');
});

function run(id: string, scheduleId: string | null, createdAt: number, state: 'done' | 'working' | 'failed', { number = 1, changed = false } = {}): ChatState {
  const result = { id: `${id}-r`, chatId: id, turnId: `${id}-t`, number: 1, createdAt, kind: 'result', state: 'open', repositories: [], problem: null } as unknown as ResultItem;
  return {
    chat: { ...aChat(id, 'p'), createdAt, ...(scheduleId && { schedule: { id: scheduleId, name: 'Packages' } }) },
    loaded: true,
    turns: [aTurn(`${id}-t`, id, { number, state, endedAt: state === 'working' ? null : 1 })],
    items: changed ? [result] : [],
  };
}

test('the list has the last run of each schedule, and older ones that work or need the user', () => {
  const all = [run('chat', null, 1, 'done'), run('old', 's', 1, 'done'), run('failed', 's', 2, 'failed'), run('ready', 's', 3, 'done', { changed: true }), run('works', 's', 4, 'working'), run('last', 's', 5, 'done'), run('other', 't', 1, 'done')];
  expect(withoutOldRuns(all).map(({ chat }) => chat.id)).toEqual(['chat', 'ready', 'works', 'last', 'other']);
});

test('a run that changed nothing says so', () => {
  expect(runStatus(run('a', 's', 1, 'done')).text).toBe('Nothing changed');
  expect(runStatus(run('a', 's', 1, 'done', { changed: true })).text).toBe('Ready to accept');
  expect(runStatus(run('a', 's', 1, 'failed')).text).toBe('Failed');
});

const chats = (...all: ChatState[]) => new Map(all.map((one) => [one.chat.id, one]));

test('a run tells nothing outside the Inbox, also when it failed, until the user writes in it', () => {
  expect(newsOfChats(chats(run('a', 's', 1, 'done', { changed: true }), run('b', 's', 1, 'failed')))).toEqual([]);
  expect(newsOfChats(chats(run('a', 's', 1, 'done', { number: 2 }), run('b', null, 1, 'done'))).map(({ id }) => id)).toEqual(['a', 'b']);
});

test('what the team of a run does afterwards belongs to that run', () => {
  const withTeam = (first: ChatState, startedBy: 'team' | 'user'): ChatState => ({ ...first, turns: [...first.turns, aTurn('later', first.chat.id, { number: 2, state: 'done', endedAt: 2, startedBy })] });
  expect(newsOfChats(chats(withTeam(run('a', 's', 1, 'done'), 'team')))).toEqual([]);
  expect(newsOfChats(chats(withTeam(run('a', 's', 1, 'done'), 'user')))).toHaveLength(1);
  const changed = run('a', 's', 1, 'done', { changed: true });
  const accepted = { ...changed, items: changed.items.map((item) => ({ ...item, state: 'accepted' }) as ResultItem) };
  expect(runStatus(withTeam(accepted, 'team')).text).not.toBe('Nothing changed');
});
