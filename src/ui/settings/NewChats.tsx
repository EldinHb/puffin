import { toProblem, type Agent } from '../../protocol/index.ts';
import { MODE_ICONS } from '../chat/modes.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { showSnack } from '../shell/state.ts';

/** The mode that new chats start in, per agent. */
export function NewChats() {
  const agents = useEngine((state) => state.agents).filter(({ modes }) => modes.length > 0);
  return (
    <>
      <h2>New chats</h2>
      <p className="dim">The mode says how much an agent asks. This is the one that new chats start in. You can change it in each chat, also while the agent works.</p>
      {agents.map((agent) => (
        <DefaultMode key={agent.id} agent={agent} />
      ))}
      {!agents.length && <p>There are no agents with modes.</p>}
    </>
  );
}

function DefaultMode({ agent: { id: agentId, name, modes, defaultModeId } }: { agent: Agent }) {
  const choose = async (modeId: string) => {
    try {
      await request('setDefaultMode', { agentId, modeId });
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  return (
    <section aria-label={name}>
      <h3>{name}</h3>
      <div className="options" role="group" aria-label={`Mode for new chats with ${name}`}>
        {modes.map((mode) => (
          <button key={mode.id} type="button" className="option" aria-pressed={mode.id === defaultModeId} onClick={() => void choose(mode.id)}>
            <Icon name={MODE_ICONS[mode.kind]} />
            <span>
              <b>{mode.name}</b>
              <small>{mode.description}</small>
            </span>
            {mode.id === defaultModeId && <Icon name="check" />}
          </button>
        ))}
      </div>
    </section>
  );
}
