# Architecture and build order

Decided 24 December 2026. "Proven" means a script in `spikes/` showed it. The rest is a choice, or comes from documentation.

## 1. Processes

| Process | Owns |
| --- | --- |
| **Engine**: plain Node, started from the Electron binary, detached | Database, agents, git, terminals, schedules, spending, plugin commands |
| **App**: Electron main | Windows, approval windows, browser views. Passes messages between window and engine |
| **Window**: sandboxed page, React | Drawing, pane layout, drafts |
| **Agents**: `claude`, `codex app-server`, `agy acp` | Their own login and chat memory. Children of the engine |
| **Plugin panel**: sandboxed frame, own process | Nothing. One message port to the window |

Proven: the engine keeps working after the app quits, and its database is intact after a hard kill during writes. It stops itself when no window is open and nothing runs or is scheduled.

**Protocol.** JSON messages over a local socket only this user can open, described once as zod schemas. A connection starts with a secret from the data folder; the first message carries the version. A client gets a snapshot, then numbered changes; after a lost connection it asks for everything since the last number. A remote client can later use the same messages over an encrypted connection with a login, so no message assumes the same computer. When a new app meets an old engine, the old one finishes its turns, then restarts.

## 2. Data

SQLite, from the module built into Node, behind one file so it can be swapped. Tables hold the truth; each write also adds the numbered change that clients follow.

| Record | Main fields |
| --- | --- |
| Project | folder, setup and test commands |
| Chat | project, lead agent, spending limit, worktree |
| Turn | chat, start, end, cost, checkpoint before it |
| Item | turn, kind (text, step, plan, question, approval, limit, result), content, needs user, answer |
| Task | chat, title, role, stage, state, what it waits for |
| Agent run | task or chat, agent, model, effort, session id, state, tokens, cost |
| Message | from, to, task, text, when delivered |
| Checkpoint | chat, git commit, agent session, time |

**One status.** A task has a stage (Plan, Build, Check, Finish) and a state (waiting, working, needs you, stopped, accepted, dropped). One function turns them into the text and icon that chat, board and Needs you all show. Needs you is not stored: it is every open item that needs the user.

**When the engine hangs** the app notices by itself, and the user chooses whether to restart it. A message has a number, so sending it again after a lost connection never does it twice.

**After a crash** runs become "Stopped", open approvals expire, and the chat offers **Continue**, which resumes the agent's own session. Nothing continues by itself, because a half-finished command could run twice.

## 3. Agents

| | Claude Code 2.1.358 | Codex 0.177.4 | Antigravity 1.6.4 |
| --- | --- | --- | --- |
| Driven through | Agent SDK, running the installed `claude` | app-server | ACP |
| Streamed text, tool calls, approval yes and no, stop, Puffin's tools over MCP | Proven | Proven | Proven |
| Resume | Proven after a normal close | Proven after a kill | Proven after a kill |
| Model and effort | Accepted | Accepted | Accepted |
| Message while it works | Proven: it is taken after the next tool call | Proven | Not advertised; waits for the turn to end |
| Rewind the chat | Proven: fork at a message | Proven: fork at a turn | Proven: fork before each turn, keep the copy |
| Use | Tokens, estimated dollars | Tokens, share of quota | Tokens, after each step |

One adapter per agent turns this into the same few events. **Dollars are estimates**, since a subscription is not billed per call. For Codex and Antigravity we multiply tokens by a price list, and show tokens where no price is known. A limit can be passed by about one model call.

These tools change fast; `agy` updated itself during the tests. Each adapter names the versions it was tested with, warns on others, and is tested against a recorded conversation.

## 4. Teams

Agents get a few MCP tools from Puffin. A secret per run tells the engine who is calling and what that role may do.

- **Lead only:** `propose_plan`, `ask_user`, `finish`. A proposal becomes the plan card. No worker starts before the user approves tasks, agents and limit.
- **Everyone:** `send_message`, `update_task`, `ask_lead`. Workers have no tool that reaches the user. Their permission requests do, shown in the lead's chat under the worker's name, because no agent may approve for another.
- **Delivery:** a message is stored, then given to the receiver at its next turn. That works the same for all three vendors. A message to everyone wakes no one.
- **Loops:** one turn at a time per agent, three working agents per chat, 20 messages per task, and at most 4 replies in a row without a task changing. Then the lead must decide. The numbers are first guesses.
- **Spending:** the engine adds up the whole team after each report of use. At the limit all turns stop and one card appears.
- **Review:** a new session, from another vendor when available, that sees the task and the diff but not the builder's reasoning.

