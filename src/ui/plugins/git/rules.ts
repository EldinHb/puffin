import type { CallParams } from '../../../plugin-api/index.ts';
import type { git, SafeRules } from '../../../plugins/git/contract.ts';
import { openTab } from '../../panes/workspace.ts';
import { sharedTopic } from '../link.ts';
import { act } from './proposals.ts';
import { link } from './repository.ts';

// What Puffin may approve in a repository, and what these rules would have done until now. Nothing is approved here.

export const trials = sharedTopic(link, 'trial');
export const openRules = (repositoryId: string) => openTab('git.trial', repositoryId);

export const rulesKey = (repositoryId: string) => `rules ${repositoryId}`;
type Change = Omit<CallParams<typeof git, 'setRules'>, 'repositoryId'>;

/** What the user changed and the engine did not take yet, by repository. */
const going = new Map<string, { rules: SafeRules; last: Promise<boolean> }>();

/** One after the other, each from what the one before made of it, so that a quick second click is not lost. */
export function setRules(repositoryId: string, change: (now: SafeRules) => Change): Promise<boolean> {
  const before = going.get(repositoryId);
  const now = before?.rules ?? trials.seen({ repositoryId }).value!.rules;
  const own = change(now);
  const send = () => act(rulesKey(repositoryId), () => link.call('setRules', { repositoryId, ...own }));
  const last = before ? before.last.then(send) : send();
  const one = { rules: { ...now, ...own }, last };
  going.set(repositoryId, one);
  void last.then(() => {
    if (going.get(repositoryId) === one) going.delete(repositoryId);
  });
  return last;
}
