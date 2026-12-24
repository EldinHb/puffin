# Development

Needs Node 22.13 or later on macOS. `npm install`, then:

| Command | Does |
| --- | --- |
| `npm run dev` | Starts the app with the fake agent. Changes in `src/ui` show at once |
| `npm run check` | Types and lint |
| `npm test` | Logic, the store, and a real engine behind a real socket |
| `npm run test:app` | Builds, then drives the real app. Windows stay hidden; `page.screenshot()` still works |
| `npm run test:real` | The same with the real `claude` and your own sign-in, about 13 tiny turns on Haiku. Start it by hand |
| `npm run build` | Builds into `out/` |

## Data and the engine

`PUFFIN_HOME` is the folder for everything a run stores: database, socket, `engine.log`, `engine.pid`, window storage. Setting it also chooses the fake agent; add `PUFFIN_AGENT=claude` for the real one. `npm run dev` uses `.puffin-dev`; each app test makes its own folder. Without it, the app uses `~/Library/Application Support/puffin-ide`. Keep the path under about 90 characters, because macOS limits the socket's path. `PUFFIN_HIDDEN=1` keeps windows off the screen.

The engine is a process of its own. After the app quits it finishes its turns, and stops by itself ten seconds after nothing runs any more. A turn that waits for your answer keeps it alive. To stop it at once: `kill $(cat .puffin-dev/engine.pid)`. Delete `.puffin-dev` after that to start empty. After a change in `src/engine` or `src/protocol`, restart `npm run dev`: the old engine finishes its turns and a new one takes over.

## Where things live

| Folder | Holds | May import |
| --- | --- | --- |
| `src/protocol` | Records, messages, the window's state, the status function | zod |
| `src/engine` | Store, chats, socket, agents | protocol, Node |
| `src/app` | Electron main, preload, link to the engine | protocol, Node, Electron |
| `src/ui` | The page | protocol, React |

`tests/imports.test.ts` guards the last column. A new folder or package needs a line there. The product name is `PRODUCT` in `src/protocol/product.ts`.

## Using the engine from the UI

`src/ui/client.ts` is all you need.

```tsx
const chat = useEngine((state) => state.chats.get(chatId));   // draws again only when this chat changes
await loadChat(chatId);                                       // when a chat is opened
const { chatId } = await request('startChat', { projectId, agentId, modelId, effortId, text });
```

- **Agents** arrive about a second after the engine starts, so `agents` is empty at first. `agent.problem` says what to do when one cannot be used. A model with efforts and no `defaultEffortId` also has the choice “none”: send `effortId: null`, and the agent uses its own.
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
- **Trust:** while `project.trustedAt` is null nothing runs in the folder, and starting or continuing a chat is refused with `not-trusted`. Ask one question that names what is in `project.brings`, then `request('trustProject', { projectId, brings })` with the same list. `folder-changed` means the list is new: show it and ask again.
- **Answers** name `chatId`, `turnId` and `itemId`, taken from the item.
- **Approvals:** always show all of `detail`. `note` is what the agent says about it; show it as the agent's words. Steps have a `note` too.
- **Checkpoint gaps:** `turn.checkpointGaps` lists what a checkpoint may not hold.
- **The connection** restores itself. Requests made without one fail with code `offline`.

## Claude Code

`src/engine/agents/claude.ts` runs the `claude` you installed, through the Agent SDK. Nothing else imports the SDK, and `overrides` in `package.json` keeps npm from downloading the SDK's own copy of `claude`. Each turn is one process that resumes the session. Tested with Claude Code 2.1.358 and SDK 0.3.358; it needs 2.1.327 or later.

**Sign-in** happens in `claude` itself. Puffin only asks it whether somebody is signed in, and passes the environment of your shell on, as a terminal does. While something is wrong it looks again every five seconds.

**Your Claude settings are used**, as in a terminal: your `CLAUDE.md`, allow rules, hooks, skills, plugins and any sign-in set up there. Leaving them out would limit the ways to sign in and give a different agent than you know. Four things differ:

