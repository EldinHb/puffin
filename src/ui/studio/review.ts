import { ProblemError, type PluginProposal, type ResultItem } from '../../protocol/index.ts';
import { accept, dealings } from '../chat/results.ts';
import { engineState, request } from '../client.ts';

/** The work of this chat that is not in its project yet. */
const openResult = (chatId: string): ResultItem | undefined => engineState().chats.get(chatId)?.items.findLast((item) => item.kind === 'result' && item.state === 'open') as ResultItem | undefined;

/** After the yes of the user: first the work comes in the project of the plugin, as with any Accept, and then it is installed. */
export async function acceptAndInstall(chatId: string, proposal: PluginProposal): Promise<string> {
  const result = openResult(chatId);
  if (result) {
    await accept(result);
    const problem = dealings.get()[result.id]?.problem;
    if (problem) throw new ProblemError(problem.code, problem.message, problem.fix);
    if (openResult(chatId)?.id === result.id) throw new ProblemError('busy', 'The work of this chat is still being accepted.', 'Try again in a moment.');
  }
  return (await request('installPlugin', { proposalId: proposal.id })).pluginId;
}