## 5. Git

- **Worktrees.** Every chat, and every team member, works in its own worktree outside the project folder. A setup command prepares it; ignored files such as `.env` are copied only if the project lists them. The chat says once that uncommitted work is not included.
- **The engine commits, agents do not.** Codex failed to commit in a linked worktree, and one route for all is simpler.
- **Bringing together.** Finished tasks merge into the chat's branch one at a time. A conflict goes to the agent whose task came second; then the tests run again.
- **Accept** builds the merge without touching any file, then moves main forward. Proven: uncommitted work in other files stays as it was. If the user is editing the same file, git refuses, nothing changes, and the card names the file.
- **Checkpoints** are hidden commits made with a separate index. Proven: they include unstaged and new files, keep what was staged beside it, and leave the user's state alone. They do not hold changes inside submodules, and say so. Rewind first saves the present, then restores the worktree and forks the agent's session. It never touches the user's folder and does not undo an Accept.

## 6. Safety

**Trust comes first.** A folder can bring settings, hooks and filters that run commands. Until the user trusts it, Puffin starts no agent in it, runs only git commands that read git's own settings, and does not read the content of settings files. When the project's Claude settings change later, the same question comes back.

**The sandbox is the boundary.** Commands of an agent always run in it. They write in the project and in the sandbox's temporary folder, cannot see Puffin's data folder, and the user is asked for each network address. That question says that the address could receive a push, a post or files.

**No git call of the engine runs a program that a repository names.** An agent can make a repository inside the project, with settings of its own. So the engine runs git with hooks, the file watcher and every filter but LFS off, reads files through a settings file it wrote itself, and never lets git look inside a nested repository. What it cannot know safely, it reports as not covered.

**The project does not decide where the conversation goes.** Addresses, keys, proxies, certificates, sign-in helpers and variables that load programs count only from the user. From a project's Claude settings only a short list of harmless ones is used; the trust question names the others and says that they are not used.

**Only the engine pushes.** The agent has a tool to ask for it. The engine works out the address, branch, commits and large files (LFS), shows exactly those, checks again right after the yes, and sends that one commit to that one address from an empty repository in which the project's git settings and hooks do not count. Large files are uploaded first, to the same address. Overwriting commits on the remote is a separate question that lists what is lost. A `pre-push` hook does not run, and the question says so. Pull requests and other posts are refused for now.

**Reading commands** is only for early and clear messages: a direct `git push` is refused with a pointer to the tool, what may send something is asked, and so is what destroys work that no checkpoint has. It is not a boundary.

**Few questions, so that they are read.** In a trusted project, and in a turn with a checkpoint, the agent reads, changes files in the project and runs commands without asking. Without a checkpoint every change and command asks.

**Always asks:** a push; a network address that is not allowed yet; writing outside the project, in `.git` or in `.claude` with the agent's edit tools; reading where keys are; changing git's settings, for which the agent has a small tool; destroying what no checkpoint has, such as ignored files, other branches and stashes; working without a checkpoint when git fails. Later also: installing a plugin or widening its permissions, and raising a limit. A network address can be allowed for a project. The engine keeps that, the window shows it, and the user can take it back.

**Skills, commands and helper agents** of the user, a trusted project and enabled plugins are used, as copies without what answers a question or starts a program. Their tool calls are checked like all others.

| | How it is enforced | What is left |
| --- | --- | --- |
| Claude Code | It gets a checked copy of the settings, in which nothing can open the sandbox or answer a question. Leaving the sandbox is off. Our hook runs before every tool. Tested with the real agent and settings that allow everything | An approved address is open to every command and on every port, until the turn ends or for the whole project |
| Codex | Sandbox without network (proven). By its documentation, leaving it needs approval | That approval did not come up in our test |
| Antigravity | Asks before commands; its sandbox blocked the network (proven) | By its documentation, the user's own allow rules skip our question. We show those rules and warn |

