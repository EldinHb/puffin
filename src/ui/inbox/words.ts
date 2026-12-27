import { resultStatus, type NeedsYouItem, type Waiting, type WaitingKind, type WaitingRow } from '../../protocol/index.ts';
import { engineState } from '../client.ts';
import type { IconName } from '../icons/icons.ts';
import { iconNamed } from '../icons/named.ts';
import { plural } from '../lib/text.ts';
import { wordsFor } from '../studio/studio.ts';

// How the Inbox names things. All of it is in the words of Puffin, except the question of an agent.

export function nameOfItem(item: NeedsYouItem): string {
  switch (item.kind) {
    case 'question':
      return item.question;
    case 'approval':
      return `Approve: ${item.title}`;
    case 'plan':
      return 'A plan is ready';
    case 'team':
      return item.isMore ? 'Asks for more workers' : 'Proposes a team';
    case 'repository':
      return 'Asks for a repository';
    case 'limit':
      return 'Stopped at its limit';
    case 'watch':
      return item.why === 'stranger' ? 'A comment to look at' : 'Stopped watching';
    case 'result':
      return wordsFor(item.chatId, resultStatus(item).text);
    case 'pull-request':
      return 'Pull request to open';
    case 'review':
      return 'Review to post';
  }
}

const agentName = (id: string) => engineState().agents.find((agent) => agent.id === id)?.name ?? 'The agent';
const PLAIN: Partial<Record<WaitingKind, string>> = { stuck: 'The team got stuck', failed: 'The agent could not finish this', cut: 'Stopped, because Puffin restarted' };
export const nameOf = ({ kind, item, wait, limit }: Waiting): string =>
  item ? nameOfItem(item) : wait ? wait.title : limit ? `${agentName(limit.agentId)} ${limit.isOver ? 'can go on again' : 'is at its limit'}` : (PLAIN[kind] ?? 'Has answered');

/** Of three or more. */
const MANY: Record<Exclude<WaitingKind, 'agent-limit'>, string> = {
  question: 'questions',
  approval: 'approvals',
  plan: 'plans to look at',
  team: 'teams to look at',
  repository: 'repositories to add',
  limit: 'chats at their limit',
  watch: 'pull requests that need you',
  stuck: 'teams that got stuck',
  failed: 'chats that could not finish',
  cut: 'chats were cut off',
  plugin: 'schedules that cannot go on',
  result: 'results to look at',
  answer: 'answers',
  'pull-request': 'pull requests to open',
  review: 'reviews to post',
};

export const isLine = ({ all }: WaitingRow) => all.length > 1;
export const titleOf = (row: WaitingRow) => (isLine(row) && row.kind !== 'agent-limit' ? `${row.all.length} ${MANY[row.kind]}` : nameOf(row.all[0]!));

export const projectName = (id: string | null) => engineState().projects.find((project) => project.id === id)?.name ?? '';
/** The chat, the schedule, or what else it is about. */
export const aboutOf = ({ chatId, wait }: Waiting) => (wait ? wait.about : (engineState().chats.get(chatId ?? '')?.chat.title ?? ''));
export const placeOf = (row: WaitingRow) => (isLine(row) ? (row.kind === 'agent-limit' ? `${row.all.length} chats wait` : projectName(row.projectId)) : aboutOf(row.all[0]!));

const ICONS: Record<Exclude<WaitingKind, 'result' | 'plugin'>, IconName> = {
  question: 'help', approval: 'shield', plan: 'checklist', team: 'checklist', repository: 'folder', limit: 'pause_circle', 'agent-limit': 'pause_circle', watch: 'error',
  stuck: 'error', failed: 'error', cut: 'pause_circle', answer: 'forum', 'pull-request': 'arrow_upward', review: 'checklist',
};
export function iconOf({ kind, item, wait, limit }: Pick<Waiting, 'kind' | 'item' | 'wait' | 'limit'>): IconName {
  if (limit?.isOver) return 'play_arrow';
  if (kind === 'result') return item?.kind === 'result' && resultStatus(item).icon === 'problem' ? 'error' : 'check_circle';
  if (kind !== 'plugin') return ICONS[kind];
  const manifest = engineState().plugins.find(({ id }) => id === wait?.pluginId)?.manifest;
  const tab = manifest?.tabs.find(({ id }) => id === wait?.opens?.tabId);
  return tab ? iconNamed(tab.icon) : 'error';
}

const MINUTE = 60_000;
/** The largest unit that says enough. */
function parts(time: number, now: number): [count: number, unit: 'minute' | 'hour' | 'day'] {
  const minutes = Math.max(0, Math.floor((now - time) / MINUTE));
  if (minutes < 60) return [minutes, 'minute'];
  return minutes < 24 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / (24 * 60)), 'day'];
}

/** For the list: "Now", "12 min", "2 h" or "3 d". */
export function shortWait(since: number, now: number): string {
  const [count, unit] = parts(since, now);
  return count === 0 ? 'Now' : `${count} ${{ minute: 'min', hour: 'h', day: 'd' }[unit]}`;
}

/** "waits for 9 minutes", or "just now". */
export function longWait(since: number, now: number): string {
  const [count, unit] = parts(since, now);
  return count === 0 ? 'just now' : `waits for ${plural(count, unit)}`;
}

/** "asked 9 minutes ago", or "asked just now". */
export function longAsked(since: number, now: number): string {
  const [count, unit] = parts(since, now);
  return `asked ${count === 0 ? 'just now' : `${plural(count, unit)} ago`}`;
}
