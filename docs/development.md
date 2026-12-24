# Development

Needs Node 22.13 or later on macOS. `npm install`, then:

| Command | Does |
| --- | --- |
| `npm run dev` | Starts the app with the fake agent. Changes in `src/ui` show at once |
| `npm run check` | Types and lint |
| `npm test` | Logic, the store, and a real engine behind a real socket |
| `npm run test:app` | Builds, then drives the real app. Windows stay hidden; `page.screenshot()` still works |
| `npm run build` | Builds into `out/` |

## Data and the engine

`PUFFIN_HOME` is the folder for everything a run stores: database, socket, `engine.log`, `engine.pid`, window storage. Setting it also turns the fake agent on. `npm run dev` uses `.puffin-dev`; each app test makes its own folder. Without it, the app uses `~/Library/Application Support/puffin-ide`. Keep the path under about 90 characters, because macOS limits the socket's path. `PUFFIN_HIDDEN=1` keeps windows off the screen.

The engine is a process of its own and **keeps running after the app quits**. Stop it with `kill $(cat .puffin-dev/engine.pid)`; then you may delete `.puffin-dev` to start empty. After a change in `src/engine` or `src/protocol`, restart `npm run dev`: the old engine finishes its turns and a new one takes over.

## Where things live

| Folder | Holds | May import |
| --- | --- | --- |
| `src/protocol` | Records, messages, the window's state, the status function | zod |
| `src/engine` | Store, chats, socket, agents | protocol, Node |
| `src/app` | Electron main, preload, link to the engine | protocol, Node, Electron |
| `src/ui` | The page | protocol, React |

`tests/imports.test.ts` guards the last column. A new folder or package needs a line there. The product name is `PRODUCT` in `src/protocol/product.ts`.

## Using the engine from the UI

`src/ui/client.ts` is all you need. `App.tsx` is a bare example of every part; replace it.

```tsx
const chat = useEngine((state) => state.chats.get(chatId));   // draws again only when this chat changes
await loadChat(chatId);                                       // when a chat is opened
const { chatId } = await request('startChat', { projectId, agentId, modelId, effortId, text });
```

- **State** (`ClientState`): `connection`, `problem`, `projects`, `agents`, and `chats` with their `turns` and `items` in order. What did not change keeps its identity, so `memo` works. A selector must return something from the state or a plain value, never a new object.
- **Before `loadChat`**, a chat has only its last turn and open questions. That is enough for the sidebar. `loaded` tells the difference.
- **Requests** are listed in `src/protocol/messages.ts`. They throw a `ProblemError`; show `problem.message` and `problem.fix`. `toProblem(error)` handles any error. The changes a request makes are in the state before it returns.
- **Status:** `chatStatus(chat)` gives text and icon name for every place that shows one. `needsYou(state)` is the Needs you list. Do not work these out again elsewhere.
- **A new chat** is only a draft in the window until `startChat` sends its first message.
- **A message while the agent works** goes to `chat.waiting`; show it as waiting. `takeBackMessage` returns its text, for the draft. When the agent gets it, it leaves the list and becomes an item. After a stopped or failed turn it stays, and `sendWaiting`, a new message or Continue sends it.
- **Use:** `turn.usage` has tokens and dollars. Dollars are an estimate, or null when no price is known.
- **Removing a chat:** `removeChat` at once, then offer Undo with `restoreChat`. That works for at least a day.
- **No checkpoints:** `project.noCheckpoints` says why, for example because the folder has no git.
- **Streaming:** text grows about 25 times a second. The text being written is the last item of a turn that is `working`.
- **After a turn** that is `stopped` or `failed`, offer Continue (`continueChat`). `turn.problem` says why it failed.
- **Folder dialog:** `window.puffin.chooseFolder()`, then `request('addProject', { folder })`.
- **The connection** restores itself. Requests made without one fail with code `offline`.

## The fake agent

A word in the message chooses what it does:

| Word | Shows |
| --- | --- |
| `approval` | Text, an approval, then a step or a refusal |
| `question` | A question with two options |
| `error` | A failed step, then a failed turn |
| `long` | About eight seconds of Markdown: headings, code, a table, many paragraphs |
| anything else | Text, four steps, an answer and a result with changed files |

It takes a message you send during a turn after its next step. During `long` there are no steps, so the message waits for the end. It has one model with efforts and a price, and one without either. New behaviour goes in `src/engine/agents/fake.ts`.