**Gaps**
1. An approval shows a command, not what a script inside it does. The sandbox limits that, but not what a script does to ignored files in the project.
2. Reading is hardly limited. Claude Code's sandbox keeps commands from the usual places for keys, but not from other files, and a web page that is read can carry data in its address.
3. Hooks in Claude settings, of the user and of a trusted project, run outside the sandbox and are not asked. Commands cannot change a script in the project that such a hook names, and an edit of it is asked, with the reason. Not covered: what that script itself loads or starts, code behind `npm run` or `make`, the configuration and plugins of a tool that a hook starts (such as ESLint), installed packages, and a script whose place is only known when the hook runs. An agent can change those without a question.
4. Servers on this computer can be reached without a question.
5. An organisation's managed Claude settings are applied by `claude` itself, and Puffin does not check them.
6. MCP servers the user added run outside the sandbox with their own logins and could post something. Puffin starts Claude Code without them; the same for the other two is still to be tested. Turning one on is a choice per project.
7. Nothing is checked in the user's own Terminal pane, and a program that already runs as the user can read Puffin's data folder and its key.
8. Sandboxes on Windows and Linux differ and were not tested.

## 7. Plugins

A folder with `plugin.json`: id, version, API version, permissions, contributions. It can contribute a rail category with its sidebar list, tab type, command, theme, icons, agent, role, skill, team workflow or settings.

| Level | May do | Runs |
| --- | --- | --- |
| Data only | Themes, icons, roles, skills, workflows; values are checked | Nowhere |
| Commands | The commands it lists, in the project | Engine, sandboxed |
| Sandboxed panel | Draw, and use the calls it was granted | Own process, no network |
| Trusted code | Anything the user can; the review says exactly that | Own Node process, never in the window |

**Panel, proven.** A hostile panel tried almost 30 ways out: requests, sockets, WebRTC, forms, files, Node, the host page, another plugin's data. Nothing reached our server or the other data. A policy header alone leaked through WebRTC and navigation, so we also block network and navigation in the window. An endless loop did not slow the window, killing the panel did not close it, and theme colours arrived within 2 ms.

**Built-in categories** use the same manifest, registry and calls, so turning one off leaves no trace. One difference: they draw with our React components inside the window, and outside plugins cannot. Chats and Settings are core.

**Never reachable:** approval windows, Needs you, permission checks, spending, other plugins' data, agent logins. Approval windows are separate native windows with fixed colours, answered over a channel no plugin has.

**Plugin Studio** is a chat whose worktree is the plugin. Preview loads that folder with the permissions it declares. Install copies it to a folder per version, after review. Rollback returns to the earlier version and its data. New permissions always need a new review.

## 8. The window

- **Panes** are a tree of splits. All tab contents sit in one flat layer and are placed over their pane, so moving a tab changes numbers, not its place in the page. A web page that was moved in the document reloaded (proven).
- **Nothing reloads or animates again.** Hidden tabs stay mounted. Sidebar and working area are separate React trees, so choosing a category cannot redraw the work. Code starts an entrance once, for a new item; never CSS animations.
- **Theme tokens** are CSS variables from one typed list, the same for core and panels.
- **Commands** are one list, read by palette, pane keys, menus and buttons.
- **Browser** is a native view driven by the debugger protocol. Proven: the agent used text typed by the user, and pointing gives role, name, selector, style and picture. On our small test page it followed a divider within about 6 ms.
- **Floating over the browser.** Native views cover HTML. When a menu, drag preview, palette or the "What should change?" card opens, we show a still picture and hide the view. The page keeps its state. Whether the swap flickers was **not** seen: the test may not record the screen. Fallback: a second, transparent view for floating parts.

## 9. Code

```
src/protocol    messages, records, status function (imports nothing else)
src/engine      store, chats, teams, git, safety, terminals, agents/{claude,codex,antigravity}
src/app         Electron main, preload, approval windows, browser views
src/ui          shell, panes, components, theme, chat
src/plugin-api  manifest, permissions, panel bridge
src/plugins     files, search, git, board, schedules, browser, terminal
tests
```

One package; a test guards which folder may import which.

