import { visible, type BranchesOf, type Chat, type ResultItem } from '../../protocol/index.ts';
import { hasMerged } from './branch-words.ts';

// Which way to accept comes first on the card of a result. The engine says how the branches are.

type Branch = BranchesOf['branches'][number];

export interface Ways {
  /**
   * What the main button does. "new": into a new branch, with its name on the card. "into": into the branch where the work stands.
   * "main": first on the default branch, because its branch is merged. "choose": its branch cannot take it now, so the user chooses which new one.
   */
  first: 'new' | 'into' | 'main' | 'choose';
  /** Where the work stands, or null when that is not one branch for all. */
  target: string | null;
  /** The branches of this chat below it: a new one would have their commits too. */
  buildsOn: string[];
  /** The default branch, when all have the same. */
  main: string | null;
  /** Other branches of this chat that can take it now. */
  others: string[];
  /** About its branch, in one sentence. */
  about: string | null;
}

const only = (names: (string | null)[]) => (new Set(names).size === 1 ? names[0]! : null);

/** Why the engine would not bring anything into this branch of the chat, and what that means for the user. */
function wrongWith({ name: raw, state, pull }: Branch): string | null {
  const name = visible(raw);
  if (pull?.state === 'closed') return `Pull request ${pull.number} of ${name} is closed.`;
  if (state === 'gone') return `The branch ${name} is not there any more.`;
  if (state === 'behind') return `${name} has newer commits on the remote. Get those first, or choose a new branch.`;
  if (state === 'diverged') return `${name} has other commits on the remote than here. Bring the two together first, or choose a new branch.`;
  return null;
}

export function waysFor({ repositories }: Pick<ResultItem, 'repositories'>, chat: Pick<Chat, 'repositories'> | undefined, places: BranchesOf[]): Ways {
  const all = repositories.filter(({ accepted }) => !accepted).map(({ repositoryId }) => {
    const place = places.find((one) => one.repositoryId === repositoryId);
    // What the chat says is where Accept goes, also while this is asked again.
    const target = chat?.repositories.find((one) => one.repositoryId === repositoryId)?.worktree?.target ?? null;
    return { place, target, on: place?.branches.find(({ name }) => name === target) };
  });
  const target = only(all.map((one) => one.target));
  const ofChat = all.flatMap(({ on }) => (on?.isOfChat ? [on] : []));
  const ways = {
    target,
    buildsOn: [...new Set(ofChat.map(({ name }) => name))],
    main: only(all.map(({ place }) => place?.branches.find(({ isDefault }) => isDefault)?.name ?? null)),
    others: (all[0]?.place?.branches ?? [])
      .filter((one) => one.isOfChat && one.name !== target && !wrongWith(one) && !hasMerged(one))
      .map(({ name }) => name)
      .filter((name) => all.every(({ place }) => place?.branches.some((one) => one.isOfChat && one.name === name))),
  };
  const merged = ofChat.find(hasMerged);
  if (merged) {
    const { pull } = merged;
    const name = visible(merged.name);
    const says = pull?.state === 'merged' ? `Pull request ${pull.number} of ${name} is merged already` : `${name} is merged into the default branch already`;
    return { ...ways, first: 'main', about: `${says}, so this work needs a new branch.` };
  }
  const wrong = ofChat.map(wrongWith).find((one) => one !== null);
  if (wrong) return { ...ways, first: 'choose', about: wrong };
  // Nothing to open a pull request on without a remote. Then only a chat that has branches of its own already began something separate.
  const isNew = all.some(({ place, on }) => place && (place.hasRemote || place.branches.some(({ isOfChat }) => isOfChat)) && (on ? on.isShared && !on.isOfChat : place.target === null));
  const pull = target !== null && !isNew ? all.find(({ on }) => on?.pull && on.pull.state !== 'closed')?.on?.pull : undefined;
  return { ...ways, first: isNew ? 'new' : 'into', about: pull ? `${visible(target!)} belongs to pull request ${pull.number}.` : null };
}