- The permission mode is always the normal one, also when your settings skip permissions.
- MCP servers are off, including those of plugins and of your account.
- Tools that schedule work, publish, or message other sessions are off. So is background work, because a turn is one process.
- When a project has its own `.claude/settings.json`, Puffin asks once whether to trust it, and again when it changes. `claude` skips that question when a program runs it, and those settings can run commands. Without trust the project's `CLAUDE.md` is not read either. Skills and helper agents in a project's `.claude` folder are not part of that question.

**What always asks**, whatever the allow rules say: commands that push, merge, post or publish (`src/engine/guard.ts`), leaving the sandbox, a new network address, writing outside the project, and writing in `.git`. GitHub tokens and the SSH agent are taken out of the agent's environment.

A push cannot work inside the sandbox. So your yes to a plain `git push` also lets that one command out, and the approval says so. For anything longer, such as `npm test && git push`, the agent has to ask for that separately.

**What still gets through:**

- The guard reads the command, not a script it starts. `./deploy.sh`, `npm run release`, `make publish` or a git hook can push. The sandbox then asks for the network address, but shows only the address, not that it is a push.
- An address you allowed is open to every program for the rest of that turn.
- A command you allow outside the sandbox can do anything you can.
- Reading is hardly limited. By default the sandbox keeps commands away from SSH and Azure credentials, but not from most other files. We did not test whether `gh` and git can still use a sign-in from the keychain.
- Fetching a web page can carry data in its address.
- Hooks in your own settings and plugins run outside the sandbox and are not asked.

It also asks too much at times, for example about a commit message that contains “git push”.

**Checkpoints** are commits under `refs/puffin/checkpoints/`. They hold all files that git does not ignore. `git log --all` shows them and `git push --mirror` would send them. They go when a removed chat is deleted. The result of a turn is what changed between its start and its end, so what you or another chat change in the same folder meanwhile counts too. After a crash there is no result for that turn.

## The window

| Folder in `src/ui` | Holds |
| --- | --- |
| `panes` | `tree.ts` is the layout, as plain functions. `workspace.ts` says what is open. `WorkArea.tsx` draws it |
| `tabs` | The types of tabs. A new type is one entry in `kinds.tsx` |
| `commands` | `commands.ts` is the one list that the palette, pane keys, menus and buttons read |
| `chat`, `settings`, `shell` | What is in a tab, and what is around the panes |
| `theme` | `tokens.ts` lists every token and theme; `colour.ts` makes all colours from one |
| `lib` | Small stores, saved state, focus and motion |

Rules that keep it calm:

- **A tab never moves in the page.** Panes and what is in them are separate elements in one flat layer, and get another place instead. Moving an element would lose its scroll place and start its animations again.
- **Entrances come from `lib/motion.ts`**, once per thing, and never from a CSS animation. Those start again whenever something is shown or moved. `tests/app/still.spec.ts` records all of it.
- **Approvals use no token of the theme** (`styles/approval.css`), and show characters that would be invisible.
- **Agent text** goes through `chat/markdown`. HTML in it stays text and pictures are not loaded. Links open with `window.puffin.openLink`, which only takes web and mail addresses.

`npm run test:app` runs `speed.spec.ts` last and alone, because it measures time.

## The fake agent

A word in the message chooses what it does:

| Word | Shows |
| --- | --- |
| `approval` | Text, an approval, then a step or a refusal. With `long` too: a command that has to be scrolled, with a hidden character |
| `push` | An approval to push, with the address, branch and commits. Nothing is pushed |
| `question` | A question with two options |
| `error` | A failed step, then a failed turn |
| `long` | About eight seconds of Markdown: headings, code, a table, many paragraphs |
| anything else | Text, four steps, an answer and a result with changed files |

It takes a message you send during a turn after its next step. During `long` there are no steps, so the message waits for the end. It has one model with efforts and a price, and one without either. New behaviour goes in `src/engine/agents/fake.ts`.

Two more things to try: a file named `signed-out` in the data folder makes it report that nobody is signed in, until you delete it. When the folder of a project is gone, its turn fails and says so.