| Library | Why |
| --- | --- |
| Electron, React, TypeScript, material-color-utilities | Settled |
| electron-vite; electron-builder | One build setup; packaging |
| zod | Types and checks from one definition |
| Claude Agent SDK, ACP SDK, MCP SDK | Official clients. We leave out the 340 MB `claude` binary in the first |
| CodeMirror 6 with merge | Editor and diff in one |
| xterm.js, node-pty | Terminal |
| react-markdown | Agent text without raw HTML |
| @parcel/watcher | Changed files on all three systems |
| Vitest, Playwright | Logic; the real app |

No library for state, panes, animation or components. Search uses `git grep`.

**Tests.** Git runs against real temporary repositories and compares the user's files before and after. Playwright starts the real app with a scripted fake agent, so approvals, crashes and limits repeat at no cost. A short run with the real agents is started by hand before a release.

**Packaging.** A signed, notarised macOS app. The engine needs Electron's "run as Node" switch, which lets other programs borrow the app's identity. Accepted for now; shipping a separate Node binary removes it.

## 10. Build order

Each milestone is an app the user can use. Protocol changes come first; after that the parallel parts work in different folders.

| | In it | Done when | In parallel | Main risk |
| --- | --- | --- | --- | --- |
| **1. Chat** | Claude Code working in the project folder, with a safety checkpoint before each turn. Approvals, stop, model, effort. Tabs, snapping panes, pane keys, command palette (Command K) for what exists so far. The real design, light and dark | The user works in it for a day. Quit during a turn, reopen, and the answer is there. Tests show panes never remount | Engine and Claude; panes; components and theme; chat view | Panes and motion must feel right from the start |
| **2. Accept** | Worktree per chat, diff, tests, Accept, throw away, rewind, spending limit, Needs you. Codex and Antigravity | With each agent, a small job goes from message to Accept while uncommitted work stays the same byte for byte | Git; each adapter; result card; Needs you | Worktrees in real projects: installs, `.env` |
| **3. Daily tools** | Files and editor, search, terminal, git with push, all through the plugin API; the palette finds them too | Small work needs no other editor. Turned off, each leaves no trace. No push without the window | Each tool; approval window | The API grows to fit our own tools |
| **4. Team** | Plan card, workers, messages, reviewer, board | Two vendors build a real feature and a third session reviews it. A forced loop and a forced overspend both stop | Team logic; plan card and messages; board | Agents spend more on talking than building |
| **5. Browser, schedules** | Shared browser, pointing, browser tools for agents, scheduled tasks | Point at a button, ask, see it change. A missed schedule runs once after sleep | Browser view; its tools; schedules | Flicker when something floats over the page |
| **6. Plugins** | Outside plugins, permission review, panels, themes, Plugin Studio, rollback | The hostile panel is a permanent test. The user makes, installs and rolls back a plugin | Loader; panel host; Studio; review screen | Making the permission choice understandable |

## 11. Where the brief needs adjusting

- **Rewind** covers the chat's worktree, not commands that changed something elsewhere.
- **The spending limit** is an estimate (section 3).
- **"Nothing is posted without a yes"** holds for what goes through Puffin; the gaps in section 6 remain.

## 12. Rejected

- **Reading terminal screens:** breaks with every update; all three agents offer better.
- **ACP for all three:** Claude Code and Codex would need a translator, and we would lose the hook that guards push.
- **Engine inside Electron's main process:** agents die with the app, and a remote client means a rewrite.
- **`<webview>`:** Electron advises against it, and it reloads when moved.
- **Panels as native views:** they would cover menus; a sandboxed frame isolates as well.
- **Outside plugins in the window:** no real boundary; they could imitate an approval.

## 13. Only the user can decide

1. **Sharing Puffin.** Puffin runs the user's own installed, unmodified `claude`, signed in through Anthropic's own flow. Anthropic's [legal page](https://code.claude.com/docs/en/legal-and-compliance) says its rules do not prevent an end user from doing that. The same page forbids products from offering Claude login themselves, handling credentials, or routing requests through a plan on behalf of users, and tells developers who use the Agent SDK to use API keys. It does not name a local app like this one. So Puffin never shows a Claude login, never reads, stores or passes on credentials, and never changes the binary or limits its sign-in choices. If nobody is signed in, it says to run `claude` in a terminal. The user decided the same for every agent: people sign in with their own account through `claude`, `codex` or `agy` itself. Read the page again before publishing Puffin.
2. **An Apple Developer account** is needed to sign the app for other computers, not for the user's own Mac.
