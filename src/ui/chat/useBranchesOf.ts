import { useEffect, useMemo } from 'react';
import type { Chat, ChatState, Problem } from '../../protocol/index.ts';
import { useStore } from '../lib/store.ts';
import { useOnGitHub } from '../plugins/git/github.ts';
import { branchesNow, type BranchesNow } from './branch-words.ts';
import { lookAtBranches, looking, useBranches } from './branches.ts';
import { isAtWork } from './turns.ts';

const LOOKS_AGAIN = 30_000;

export interface BranchesOfChat extends BranchesNow {
  /** Puffin asks the remotes and GitHub now. */
  isLooking: boolean;
  /** Why it could not, and since when what it shows is from before. */
  problem: Problem | null;
  seenAt: number | null;
}

/** The branches of a chat as they are now. With `looksToo` it asks the remotes, and again for as long as that does not work. */
export function useBranchesOf(chat: Chat, looksToo: boolean): BranchesOfChat {
  const hasSome = chat.repositories.some(({ branches }) => branches?.length);
  const places = useBranches(chat.id, hasSome, looksToo);
  const onGitHub = useOnGitHub(hasSome ? chat.repositories.map(({ repositoryId }) => repositoryId) : []);
  const isLooking = useStore(looking, (all) => all.includes(chat.id));
  const now = useMemo(() => branchesNow(chat, places, (id) => onGitHub.get(id)), [chat, places, onGitHub]);
  const problem = places?.find((one) => one.problem)?.problem ?? null;
  const isStuck = looksToo && problem !== null;
  useEffect(() => {
    if (!isStuck) return;
    const timer = setInterval(() => void lookAtBranches(chat.id), LOOKS_AGAIN);
    return () => clearInterval(timer);
  }, [chat.id, isStuck]);
  const seen = now.rows.flatMap(({ all }) => all.flatMap(({ pull }) => pull?.seenAt ?? []));
  return { ...now, isLooking, problem, seenAt: seen.length ? Math.min(...seen) : null };
}

/** Why no other branch can be chosen now. Null when one can. */
export function whyFixed(chat: ChatState): string | null {
  if (!isAtWork(chat)) return null;
  return `The ${chat.chat.team?.state === 'working' ? 'team' : 'agent'} is working. You can choose another branch when it is done.`;
}
