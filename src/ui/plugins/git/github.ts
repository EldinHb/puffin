import type { PullRequest, Watch } from '../../../plugins/git/contract.ts';
import { Source } from '../../../protocol/index.ts';
import { openNewChat } from '../../chat/actions.ts';
import { choose, drafts, setDraft } from '../../chat/drafts.ts';
import { writeOn } from '../../chat/prompts.ts';
import { engineState } from '../../client.ts';
import { isRecord } from '../../lib/check.ts';
import { focusInside } from '../../lib/focus.ts';
import { savedStore } from '../../lib/saved.ts';
import { openTab } from '../../panes/workspace.ts';
import { sharedTopic } from '../link.ts';
import { pluginsOn } from '../registry.ts';
import { whereNow } from '../where.ts';
import { link } from './repository.ts';

// Issues and pull requests, through the user's own `gh`. What others wrote there is never more than a text.

export const accounts = sharedTopic(link, 'account');
export const issues = sharedTopic(link, 'issues');
export const pulls = sharedTopic(link, 'pulls');
export const watches = sharedTopic(link, 'watches');

export const TABS = { issue: 'git.issue', 'pull-request': 'git.pull-request' } as const satisfies Record<Source['kind'], string>;

export const nameOf = ({ kind, number }: Pick<Source, 'kind' | 'number'>) => `${kind === 'issue' ? 'Issue' : 'Pull request'} ${number}`;

const MOST_KNOWN = 100;

/** The titles of what was opened, by address, so that a tab has its name after a restart too. */
export const known = savedStore<Record<string, Source>>('sources', {}, (saved) =>
  isRecord(saved) ? Object.fromEntries(Object.entries(saved).flatMap(([url, one]) => (Source.safeParse(one).success ? [[url, one as Source]] : []))) : null,
);

export function learn(source: Source) {
  if (known.get()[source.url]?.title === source.title) return;
  known.set((now) => Object.fromEntries([...Object.entries(now).filter(([url]) => url !== source.url), [source.url, source] as const].slice(-MOST_KNOWN)));
}

export function openSource(source: Source) {
  learn(source);
  return openTab(TABS[source.kind], source.url);
}

const LINK = /^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/(issues|pull)\/\d+(?:[/?#]\S*)?$/;

/** The address when this is the link of an issue or a pull request, and nothing else. */
export const linkIn = (text: string) => (LINK.test(text.trim()) ? text.trim() : null);

export const canRead = () => pluginsOn().some(({ id }) => id === 'git');

export const read = (address: string) => link.call('read', { repositoryId: null, link: address });

/** The project in which a chat about this repository starts: the one in view when it has it, or else the one that has only it. */
export function projectWith(repositoryId: string) {
  const has = engineState().projects.filter(({ repositories }) => repositories.some((one) => one.repositoryId === repositoryId));
  const now = whereNow().project?.id;
  return has.find(({ id }) => id === now) ?? has.find(({ repositories }) => repositories.length === 1) ?? has[0] ?? null;
}

const FIRST_WORDS: Record<Source['kind'], string> = { issue: 'Solve this issue.', 'pull-request': 'Look at this pull request.' };

/** A new chat that takes it along. The user says what should happen with it, and sends it. */
export function talkAbout(source: Source, repositoryId: string) {
  const tab = openNewChat();
  const project = projectWith(repositoryId);
  choose(tab.id, { source, ...(project && { projectId: project.id }) });
  if (!drafts.get()[tab.id]?.trim()) setDraft(tab.id, FIRST_WORDS[source.kind]);
  writeOn(tab);
}

/** A pasted link becomes the issue itself, when it can be read. Until then, and otherwise, it stays the text that it is. */
export async function takeAlong(tabId: string, address: string) {
  const found = await read(address).catch(() => null);
  const draft = drafts.get()[tabId];
  if (!found || !draft?.includes(address)) return;
  learn(found.source);
  choose(tabId, { source: found.source });
  setDraft(tabId, draft.replace(address, '').trim());
  focusInside(tabId);
}

export const isOnWatch = (watch: Watch | undefined): watch is Watch => watch !== undefined && watch.state !== 'ended';
export const watchOf = (all: Watch[] | undefined, url: string) => all?.findLast(({ source }) => source.url === url);

const WATCHED: Record<Exclude<Watch['state'], 'ended'>, string> = { watching: 'Watched', working: 'An agent works on it', sending: 'Sending', 'needs-you': 'Needs you', paused: 'Watching is paused' };

/** Who it is from, for a line. */
export const nameOfAuthor = ({ author: { login, isBot }, isMine }: Pick<PullRequest, 'author' | 'isMine'>) => (isMine ? 'you' : isBot ? `${login} (bot)` : login);

/** What matters most about a pull request now, in a few words. */
export function gist({ isDraft, checks, review, openComments, isMine, state }: PullRequest, watch: Watch | undefined): string {
  if (state !== 'open') return state === 'merged' ? 'Merged' : 'Closed';
  if (isOnWatch(watch)) return WATCHED[watch.state as keyof typeof WATCHED];
  if (!isMine) return review === 'asked' ? 'To review' : review === 'approved' ? 'Approved' : isDraft ? 'Draft' : '';
  if (checks === 'failed') return 'Checks failed';
  if (openComments) return openComments === 1 ? '1 comment' : `${openComments} comments`;
  if (review === 'changes-asked') return 'Asks for changes';
  if (review === 'approved') return 'Approved';
  if (checks === 'running') return 'Checks run';
  return isDraft ? 'Draft' : '';
}
