import { limitOf, ProblemError } from '../../protocol/index.ts';
import { engineState, request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { moment, plural } from '../lib/text.ts';
import { showSnack } from '../shell/state.ts';
import { useAnswering } from './answering.ts';

/** A chat, and the turn that ended there. */
export interface Stopped {
  chatId: string;
  turnId: string;
}

/** Throws when none of them could, and else says how many could not. Those stay where they are. */
function tellRefused(all: Stopped[], refused: { problem: { code: ProblemError['problem']['code']; message: string; fix: string | null } }[]) {
  if (!refused.length) return;
  const { code, message, fix } = refused[0]!.problem;
  if (refused.length === all.length) throw new ProblemError(code, message, fix);
  showSnack(`${plural(refused.length, 'chat')} could not go on. ${[message, fix].filter(Boolean).join(' ')}`);
}

const goOnLater = async (chats: Stopped[], isOn: boolean) => tellRefused(chats, (await request('goOnLater', { chats, isOn })).refused);

/** The ways on for chats of an agent that is at its limit: wait for its end, or let another one go on now. */
export function WaysOn({ chats, agentId, until }: { chats: Stopped[]; agentId: string; until: number | undefined }) {
  const { give } = useAnswering();
  const agents = useEngine((state) => state.agents);
  const others = useEngine(() => agents.filter(({ id, problem }) => id !== agentId && !problem && limitOf({ agents, chats: engineState().chats.values() }, id, Date.now()) === null).map(({ id }) => id).join(' '));
  const free = agents.filter(({ id }) => others.split(' ').includes(id));
  const isOne = chats.length === 1;
  const first = chats[0]!.chatId;
  const wait = () =>
    give(
      first,
      async () => {
        await goOnLater(chats, true);
        showSnack(`${isOne ? 'It goes' : 'They go'} on ${moment(until!)}`, { name: 'Don’t go on by itself', run: () => void goOnLater(chats, false).catch(() => {}), chatIds: chats.map(({ chatId }) => chatId) });
      },
      'It waits for that time',
    );
  const goOnWith = (agentId: string, name: string) =>
    give(first, async () => tellRefused(chats, (await request('goOnWith', { chats, agentId, modelId: null, effortId: null })).refused), `${name} goes on`);
  const goOn = async () => {
    for (const { chatId } of chats) await request('continueChat', { chatId });
  };
  return (
    <>
      {free.length > 0 && (
        <p className="dim">
          Another agent works on in the same copy. What was said in {isOne ? 'this chat' : 'these chats'} then goes to the makers of {free.length === 1 ? free[0]!.name : 'that agent'} too.
        </p>
      )}
      <div className="row">
        {until === undefined ? (
          <button type="button" className="tonal" onClick={() => void give(first, goOn, 'It goes on')}>
            Continue
          </button>
        ) : (
          <button type="button" className="filled" onClick={() => void wait()}>
            Wait until {moment(until).replace(/^(at|on) /, '')}
          </button>
        )}
        {free.map(({ id, name }) => (
          <button key={id} type="button" className="text" onClick={() => void goOnWith(id, name)}>
            Let {name} do {isOne ? 'this' : 'these'}
          </button>
        ))}
      </div>
    </>
  );
}

/** The user chose how this goes on, and it has not begun. */
export function GoesOn({ chatId, turnId, at }: Stopped & { at: number }) {
  const { give } = useAnswering();
  return (
    <>
      <p className="dim">
        <Icon name="schedule" /> This goes on by itself {moment(at)}, while Puffin is open.
      </p>
      <button type="button" className="tonal" onClick={() => void give(chatId, () => goOnLater([{ chatId, turnId }], false), 'It waits for you')}>
        Don’t go on by itself
      </button>
    </>
  );
}
