import { toProblem, type Agent } from '../../protocol/index.ts';
import { newChatLimit } from '../chat/drafts.ts';
import { LIMITS, money } from '../chat/limit.ts';
import { MODE_ICONS } from '../chat/modes.ts';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { useStore } from '../lib/store.ts';
import { showSnack } from '../shell/state.ts';

/** What new chats start with: the mode, per agent, and a spending limit. */
export function NewChats() {
  const agents = useEngine((state) => state.agents).filter(({ modes }) => modes.length > 0);
  return (
    <>
      <h2>New chats</h2>
      <p className="dim">What new chats start with. You can change it in each chat, also while the agent works.</p>
      <DefaultLimit />
      {agents.length > 0 && <p className="dim">The mode says how much an agent asks.</p>}
      {agents.map((agent) => (
        <DefaultMode key={agent.id} agent={agent} />
      ))}
      {!agents.length && <p>There are no agents with modes.</p>}
    </>
  );
}

function DefaultLimit() {
  const now = useStore(newChatLimit);
  return (
    <section aria-label="Spending limit">
      <h3>Spending limit</h3>
      <p className="dim">At the limit a chat stops and asks. The price is an estimate, also when you pay by subscription.</p>
      <div className="seg" role="group" aria-label="Spending limit for new chats">
        {[null, ...LIMITS].map((limit) => (
          <button key={limit} type="button" aria-pressed={limit === now} onClick={() => newChatLimit.set(limit)}>
            {limit === null ? 'No limit' : money(limit)}
          </button>
        ))}
      </div>
    </section>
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
