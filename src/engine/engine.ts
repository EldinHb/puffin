import type { AgentAdapter } from './agents/agent.ts';
import { Chats } from './chats.ts';
import { addProject } from './projects.ts';
import { EngineServer } from './server.ts';
import { Store } from './store.ts';

export interface EngineOptions {
  /** Holds the database. */
  folder: string;
  socketPath: string;
  /** Tells engines of different versions apart. */
  build: string;
  agents: AgentAdapter[];
  /** Called once, when an app of another version connected and no agent is working any more. */
  onReplaced: () => void;
}

export async function startEngine({ folder, socketPath, build, agents, onReplaced }: EngineOptions) {
  const store = new Store(folder);
  const chats = new Chats(store);
  await chats.start(agents);

  let replacing: NodeJS.Timeout | undefined;
  const server = new EngineServer({
    socketPath,
    build,
    snapshot: () => ({ ...store.snapshot(), agents: chats.agentList() }),
    lastSeq: () => store.lastSeq(),
    changesSince: (seq) => store.changesSince(seq),
    onReplaced: () => {
      // A turn that waits for the user cannot finish, because no window can reach this engine.
      // It is left as it is; the next engine marks it as stopped and the chat offers Continue.
      replacing ??= setInterval(() => {
        if (chats.isWorking()) return;
        clearInterval(replacing);
        onReplaced();
      }, 200);
    },
    handlers: {
      addProject: ({ folder }) => ({ projectId: addProject(store, folder) }),
      startChat: (params) => ({ chatId: chats.startChat(params) }),
      updateChat: (params) => {
        chats.updateChat(params);
        return {};
      },
      loadChat: ({ chatId }, send) => {
        send({ type: 'chat', chatId, turns: store.turns(chatId), items: store.items(chatId) });
        return {};
      },
      sendMessage: ({ chatId, text }) => {
        chats.sendMessage(chatId, text);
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
      answerApproval: ({ itemId, allowed }) => {
        chats.answerApproval(itemId, allowed);
        return {};
      },
      answerQuestion: ({ itemId, choices, text }) => {
        chats.answerQuestion(itemId, { choices, text });
        return {};
      },
    },
  });
  store.onChange = (change) => server.broadcast(change);
  await server.listen();

  return {
    close() {
      clearInterval(replacing);
      server.close();
      store.close();
    },
  };
}
