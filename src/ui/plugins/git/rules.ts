import type { CallParams } from '../../../plugin-api/index.ts';
import type { git } from '../../../plugins/git/contract.ts';
import { openTab } from '../../panes/workspace.ts';
import { sharedTopic } from '../link.ts';
import { act } from './proposals.ts';
import { link } from './repository.ts';

// What Puffin may approve in a repository, and what these rules would have done until now. Nothing is approved here.

export const trials = sharedTopic(link, 'trial');
export const openRules = (repositoryId: string) => openTab('git.trial', repositoryId);

export const rulesKey = (repositoryId: string) => `rules ${repositoryId}`;
export const setRules = (repositoryId: string, change: Omit<CallParams<typeof git, 'setRules'>, 'repositoryId'>) => act(rulesKey(repositoryId), () => link.call('setRules', { repositoryId, ...change }));
