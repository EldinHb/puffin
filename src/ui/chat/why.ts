import type { ApprovalItem } from '../../protocol/index.ts';

/** Says who asks, and why. A reason of the agent itself stands as its own sentence. */
export function whoAndWhy(who: string, { byAgent, reason }: Pick<ApprovalItem, 'byAgent' | 'reason'>, /** Someone of a team asks, and that has a mode of its own. */ isOfTeam = false): string {
  if (!reason) return byAgent ? `${who} asks this before it goes on.` : `${who} asks this, because ${isOfTeam ? 'this team' : 'this chat'} asks first in its mode.`;
  // Only a sentence that can stand after "because".
  return !byAgent && /^(It|This|There|A|An|The) /.test(reason) ? `${who} asks this, because ${reason[0]!.toLowerCase()}${reason.slice(1)}` : `${who} asks this. ${reason}`;
}
