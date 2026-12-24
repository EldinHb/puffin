import type { AgentAdapter } from './agents/agent.ts';
import { Chats } from './chats.ts';
import { addProject, forgetAddress, forgetAllowed, refreshUntrusted, trustProject, updateProject } from './projects.ts';
import { EngineServer } from './server.ts';
import { Store } from './store.ts';

/** How often it looks again for an agent that has a problem, in milliseconds. */
const AGENT_CHECK = 5000;
/** How often removed chats are looked through, in milliseconds. */
const PURGE_CHECK = 60 * 60 * 1000;

export interface EngineOptions {
  /** Holds the database. */
  folder: string;
  socketPath: string;
  /** What a window has to say first. */
  key: string;
  /** Tells engines of different versions apart. */
  build: string;
  agents: AgentAdapter[];
  /** How long it stays when no window is open and nothing runs, in milliseconds. */
  idleTime?: number;
  /** The database turned out to be damaged. The next engine tells the user. */
  onDamaged?: () => void;
  /** Called once, when it is idle, or when an app of another version waits and no agent is working. */
  onDone: () => void;
}

export async function startEngine({ folder, socketPath, key, build, agents, idleTime = 10_000, onDamaged = () => {}, onDone }: EngineOptions) {
  const store = new Store(folder);
  const chats = new Chats(store);
  await chats.start(agents);

  let isReplaced = false;
  let idleSince = Date.now();
  let agentsCheckedAt = Date.now();
  let purgedAt = Date.now();
  const server = new EngineServer({
    socketPath,
    key,
    build,
    snapshot: () => ({ ...store.snapshot(), agents: chats.agentList() }),
    lastSeq: () => store.lastSeq(),
    changesSince: (seq) => store.changesSince(seq),
    onConnected: () => {
      if (Date.now() - agentsCheckedAt < AGENT_CHECK) return;
      agentsCheckedAt = Date.now();
      void chats.findAgents();
    },
    onReplaced: () => (isReplaced = true),
    onDamaged,
    handlers: {
      addProject: async ({ folder }) => ({ projectId: await addProject(store, folder) }),
      trustProject: async ({ projectId, brings }) => {
        await trustProject(store, projectId, brings);
        return {};
      },
      startChat: (params) => ({ chatId: chats.startChat(params) }),
      updateChat: async (params) => {
        await chats.updateChat(params);
        return {};
      },
      updateProject: ({ projectId, sandbox }) => {
        updateProject(store, projectId, { sandbox });
        return {};
      },
      setDefaultMode: ({ agentId, modeId }) => {
        chats.setDefaultMode(agentId, modeId);
        return {};
      },
      loadChat: ({ chatId }, send) => {
        send({ type: 'chat', chatId, turns: store.turns(chatId), items: store.items(chatId) });
        return {};
      },
      sendMessage: (params) => {
        chats.sendMessage(params);
        return {};
      },
      takeBackMessage: ({ chatId, messageId }) => ({ text: chats.takeBackMessage(chatId, messageId) }),
      sendWaiting: ({ chatId }) => {
        chats.sendWaiting(chatId);
        return {};
      },
      removeChat: ({ chatId }) => {
        chats.removeChat(chatId);
        return {};
      },
      restoreChat: ({ chatId }) => {
        chats.restoreChat(chatId);
        return {};
      },
      continueChat: ({ chatId }) => {
        chats.continueChat(chatId);
        return {};
      },
      stopTurn: ({ chatId }) => {
        chats.stopTurn(chatId);
        return {};
      },
      forgetAddress: ({ projectId, address }) => {
        forgetAddress(store, projectId, address);
        return {};
      },
      forgetAllowed: ({ projectId, id }) => {
        forgetAllowed(store, projectId, id);
        return {};
      },
      answerApproval: ({ allowed, forProject, ...ask }) => {
        chats.answerApproval(ask, allowed, forProject ?? false);
        return {};
      },
      answerQuestion: ({ choices, text, ...ask }) => {
        chats.answerQuestion(ask, { choices, text });
        return {};
      },
      answerPlan: ({ modeId, text, ...ask }) => {
        chats.answerPlan(ask, { modeId, text });
        return {};
      },
    },
  });
  store.onChange = (change) => server.broadcast(change);
  await refreshUntrusted(store);
  await server.listen();

  const clock = setInterval(() => {
    const now = Date.now();
    if (server.hasWindows() || !chats.isIdle()) idleSince = now;
    // A turn that waits for the user cannot finish when no window can reach this engine. It is left
    // as it is; the next engine marks it as stopped and the chat offers Continue.
    if (isReplaced ? !chats.isWorking() : now - idleSince >= idleTime) {
      clearInterval(clock);
      onDone();
      return;
    }
    if (now - purgedAt >= PURGE_CHECK) {
      purgedAt = now;
      void chats.purge();
    }
    if (server.hasWindows() && now - agentsCheckedAt >= AGENT_CHECK) {
      agentsCheckedAt = now;
      void chats.findAgents((agent) => agent.problem !== null);
    }
  }, 200);

  return {
    close() {
      clearInterval(clock);
      server.close();
      store.close();
    },
  };
}
