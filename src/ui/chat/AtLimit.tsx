import { limitOf, ProblemError, type Agent, type Chat } from '../../protocol/index.ts';
import { engineState, request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { goesOnAt, listed, moment, plural } from '../lib/text.ts';
import { useIsPast } from '../lib/useNow.ts';
import { showSnack } from '../shell/state.ts';
import { useAnswering } from './answering.ts';

/** A chat, and the turn that ended there. */
export interface Stopped {
  chatId: string;
  turnId: string;
}

const MAKERS: Record<string, string> = { claude: 'Anthropic', codex: 'OpenAI', antigravity: 'Google' };
const makerOf = ({ id, name }: Pick<Agent, 'id' | 'name'>) => MAKERS[id] ?? `the maker of ${name}`;

/** Throws when none of them could, and else says how many could not. Those stay where they are. */
function tellRefused(all: Stopped[], refused: { problem: { code: ProblemError['problem']['code']; message: string; fix: string | null } }[]) {
  if (!refused.length) return;
  const { code, message, fix } = refused[0]!.problem;
  if (refused.length === all.length) throw new ProblemError(code, message, fix);
  showSnack(`${plural(refused.length, 'chat')} could not go on. ${[message, fix].filter(Boolean).join(' ')}`);
}

const goOnLater = async (chats: Stopped[], isOn: boolean) => tellRefused(chats, (await request('goOnLater', { chats, isOn })).refused);

/** The ways on for chats of an agent that is at its limit: wait for its end, or let another one go on now. */
export function WaysOn({ chats, agentId, until, canTry = false }: { chats: Stopped[]; agentId: string; until: number | undefined; /** Also before its end, because the user can know better. */ canTry?: boolean }) {
  const { give } = useAnswering();
  const isOver = useIsPast(until);
  const agents = useEngine((state) => state.agents);
  const others = useEngine(() => agents.filter(({ id, problem }) => id !== agentId && !problem && limitOf({ agents, chats: engineState().chats.values() }, id, Date.now()) === null).map(({ id }) => id).join(' '));
  const free = agents.filter(({ id }) => others.split(' ').includes(id));
  const isOne = chats.length === 1;
  const these = isOne ? 'this chat' : 'these chats';
  const first = chats[0]!.chatId;
  const wait = () =>
    give(
      first,
      async () => {
        await goOnLater(chats, true);
        showSnack(goesOnAt(until!, isOne ? 'It goes' : 'They go'), { name: 'Don’t go on by itself', run: () => void goOnLater(chats, false).catch(() => {}), chatIds: chats.map(({ chatId }) => chatId) });
      },
      'It waits for that time',
    );
  const goOnWith = (agentId: string, name: string) =>
    give(first, async () => tellRefused(chats, (await request('goOnWith', { chats, agentId, modelId: null, effortId: null })).refused), `${name} goes on`);
  const goOn = async () => {
    for (const { chatId } of chats) await request('continueChat', { chatId });
  };
  if (isOver) {
    return (
      <>
        {chats.length > 3 && <p className="dim">Three of them go on at a time. The others follow by themselves.</p>}
        <div className="row">
          <button type="button" className="filled" onClick={() => void give(first, () => goOnLater(chats, true), isOne ? 'It goes on' : 'They go on')}>
            Let {isOne ? 'it' : 'them'} go on
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      {free.length > 0 && (
        <p className="dim">
          {free.length === 1
            ? `The conversation and the files of ${these} go to ${makerOf(free[0]!)} then.`
            : `With another agent the conversation and the files of ${these} go to its maker: ${listed(free.map((agent) => `${agent.name} to ${makerOf(agent)}`))}.`}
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
        {canTry && until !== undefined && (
          <button type="button" className="text" onClick={() => void give(first, goOn, 'It goes on')}>
            Try now
          </button>
        )}
      </div>
    </>
  );
}

/** The user chose how this goes on, and it has not begun. */
export function GoesOn({ chatId, goesOn: { turnId, at, with: other } }: { chatId: string; goesOn: NonNullable<Chat['goesOn']> }) {
  const { give } = useAnswering();
  const name = useEngine((state) => state.agents.find(({ id }) => id === other?.agentId)?.name);
  return (
    <>
      <p className="dim">
        <Icon name="schedule" /> {other ? `${name ?? 'Another agent'} goes on with this when it is its turn. An agent works on three of them at a time.` : `This goes on by itself ${moment(at)}, while Puffin is open.`}
      </p>
      <button type="button" className="tonal" onClick={() => void give(chatId, () => goOnLater([{ chatId, turnId }], false), 'It waits for you')}>
        Don’t go on by itself
      </button>
    </>
  );
}
