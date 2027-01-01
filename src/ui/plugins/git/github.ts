import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { PullRequest, Watch } from '../../../plugins/git/contract.ts';
import { Source } from '../../../protocol/index.ts';
export { nameOf } from '../../chat/linked.ts';
import { isRecord } from '../../lib/check.ts';
import { sharedStore } from '../../lib/saved.ts';
import { openTab } from '../../panes/workspace.ts';
import { sharedTopic } from '../link.ts';
import { pluginsOn } from '../registry.ts';
import { link } from './repository.ts';

// Issues and pull requests, through the user's own `gh`. What others wrote there is never more than a text.

export const accounts = sharedTopic(link, 'account');
export const issues = sharedTopic(link, 'issues');
export const pulls = sharedTopic(link, 'pulls');
export const watches = sharedTopic(link, 'watches');

export const TABS = { issue: 'git.issue', 'pull-request': 'git.pull-request' } as const satisfies Record<Source['kind'], string>;

const MOST_KNOWN = 100;

/** The titles of what was opened, by address, so that a tab has its name after a restart too. */
export const known = sharedStore<Record<string, Source>>('sources', {}, (saved) =>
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

/** Whether these repositories are on GitHub, as far as it is known. */
export function useOnGitHub(repositoryIds: string[]): ReadonlyMap<string, boolean> {
  const all = repositoryIds.join(' ');
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = canRead() ? all.split(' ').filter(Boolean).map((repositoryId) => accounts.subscribe({ repositoryId }, listener)) : [];
      return () => stops.forEach((stop) => stop());
    },
    [all],
  );
  const known = useSyncExternalStore(subscribe, () =>
    all.split(' ').filter((repositoryId) => repositoryId && accounts.seen({ repositoryId }).value).map((repositoryId) => `${repositoryId}=${accounts.seen({ repositoryId }).value!.isOnGitHub}`).join(' '),
  );
  return useMemo(() => new Map(known.split(' ').filter(Boolean).map((one) => [one.slice(0, one.lastIndexOf('=')), one.endsWith('=true')])), [known]);
}

/** In Puffin's own tab, beside the chat that it belongs to. */
/** Beside the focused pane, or in the pane of this tab. */
export function openPull({ url, number }: { url: string; number: number }, beside?: string) {
  const repository = /^https:\/\/[^/]+\/([^/]+\/[^/]+)\//.exec(url)?.[1] ?? '';
  if (!known.get()[url]) learn({ kind: 'pull-request', url, repository, number, title: `Pull request ${number}` });
  return openTab(TABS['pull-request'], url, beside ? { beside } : { isBeside: true });
}

export const canRead = () => pluginsOn().some(({ id }) => id === 'git');

/** Only of the user's repositories, or of these: the engine asks nobody about another one. */
export const read = (address: string, among?: string[]) => link.call('read', { repositoryId: null, link: address, ...(among && { among }) });

export const isOnWatch = (watch: Watch | undefined): watch is Watch => watch !== undefined && watch.state !== 'ended';
export const watchOf = (all: Watch[] | undefined, url: string) => all?.findLast(({ source }) => source.url === url);

/** Who it is from, for a line. */
export const nameOfAuthor = ({ author: { login, isBot }, isMine }: Pick<PullRequest, 'author' | 'isMine'>) => (isMine ? 'you' : isBot ? `${login} (bot)` : login);
