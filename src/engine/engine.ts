import type { AgentAdapter } from './agents/agent.ts';
import { Chats } from './chats.ts';
import type { Copies } from './copies.ts';
import { addProject, updateProject } from './projects.ts';
import { forgetAddress, forgetAllowed, openRepository, refreshUntrusted, trustRepository, updateRepository } from './repositories.ts';
import { EngineServer } from './server.ts';
import { Store } from './store.ts';

/** How often it looks again for an agent that has a problem, in milliseconds. */
const AGENT_CHECK = 5000;
/** How often removed chats are looked through, in milliseconds. */
const PURGE_CHECK = 60 * 60 * 1000;
/** How often it looks whether the disk is nearly full, in milliseconds. */
const ROOM_CHECK = 60 * 1000;

export interface EngineOptions {
  /** Holds the database. */
  folder: string;
  socketPath: string;
  /** What a window has to say first. */
  key: string;
  /** Tells engines of different versions apart. */
  build: string;
  agents: AgentAdapter[];
  copies?: Copies | ((store: Store) => Copies);
  /** How long it stays when no window is open and nothing runs, in milliseconds. */
  idleTime?: number;
  /** The database turned out to be damaged. The next engine tells the user. */
  onDamaged?: () => void;
  /** Called once, when it is idle, or when an app of another version waits and no agent is working. */
  onDone: () => void;
}

export async function startEngine({ folder, socketPath, key, build, agents, copies, idleTime = 10_000, onDamaged = () => {}, onDone }: EngineOptions) {
  const store = new Store(folder);
  const chats = new Chats(store, typeof copies === 'function' ? copies(store) : copies);
  await chats.start(agents);

  let isReplaced = false;
  let idleSince = Date.now();
  let agentsCheckedAt = Date.now();
  let purgedAt = Date.now();
  let roomAt = Date.now();
  const server = new EngineServer({
    socketPath,
    key,
    build,
    snapshot: () => ({ ...store.snapshot(), agents: chats.agentList(), lowRoom: chats.lowRoom }),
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
      openRepository: async ({ folder }) => ({ repositoryId: (await openRepository(store, folder)).id }),
      trustRepository: async ({ repositoryId, brings }) => {
        await trustRepository(store, repositoryId, brings);
        return {};
      },
      updateRepository: (params) => {
        updateRepository(store, params);
        return {};
      },
      updateProject: (params) => {
        updateProject(store, params);
        return {};
      },
      startChat: async (params) => ({ chatId: await chats.startChat(params) }),
      updateChat: async (params) => {
        await chats.updateChat(params);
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
        chats.stop(chatId);
        return {};
      },
      listKept: () => chats.listKept(),
      deleteKept: async ({ ids }) => {
        await chats.deleteKept(ids);
        return {};
      },
      forgetAddress: ({ repositoryId, address }) => {
        forgetAddress(store, repositoryId, address);
        return {};
      },
      forgetAllowed: ({ repositoryId, id }) => {
        forgetAllowed(store, repositoryId, id);
        return {};
      },
      answerApproval: ({ allowed, forProject, ...ask }) => {
        chats.answerApproval(ask, allowed, forProject ?? false);
        return {};
      },
      answerRepository: async ({ answer, ...ask }) => {
        await chats.answerRepository(ask, answer);
        return {};
      },
      answerLimit: ({ limit, ...ask }) => {
        chats.answerLimit(ask, limit);
        return {};
      },
      loadDiff: (params) => chats.loadDiff(params),
      loadTaskDiff: (params) => chats.loadTaskDiff(params),
      loadMessages: ({ chatId }, send) => {
        send({ type: 'messages', chatId, messages: store.messages(chatId) });
        return {};
      },
      answerTeam: ({ answer, text, ...ask }) => {
        chats.answerTeam(ask, answer, text);
        return {};
      },
      acceptResult: async (result) => {
        await chats.acceptResult(result);
        return {};
      },
      solveConflict: async (result) => {
        await chats.solveConflict(result);
        return {};
      },
      lookAgain: async (result) => {
        await chats.lookAgain(result);
        return {};
      },
      keepBranches: async ({ chatId }) => ({ kept: await chats.keepBranches(chatId) }),
      throwAwayResult: async (result) => {
        await chats.throwAwayResult(result);
        return {};
      },
      bringBackResult: (result) => chats.bringBackResult(result),
      rewind: async (params) => ({ text: await chats.rewind(params) }),
      undoRewind: ({ chatId }) => chats.undoRewind(chatId),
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
      void chats.purge().then(() => chats.parkOld());
    }
    if (server.hasWindows() && now - roomAt >= ROOM_CHECK) {
      roomAt = now;
      void chats.checkRoom();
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
