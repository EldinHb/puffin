# Plugins from outside and Plugin Studio: the design of milestone 6

Decided. **P6 is built:** the Studio, with its repository, documents, tools, preview and screens. **P5 is built:** tools and words for agents. **P4 is built:** code without a screen, sites, commands, slots. **P3 is built:** the manifest, panels in their box, the port, the rights at each call, the kit, and what happens when it goes wrong. **Before that:** what a theme may say, the checker of a folder, and Ledger as a folder (P1); looking, installing, versions, going back and removing (P2). Both without their screens. **Measured** means tried in hidden Electron 45.8.2 with hostile code of our own. It builds on the plugin API in [tools.md](tools.md).

**In one paragraph.** A plugin is a folder with a `plugin.json`. Small things (themes, commands, settings, badges, words for agents) are data, and Puffin draws them. Larger things are panels, in a process of their own. Its other code runs in a sealed process of the engine. Both can only ask Puffin, and get what you agreed to. In Orca, by its documentation, the workers of a plugin can do anything on the computer. Here no plugin can.

## 1. What can be adjusted

| You want to change | Means | Limits |
| --- | --- | --- |
| Colour, type, shape, spacing, motion, icons, marks of agents | **Theme**: values for the tokens of `tokens.ts` | Checked, see below |
| How one part looks: rail, tab, message, step, reply box, list row, button and so on | **Parts** of a theme: 34 fixed names, each with a short list of looks | Colours only by token. No CSS, no text, nothing that hides, moves or covers |
| Where things are: order of the rail, side of the sidebar, what is hidden, density | **Layout**: a few choices, which you also have in Settings, Appearance, without any plugin. Yours win | Inbox, Chats, Plugins and Settings stay reachable |
| A new place: category, tab, `+` in a pane, page in Settings | Manifest and a **panel** | It has its own box |
| Something small in an existing place: a line at the reply box or on a result, a badge on its own category | **Slots**: data (text, icon, good or bad), drawn by Puffin. A click opens its tab | At most two lines in one place for each plugin, with its name |
| A better look at a block in an answer, such as a diagram | **Block**: a quiet button on code blocks of the kinds that the plugin names. It opens a tab beside the chat with that text | Only the block that you clicked |
| Another start page, board, or files, search or git screen | **Replace**: a panel in its place, chosen by you | One click goes back |
| What you can do: palette, pane keys, menus | **Commands** | Puffin's keys and yours come first |
| What agents know and can do | **Agent tools, skills, prompts, specialists** | Section 4 |
| When you hear of something | **Notifications** | Begin with the plugin's name, at most five an hour |

**What stays Puffin's own:** approvals and trust, Accept with its card and changes, the review before a push or post, the Inbox, spending, modes, the conversation (a plugin can add to it and restyle it, not replace it), the bar with a plugin's name on its tab, and Puffin's words. Whoever can rename “Reject” decides for you, so there are no translations in this round. All of this, and the window with rights, lies in a layer that no theme reaches (`data-own`): it can take the theme's colours, with the contrast kept, and nothing else.

**Two colours make a theme:** one for what is behind everything and one for what can be clicked, for light and for dark. Puffin makes all tones of them, readable and clearly in that colour. Real agents made grey or patchy themes while they had to know how a seed, surfaces and accents depend on each other. Single colours can still be set by hand.

**A theme cannot make Puffin unreadable.** Each value has a type and a range. When text has less contrast than 4.5 to 1 (icons and lines 3 to 1), in light, dark or high contrast, Puffin moves its tone until it fits, and says so. A font file could draw other letters than there are, so approvals, commands and changes in code never use one of a plugin. **This rests on one premise:** a theme has only tokens, and its own fonts are barred on those cards. Whoever allows raw CSS or fonts there has to redo the proof (`tests/app/hostile-look.spec.ts`). **View → Use Puffin's own look** always works, because the menu bar is of the system.

**Not a panel inside an answer.** A panel is a view of the system on top of the window. In a conversation that scrolls it would lag behind, stick out at the edges, and cost 90 MB for each plugin. So a block gets a button.

**Slots belong to code without a screen,** because only that can keep a badge or a line up to date. Puffin draws them itself: a text, an icon, a badge. They go away with the code. Not at each message, nor as a button on a file: that would need much code for little, and a line under every message is noise. Both can be added later without changing what is there.

## 2. How it runs

**A panel** is a view of its own on top of the window, like a page of the browser, with a process per plugin and no origin. A frame in the window was the first plan, but it can take the keyboard at any time. The price: the window puts a picture in its place while a menu floats over it. It has no network, storage, windows, camera or dialogs. It asks through `puffin.call` and `puffin.watch`, and the app says which plugin that is, in which version and in which project it is open. The question cannot. At most 50 questions run at once, and a flood stays in the process of the plugin.

| Measured | |
| --- | --- |
| First panel, next panel | 87 ms, 69 ms |
| Memory | about 90 MB per plugin. Panels of one plugin share a process, two plugins do not |
| Endless loop | The window goes on. The process ends 10 s after its frame is taken away, so Puffin ends it itself |
| **A name lookup got out** (Chromium's own log now shows none from a panel) | `dns-prefetch` can carry data in a name, past all earlier blocks. Letting Chromium look up nothing closes it. Puffin's browser had the same fault: fixed in `aec8ee7` |
| **A panel in a frame can take the focus** | Also with the policy meant against it, and then it could catch what you type. A view cannot: 17 ways to ask for it moved nothing. As a second lock, no key gets into a panel until you click in it or go there with a key, and that ends when you go elsewhere or it leaves the screen. Always tested in `tests/app/panels.spec.ts`, in a hidden window |

**On another device** ([remote.md](remote.md)) a panel is a frame in the page there, with the same rights, limits and `puffin.call`, and only for a plugin that you switched that on for at Plugins (`outside.isDrawnAfar`, off as it begins; an update that wants or says something else turns it off again). The code of the plugin then runs in that browser, which holds it in less firmly than the view on the Mac: WebKit lets WebRTC out, and a frame can take the focus. A plugin that only uses `puffin`, the kit and its own files works there as it is. What differs:

- The page cannot navigate, and one that loads itself again is ended.
- A page cannot have a frame of its own (`iframe`, `object`, `embed`): it is removed.
- `focus()` and `select()` do nothing while the user is outside the panel.
- `draft`, `copy` and `ask` only work while the panel has the focus and right after the user did something in it.
- The panel begins again after the connection was lost, so keep what must stay with the calls for data.

Badges, lines, commands and themes work there for every plugin, without the switch.

**It looks native** through a kit that Puffin serves: the tokens as CSS variables, live, with the fonts and icons, also those of a theme. A page takes it with two lines: `puffin/kit.css` and `puffin/kit.js`. Buttons, fields, tables and headings are ordinary HTML that the kit styles, so there is little to learn. Only what HTML lacks is an element: `<p-row>`, `<p-card>`, `<p-badge>`, `<p-notice>`, `<p-empty>`, `<p-icon>`, `<p-list>`, `<p-tabs>` and `<p-chart>` (bars or one line; with its numbers as a list or table for a screen reader). A plugin is plain JavaScript and CSS, with no build step and no `npm install`. Libraries have to be in its folder.

**Code without a screen** is one module, named in `code`, in a Node process per plugin and project. The API is that of a panel (`puffin.call`, `puffin.watch`), and `puffin.on(name, work)` for what the engine or its own panel asks of it. It runs in every project on the screen when the plugin has slots, and otherwise when it is asked something. After five quiet minutes it stops. Only on macOS. Two locks, each enough by itself for what matters:

- **The sandbox of macOS:** no file of the user, also not whether one exists, network, name lookup, other program or signal, and no list of programs or network cards. A test runs the same attacks without it, and then all of them work. Node's own permission mode lies inside it.
- **A script of Puffin before the plugin starts** gives it its files from memory, so it does not even know its folder, and 15 modules of Node that reach nothing (`src/engine/plugin-inside.ts`). A program can ask the system for your login name, home folder and the name of your computer, and no sandbox stops that. So this script takes those ways away. **Weaker than the sandbox:** it is JavaScript against JavaScript. If someone gets past it, those names are what they get, and they could only go to a site that you agreed to.
- **It never outlives the engine.** An engine that quits ends it first. When the engine crashes, a second thread in the process of the plugin sees within a second that its parent is gone and ends the process, also when the plugin is in an endless loop.

What it says to the engine are lines of text, at most 200 a second and 2.5 MB each. More waits in its own process.

**When it goes wrong**

| | What happens |
| --- | --- |
| A panel does not answer for 5 s, or crashes | It is ended, also when it is in view, and its box says so, with Reload and Turn off. Only Puffin counts the time, so a panel cannot begin it anew |
| Too much | Panel: 500 MB. Code: 128 MB for its values and 350 MB in all, 30 s for a call (not counting what Puffin itself does for it), one minute of a full processor. It is ended, and you hear why |
| Three times in ten minutes | Turned off, with the reason at Plugins. The engine counts (`pluginFailed`), and the user or another version starts anew |
| Puffin's window crashes twice at the start | It opens without outside plugins and says so. Holding Shift does the same. A start is the first 15 s, and is also counted when the whole app went down (`src/app/starts.ts`). The app then says of each such plugin that it is off, so the window cannot use one by accident |

## 3. Rights

Asked in the fixed window of the prototype, answered over a channel that no plugin has. It fits on one screen for an ordinary plugin, with the dangerous sentence first; texts for agents are in a fold that you have to open before you can agree. Rights are **as narrow as the plugin can say**, and hold for the project in which you use it, not for all.

| Right | In plain words | Note |
| --- | --- | --- |
| `files:read`, with paths | Read dist/stats.json in the project you open it in | Files with keys, such as `.env`, only when named exactly |
| `files:write`, with paths | Change files in docs/ | Never in `.git` or places that start something (`sensitive.ts`). What is replaced stays 14 days |
| `git:read`, `git:write`, `github:read` | See commits and changes; choose what goes in a commit; read issues and pull requests, also private ones | No commit, push or post |
| `chats:status`, `chats:read` | See which chats are at work; read what is said in them | Two rights, because the second shows a lot |
| `chats:draft` | Put text in your reply box | You send it |
| `network`, with hosts | Talk to api.example.com | Exact names, no `*`. The engine asks, over HTTPS and without your sign-ins. The address that it really connects to is never a private one. A redirect is checked again and never goes to another host. Of its own headers only harmless ones go along, so no `Authorization` or `Cookie`. A key that you gave for it is added by Puffin (section 12). 20 s and 5 MB at most. It does not go through the proxy of a company |
| `commands`, exactly | Run `npm run size` | In a chat's copy while its agent rests, in the strict sandbox for work alone: it sees only the copy and programs, and no network. 10 minutes, one at a time. What it changed comes on the open card, and a step names the plugin, the command and, when there are more, the repository. When nobody knows what it changed, that counts as changed. Without an open card the chat says that the next result has it |
| `agents:tools`, `agents:words` | Give agents tools; give agents instructions | Section 4 |
| `agents:ask` | Ask your agent something from its panel. That uses your subscription, and the text goes to the maker of that agent. The agent knows the email address that you signed in with, and Puffin can only filter it out of the answer | Only text goes, and only text comes back. You are asked each time, until you turn that off. Section 14 |
| `notify` | Send you notifications | |

- **Together they can be more.** Reading files or chats with a host is a consent of its own, marked: “Can send files of your project to api.example.com”. With `agents:ask` the maker of your agent is such a place too.
- **Checked in the engine at every call,** by the `permission` in the contract. `null` stays never. **What is open is one list** (`src/engine/plugin-gate.ts`): a call that is not in it is refused, also when its contract names a right, and a test fails until somebody decided. The list says which paths a call reads, changes or lists; those are checked as asked and at the end of all links, and again with every value that is sent. Answers lose the names that were not agreed to. A link to GitHub is refused, only a number of the project's own repository counts.
- **What Puffin itself offers** is in `src/plugin-api/core.ts`: where the panel is open, what the plugin keeps (5 MB), its project's chats, their texts without what looks like a key, a draft, a question to an agent, a notification, a site, a command, its slots. A draft, copying and asking an agent only count for a panel while the user is in it, and slots only for code.
- **Never, and so without a name:** sign-ins, seeing a key, approving, accepting, sending a message in a chat, committing, pushing, posting, the terminal, the pages of the browser, modes, setting a limit for spending, whether you are asked before it asks an agent, other plugins and their data. A question to an agent (section 14) is no message in a chat: that agent has no tools and knows nothing of your chats. It does use your subscription.
- **The clipboard.** A page can write there after any click, and could swap a command that you copied. A panel cannot: Puffin's own script in it, in every frame, stops each such try before the page hears of it (`src/app/panels/preload.ts`). What you copy with Command C or the menu, the app takes from the panel and writes itself. A plugin has the call `copy` of Puffin, up to 5 s after you clicked or typed in its panel, and Puffin says “Copied by <plugin>”.
- **What is left:** in its own box a panel can draw anything, also something that looks like an approval. The bar above it is Puffin's and names the plugin, no real approval is ever in a plugin's tab, and Puffin never asks for a password. A plugin can also misuse a right that it has.

## 4. Agents

- **A tool** is called `plugin_<id>_<name>`, with `_` for each `-` of the id. Codex would show it that way to its model, and so instructions can name a tool for all three agents. Its code has the rights of the plugin, not those of the agent. Its answer reaches the agent as words of others. It gets `{ input, chatId, places }`; the places are the files that this agent works on. It cannot run a command in the chat of the agent that calls it, because that agent is at work there and can do it itself.
- **Its description and all skills, prompts and specialists are instructions,** so they cannot be marked that way. You read them in full before you agree, and an update that changes one asks again. At most 60,000 characters of a plugin.
- **A skill** is an .md file with a line that says when to read it. Agents see only that line, in one tool `plugin_skill`, and read the rest when they need it. So it works the same with all three. **A prompt** stands beside your own. You see its text before you send it.
- **A specialist** is an .md file (4,000 characters) with a name, a line that says what it is good at, and “strong” or “everyday”. The agent of a chat can ask it to look at its work (`docs/teams.md`). It only reads, names no agent, and gets no tool, file or site of the plugin. Each is off until you turned it on in Specialists, with all its words before you, and off again when an update changes them. To let one change files, copy it: then it is yours. Needs 1.3 of the interface.
- **No kind of its own for workflows.** A workflow for a team is a skill, such as “before a release, propose a team with a tester”. The agent then proposes that team, and you say yes or no as always. A kind of its own would need much code for the same.
- **Modes.** A tool says whether it only reads; Puffin holds it to that: such a tool runs in a second, sealed process of the plugin that can read what you agreed to, and cannot change, send, run, keep or show anything. In one process it could remember what it got and send it a minute later. Rights count at each call, whatever the words of a plugin say. Each call is a step in the chat, with the plugin's name.

| | Only reads | Changes, runs, or has network |
| --- | --- | --- |
| Plan | Free | Refused |
| Ask | Free | Asks each time. After a no, not again in that turn |
| Accept edits | Free | Asks once per chat. Each time when an account of the plugin can change something (section 13) |
| Auto | Free | Puffin asks nothing. The agent's own check judges the call |
| Auto with Puffin's safeguards | Free | As Accept edits. Free when you turned off the safeguard about tools |
| Full access | Free | Free |
| A scheduled run | As its mode | As its mode; a question waits for you |
| A worker, a lead until its team is done, a watch | None at first | None at first |

This is looked at in each call: a lead whose team begins during its turn is refused from then on, with a sentence. When the team is stopped, the sentence names the way out: Continue, or accept or throw away its result. Unlike these tools, the browser stays with the lead.

- **Puffin without added plugins** (after two crashes, or with Shift) counts in the engine too: `leaveOutPlugins`. No agent gets anything of them until Puffin is opened as usual.
- **Words of a plugin never widen a mode**, and none can choose a mode.

### You decide for each tool

On the page of the plugin each tool has one of these choices. It holds in every chat and every scheduled run, for all plugins.

| Choice | Only reads | All others | In Plan |
| --- | --- | --- | --- |
| As the chat's mode says (at first) | As in the table above | As in the table above, with section 13 for accounts and keys | As above |
| Ask every time | Asks | Asks, **also in Full access** | Only what only reads, and that asks |
| Ask once per chat | Asks once | Asks once, in every mode | Only what only reads, and that asks once |
| Don't ask | Free | Free, also in Ask and in a scheduled run | Only what only reads |
| Off | Agents do not see it | Agents do not see it | Agents do not see it |

- **From the question itself:** the card of such a tool has, beside Yes and No, a menu with "Don't ask again for this tool". That is a yes and this choice in one. The page of the plugin shows it, and turns it back.
- **Only you set it,** there or on that card. No plugin, panel, tool, agent or file in a repository can set it, read it or suggest one. `plugin.json` has no field for it, and the checker refuses one. The name of the tool on the card comes from what you agreed to, and not from the call.
- **"Don't ask" for a tool that can send or change something** has one line with it, on the page and in the menu: "Agents can then send as you without asking, also when something that they read tells them to". There is no second question.
- **It counts at each call.** A change holds at once, also in a turn that goes on. With "Ask every time" an earlier yes for the chat does not count any more. After a no it does not ask again in that turn, as always.
- **An update puts "Don't ask" and "Ask once per chat" back** to the first choice when it changes the words, the input, `onlyReads` or `fetches` of the tool, or the rights, hosts, accounts, keys or scopes of the plugin. An earlier yes for a chat goes too. The window for the update says for which tools. "Ask every time" and "Off" stay. Going back to another version counts as an update.
- **It belongs to the plugin and where it came from.** Removing the plugin for good deletes it, and another plugin with the same id does not get it. A removed plugin that comes back with Undo has it again.
- **What stays:** a worker, a lead until its team is done and a watch get no tools of plugins. The code of a plugin sends nothing outside an allowed call or a click. Each call is a step in the chat, and one that sent something is in the record of what was done.
- **What this does not see:** an update that only changes the code of a plugin, within the same rights and words. "Don't ask" stays then, and the window for the update names the tools that have it.

## 5. Install, update, go back

1. **Look.** From a folder, or a git address after your click (HTTPS or SSH). Puffin fetches one commit, and nothing of it runs. Its git is protected as for a push (`push.ts`): only HTTPS and SSH, no `insteadOf`, no `ext::`, no name or password in the address. For a private repository git's or `gh`'s own helper signs in, and Puffin never reads that. At most 20 MB and 2,000 files, no links or submodules. The checker (section 6) reads it.
2. **Agree.** Your yes counts for exactly that content, by its hash.
3. **Copy** to `plugins/<id>/<hash>` in Puffin's data folder. At each start the hash is checked again; what was changed there does not load.

- **Update:** only when you press “Look for updates”. Same rights and words: one click. Any new tool, call, host, path, command, right or word: the window again, with what is new marked. Until your yes the old version goes on. When the files of the version in use are damaged, the same button puts them back. When the place now holds a plugin with another id, Puffin says that it is another plugin and not an update, and yours stays.
- **Go back:** the last three versions stay, each with a copy of the plugin's own data from when it was replaced, which comes back too.
- **Turn off** leaves no trace, and Puffin's own screens come back. **Remove** can be undone, and its data goes after 14 days.
- **Whose is it?** An id belongs to the address it came from. The same id from elsewhere is refused, and so are ids and names of Puffin or of what is built in, also with lookalike letters.

## 6. Plugin Studio

**A chat about a plugin**, with any of the three agents. Puffin makes a small repository for it from a template that works, and the agent gets a copy as in every chat, with the changes, rewind and Accept that you know. **Accept installs:** the button is “Review and install”, and the window with rights always comes when there is something new to agree to.

- **Live preview** beside the chat. A saved change loads unseen and takes the place when it is ready, with what the panel kept. If it fails, the last good one stays with the error.
- **It runs before you agreed to anything**, so it gets only made-up data, from an `example.json` that the agent writes. Until then the rights that it asks give it nothing, and `studio_try` reaches no real site. A right that `plugin.json` does not name is refused here too, so what is missing shows up early. **There is no “Use my project”:** “Review and install” takes what is in the copy of the chat, also before Accept, with the same window and one click back. So the preview never has anything real, and no agent sees real data through it.
- **The agent knows the API and does not guess.** It gets `studio_docs` (made from the same definitions that check the calls), `studio_check` (manifest, rights too few or too many, contrast, imports), and `studio_try` (look, click, type and errors in the preview, and a picture of the panel in light and dark, side by side). The checker runs after every turn too. Install stays closed until it passes.
- **What is in the plugin:** the files in the copy of the chat, without what git ignores, what came along from your folder and what the setup made. So `node_modules` can be there while you work. When the plugin names something that is left out, the preview, `studio_check` and the window with rights say so. They also say when a file of the plugin is as the setup left it, because Accept leaves that out.
- **Without a name for git** its repository gets “Puffin” as the author, only there, so that Accept works for who never used git. Once you have a name in git, that one counts. Your own git settings never change.
- **Only an agent that has the tools hears of them:** a worker of a team is told to ask its lead.
- **Its code runs in the preview too,** in the same sandbox and with made-up answers. `studio_try` runs a tool or command of it. That takes the place of test files of the plugin's own, which would have needed a second way to run code.
- **A theme by talking:** the preview shows real pieces of Puffin. “Try it on the whole window” goes back by itself after a minute, or when the preview closes. To keep it, install it.
- **Change an existing plugin:** one you made goes on in its chat. One from an address becomes your own, with a new id, and gets no more updates from there. Built-in ones cannot be changed, but a panel can take their place.

## 7. The promise of the API

- `"api": 1`, and `"needs": "1.4"` for what came later. Within 1, things are only added. What must go keeps working for a year, and the checker says so before.
- All public shapes are written to one file in the repository, `tests/plugin-api.json`. `tests/plugin-api.test.ts` fails when something in it disappears or changes, and when something new does not raise the version.
- **Built-in plugins use the same manifest, contract, rights and slots.** Ledger becomes an ordinary theme folder. **Exceptions:** they draw with React in the window, because the editor and terminal have to be fast; their own `null` calls; most of `Host` (moving the user's files, pushing, working alone, starting chats); the tools `browser_*`; and the items for GitHub in the Inbox; and `waits`, with which their half in the engine says what waits outside a chat.

## 8. Contract, tables, window

- **Manifest** (`src/protocol/plugins.ts`), all optional and with defaults, so the built-in ones stay valid. Names lead to tabs of the same plugin, and the checker says so when one is not there:
  - `categories` and `tabs` have a `panel`, an .html file in the folder. `commands` have `opens`, a tab.
  - `replaces`: a `screen` (start, board, files, search or git) and the `panel` in its place.
  - `blocks`: `kinds` of code blocks, and the tab that `opens` with the text.
  - `settings`: fields that Puffin draws and keeps (switch, text, number, choice). The plugin follows the topic `settings`, and cannot write them.
  - `theme` with its parts, and `layout`: the order of the rail, what is hidden, the side of the sidebar, density. Both count when the user chooses the look of this plugin in Appearance, and what they set there themselves comes first.
  - `keys`: section 12.
  - `code`: a .js file. `slots`: a badge on a category, or a line at the reply box or on a result, with the tab that it `opens`. A command with `runs` is done by the code.
  - `agent`: `tools` (name, title, description, `onlyReads`, `input`), `skills` (an .md file and when to read it), `prompts` and `specialists`. `needs` is there. `permissions` also takes a right with its paths, hosts or commands.
- **Requests:** `lookAtPlugin` (folder or address, gives a proposal with its hash), `installPlugin` (that hash, and what was agreed), `usePluginVersion`, `removePlugin` with undo, `lookForUpdates`, `startStudio`, `showPlugins` (the projects on the screen), `runPluginCommand`, `leaveOutPlugins`, and for section 14 `setPluginAsksFirst`, `answerPluginAsk`, `stopPluginAsk` and `panelClosed`. `callPlugin` and `watchPlugin` get `from`, which the window fills in by the port, and `panelId` when a panel asks. `Plugin` also tells origin, versions, rights and what is wrong.
- **Tables:** `plugin_version` (id, hash, origin, commit, manifest, rights agreed, when) and `plugin_data` (version, copy of its data). Which version is in use, and a plugin's own data, stay where they are. `chat.studio` holds the id.
- **From the window:** the panel host with name bar and focus guard; the list and page of Plugins; the window with rights; slots, parts and layout; the preview; Appearance from data. **From the app:** the address `puffin-panel:`, the blocks on network and lookups, and ending a process. The fake engine plays all of it.

## 9. Tests without a real model

- **Hostile plugins, always run:** a panel (all ways of the earlier test, lookups, focus, floods of messages, a fake approval), code (all ways of section 2), a manifest (lookalike names, `../`, links, huge or deep JSON), a theme (invisible text, `url()`, hiding an approval), a tool whose answer gives orders, an update that quietly wants more, a repository with hooks and filters. Each also runs **without** the protection, to show that the attack works.
- **Real pieces:** git from local bare repositories, a server of our own, crashes at each step of install and going back.
- **Studio** with the scripted agents: ask, preview, broken version, repair, install, change, go back. About 12 real turns at the end.

## 10. Build order

| | Part | Beside it | Security review |
| --- | --- | --- | --- |
| **P1** | Manifest, checker, themes, parts; Ledger as a folder | Window: Appearance from data | Parts and themes, with P3 |
| **P2** | Look, install, versions, going back, removing | Window: Plugins, rights | **Yes** |
| **P3** | Panels, port, kit, rights at each call, limits | Window: panel host, slots, layout, replacing | **Yes, before P5** |
| **P4** | Code without a screen, network, commands | Window: badges, lines, commands, notifications | **Yes** |
| **P5** | Tools and words for agents | Window: steps with a name | **Yes** |
| **P6** | Studio: repository, preview, docs, tools | Window: preview, try on | The preview and “Use my project” |

P1 and P2 can start together, and so can P4 and the window's half of P3. After P3 themes and panels from a folder are of use. **Hardest:** a rights window that people read (short, with the dangerous sentence first), parts that stay stable while our screens change, and words for agents, which are only as safe as your reading of them.

**Not in this round:** a store, translations, other agents as plugins (each needs a guard of its own, as with the three we have).

## 11. Decisions of the feature owner

All as recommended below, in *italics*. For 3: neither at first. For 5: without keys at first. When a kind turns out to need much code for little, such as blocks or workflows, that is said before it is built.

1. **Drop “trusted code”** (a plugin that may do anything, in `architecture.md`)? *Yes.* One careless yes would undo all the rest.
2. **Free CSS, or parts with a fixed list?** *Parts.* Free CSS can hide or fake an approval.
3. **May a plugin replace the conversation or the list of chats?** *Not the conversation; the list of chats neither at first,* because the way to every chat is there. Slots, parts and layout do work in both.
4. **Plugin code in the engine, sealed?** *Yes.* Without it there are no tools for agents and nothing works with the window closed.
5. **Network for plugins in this round?** *Yes, by host.* But without keys, so only for what is public. Keys that Puffin adds itself, unseen by the plugin, came after that: section 12.
6. **Other agents as plugins,** which the brief names: *later,* with the reason above. Or in this round?
7. **Looking for updates only on a click?** *Yes.* It costs that people run old versions longer.
8. **Font files in a theme?** *Yes,* but never in approvals, commands and changes.
9. **Real turns:** 12 at the end of P6, on the cheapest models. *Yes, and I ask again then.*

## 12. Keys for services

A plugin names the keys of services in `keys` of `plugin.json` (API 1.1). You type one once on the page of the plugin, and Puffin adds it to requests to that one site. Without it, what needs no key still works.

`{ "id": "weather", "host": "api.example.com", "header": "Authorization", "prefix": "Bearer " }`, or `"query": "appid"` in the place of `header`. The host has to be in the right `network` too. The plugin then asks `fetch` with `{ key: 'weather', url: '/v1/forecast' }`: it names the key, and Puffin fills in `https`, the site and the key. Sending something with a key needs, for every plugin and whatever version it names, a click of yours, or a tool or command that you allowed (section 13, "Sending needs you").

**Where it is.** Encrypted in `plugin-keys.json` in Puffin's data folder, with a key that only Puffin's app can get from the Keychain (`safeStorage`). The app opens it when it connects, and the engine has it in memory. So the engine works on with the window closed, and nothing touches the Keychain while you have no such key. **Measured** in Electron 45.8.2:

| | |
| --- | --- |
| The engine has no `safeStorage` | It is plain Node. The app starts every engine, so the app can always open them |
| An entry made with `security`, or another program of macOS | **Every program gets it, without a question.** So not that |
| `safeStorage` | Another program is refused, or macOS asks you. Opening takes 15 ms |

**What a key is bound to:** the plugin's id, where it came from, the site, and how it goes along. That is encrypted together with it.

| Attack | What stops it |
| --- | --- |
| The plugin asks for the key | No call gives one, also not to the window. That hears whether there is one, since when, when it was used, and whether the service took it |
| It sends the key elsewhere | Together with a key the plugin gives only what comes after the site. Puffin adds it after all checks of section 3, when scheme, host and port of this very request fit, also after a redirect. One to another site is never followed. Each request has a connection of its own |
| The service says it back, in the text, a header or an address | Taken out before the plugin gets it: as it is, in capitals or not, in percent form, as a number or `\u` of JSON or HTML, in hex, and in base64 at each of the three places where it can begin |
| It guesses the key by what is taken out | Only a whole key is taken out. Taking out parts would tell a plugin whether a part is right, and then it finds the rest letter by letter. A key has 8 characters at least |
| It puts its own header or field of that name | The header is refused, and the field makes way for that of Puffin. It can never set `Host` |
| An update wants another host or another way | The window with rights comes, and the old key is deleted. Also when you go back to another version |
| Another plugin with the same id | An id belongs to its address (section 5), and the key to both |
| A program swaps the files, so that the key goes to another plugin or site | What was encrypted says what it is for, and that has to fit |
| The plugin is removed | Its key is deleted at once, also when the plugin can still come back |
| It is in a log, an error, a backup or an export | Puffin's log has no messages, and errors only the name of the site. The database and what is saved of a damaged one never have it. Time Machine copies the encrypted file, and the Keychain with it is locked with your password |
| Someone looks into the engine | Node opens its debugger for every program that sends one signal, or with `NODE_OPTIONS=--inspect` around Puffin, and `NODE_DEBUG` writes headers in the log. All are shut, in the app too. The engine never gets those two settings, and passes them on to your terminal, agents, set-up and tests (`src/system/node-settings.ts`) |
| The author asks for the key in a panel, a setting or the chat | The checker warns about such a setting. Agents are told never to ask for one. The only field for a key is Puffin's own, on the page of the plugin |

**What is left**

- **A key can do there what the service lets it do,** also change and send things, after something that you did. The window with rights says so. Choose one that can do little.
- **The site gets it.** Whoever has that site has the key. That is why its name stands beside the field.
- **A service can change it beyond recognition** before it says it back, or show a part of it. Puffin does not know that form.
- **A query field** can end up in the logs of the service. The checker and the window with rights say so.
- **What macOS really stops.** Puffin has no signature of a known maker yet, so the Keychain knows it by the exact bytes of its Electron. Another program is refused or macOS asks you. But a program that runs under your name can start that same Electron with a script of its own, or read the memory of the engine, and macOS does not stop that. Only a signed app with a hardened runtime will. After an update of Electron, macOS can ask you once whether Puffin may still open it.
- **In a preview of the Studio** no key goes anywhere, because it reaches no real site.

## 13. Accounts that you sign in to

The security reviewer agreed with this design on 27 December 2026, with conditions that are in here. A plugin names in `accounts` of `plugin.json` (API 1.2) where you can sign in, and what it may do there. You sign in in your own browser. Puffin keeps the tokens, renews them and adds them to requests. The promise is that of section 12: the plugin, its panels, the agents and the window never see one.

This is OAuth 2 for an app without a secret: an authorization code with PKCE (S256). Client secrets and device codes are not in it.

```json
"accounts": [{
  "id": "teams",
  "name": "Microsoft Teams",
  "authorize": "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize",
  "token": "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token",
  "fill": [{ "id": "tenant", "name": "Tenant", "hint": "The ID or domain of your organisation" }],
  "scopes": ["offline_access", "https://graph.microsoft.com/Chat.Read"],
  "hosts": ["graph.microsoft.com"]
}]
```

- **`client`** is the client ID. Without it the user fills it in on the page of the plugin, as in this example. It is no secret.
- **`fill`** has the other parts that are the user's own, three at most. Each stands in `authorize` and `token` as `{its id}`, and only as a whole part of the path.
- **`parameters`** adds fixed fields to `authorize`, such as `"access_type": "offline"` for Google. Never one that Puffin fills in itself or that changes how the answer comes: `response_type`, `response_mode`, `client_id`, `client_secret`, `redirect_uri`, `scope`, `state`, `nonce`, `code`, `code_challenge`, `code_challenge_method`, `code_verifier`, `grant_type` and `refresh_token`, also in capitals or in percent form. None of these can be the id of a `fill` either, or stand in the query of `authorize` or `token`. The checker refuses it, and Puffin looks again when it makes the request.
- **`hosts`** are the exact sites that get the token, five at most, each also in the right `network`. The sign-in sites do not have to be there, because the plugin itself never goes there.
- **`loopback`** is `localhost`, or `127.0.0.1` for a site that wants that.

The plugin asks `fetch` with `{ account: 'teams', url: 'https://graph.microsoft.com/v1.0/me/chats' }`. A request names a key or an account, not both.

### Signing in

1. You click **Sign in** on the page of the plugin. A plugin or an agent cannot do that: there is no call for it. One sign-in at a time, in all of Puffin.
2. The engine makes the `state` and the PKCE verifier, 32 random bytes each, and a `nonce` when the plugin asks for `openid`. They stay in its memory.
3. The app listens on a free port, for this one sign-in, and opens your default browser. The app does that and not the engine, because it is always on the same computer as the browser, also when the engine runs in WSL.
4. The browser comes back with a code. The app gives the engine what came. The engine checks it and gets the tokens for it.
5. The port closes after the right answer, after Cancel, when Puffin's window closes, or after 10 minutes.

**The address to come back to** is `http://localhost/<sign-in site>`, such as `http://localhost/login.microsoftonline.com`, with the port of that moment. When the token comes from another site than the sign-in, that one is a second part of the path. The reason is in the table, under mixed-up sites.

**One exception: plain `http://localhost`,** for somebody who cannot change the app registration. The page offers "My app only has http://localhost" only when all of this is true:

- `authorize` and `token` are both on `login.microsoftonline.com`;
- the plugin does not name a client ID, and the user typed it.

It is off until the user chooses it. **For many this is the ordinary case and not a rare one:** the app belongs to their organisation, and they only have its ID. So the page asks it openly, before the first sign-in and beside the address: "Which address does your app have?", with `http://localhost/login.microsoftonline.com` (recommended) and `http://localhost`. Puffin then sends `http://localhost:<port>`, with nothing after the port. An update that ends one of the two ends the choice too, and deletes the tokens. All other sites always keep the path, so an answer of Microsoft on the plain address never fits a sign-in that began at another site.

### What you register at Microsoft

The page of the plugin says exactly this, with the address to copy:

> In the Microsoft Entra admin center, open your app registration, then **Authentication**. Add the platform **Mobile and desktop applications** with this address: `http://localhost/login.microsoftonline.com`. No secret is needed.

The address has a button to copy it. Under it stands: "Does Microsoft say **AADSTS50011**? Then this address is not in your app registration, or not exactly so. Add it, or ask who looks after the app. If it only has `http://localhost`, choose that." The last words are a button: it chooses the plain address, ends the sign-in that waits and begins a new one. Microsoft shows that error on a page of its own and the browser does not come back, so the page of the plugin says this too while it waits.

For another sign-in site it says: register this address for a desktop app, without a secret.

What Microsoft's documentation says, read on 27 December 2026:

| Question | Answer | Where |
| --- | --- | --- |
| Is the port free? | For `localhost` yes: it is ignored. **For `127.0.0.1` the page does not say so**, and says that the port counts in all other cases. So `localhost` | [Redirect URIs](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url) |
| `localhost` or `127.0.0.1`? | It recommends `127.0.0.1`, because of firewalls and renamed networks. But the portal refuses that one with `http`, and then you have to edit the manifest | The same |
| IPv6, `[::1]`? | Not supported as an address to register | The same |
| Does the path count? | Yes, also capitals. `http://localhost/MyWebApp` does not fit `http://localhost/MyNativeApp` | The same |
| Which address for a system browser? | "Use the exact value `http://localhost`", without a path. **This is not the same as ours** | [Desktop app](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration) |
| Is "Allow public client flows" needed? | It is listed for device codes, passwords and Windows sign-in, and not for this. No page says outright that it can stay off | [Client applications](https://learn.microsoft.com/en-us/entra/identity-platform/msal-client-applications) |
| What can the tenant be? | `common`, `organizations`, `consumers`, an ID or a domain | [Protocols](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols) |
| Is there a token to renew with? | Only with the scope `offline_access`. It is good for 90 days for most people. The old one is not withdrawn when a new one comes | [Refresh tokens](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens) |

**Not proven until the user signs in for real:** that Entra takes a path together with a free port. The first page says so, and the other one tells everybody to register without a path. If it does not work, the exception above is the way in at Microsoft.

**What Puffin sends to Microsoft,** in exactly this form. According to the feature owner, who read its code, another app of the user signs in this way with the same kind of registration, and it works there without a secret and without "Allow public client flows". That app uses the plain address, so it says nothing about ours with the path.

- To `authorize`: `client_id`, `response_type=code`, `response_mode=query`, `redirect_uri`, `scope`, `state`, `code_challenge`, `code_challenge_method=S256` and `prompt=select_account`, so that you can choose between accounts. Puffin fills in `prompt` itself only at Microsoft; at another site it can be one of the `parameters`.
- To `token`, as a form: `grant_type=authorization_code`, `client_id`, `scope`, `code`, `redirect_uri` and `code_verifier`. No secret, and no `Origin` header, because with that Microsoft takes it for a page in a browser.
- `redirect_uri` is the very same text both times. The port is a random one from 49152 to 65535.

**When the browser cannot reach the port,** such as through a firewall, you can paste the address where it ended on the page of the plugin. It goes through the same check as an answer on the port: site, path, port and `state` of this sign-in, once, and the code is only worth something with the verifier.

### Where the tokens are

In `plugin-accounts.json` in Puffin's data folder, encrypted. A key of section 12 is encrypted by the app. That is not enough here, because Puffin also renews tokens while no window is open. So each sign-in gets a random key of its own (AES-256-GCM). The app encrypts that key with the Keychain when you sign in, and opens it when it connects. The engine has it in memory and writes new tokens with it.

- **Each write** has a new random IV of 96 bits, because with the same key and the same IV twice AES-GCM gives its secrets away. What the tokens are bound to goes in as additional data, so an entry that was moved does not open.
- **The file is written as a whole or not at all,** as in section 12: beside it first, flushed, then renamed.
- **At sign-out, removal and a change of what it is bound to,** the entry goes with its locked key, and the engine lets go of the key and the tokens in its memory. A renewal or a sign-in that is on its way then stores nothing.

**A condition for all of this** is that nobody can look into the engine. So what section 12 says of it holds here too: no debugger (`noDebugger`), and never `NODE_OPTIONS` or `NODE_DEBUG` in the engine or the app (`src/system/node-settings.ts`). Without that, any program of yours could read the tokens.

**What they are bound to:** the plugin's id, where it came from, both addresses as filled in, the client ID, the address to come back to, the fixed fields, the scopes and the hosts. When one of these changes, the tokens are deleted and you sign in again.

### Renewing

- Puffin renews when a request needs a token that ends within 5 minutes. After a 401 it renews once and sends that request once more, at most once a minute.
- **One renewal at a time** for each account. Other requests wait for it.
- **Before it uses the new token,** the new pair is on the disk. When the disk fails, the request fails too, and says so.
- **After a crash halfway** it tries again with the token that it has. Microsoft still takes that one. A site that withdraws the old one at once refuses, and then you sign in again. Puffin cannot prevent that.
- **`invalid_grant`, `interaction_required`, or another refusal by the site,** means "Sign in again". Puffin then deletes the tokens and does not try again by itself. When the site cannot be reached or has a fault of its own (5xx, 429), the tokens stay, and it waits longer after each try.

### The page of the plugin

| It says | When | You can |
| --- | --- | --- |
| Fill in first | The client ID or a part of `fill` is missing | Fill in |
| Not signed in | | Sign in |
| Signing in | The browser is open | Cancel |
| Signed in | With the name, only when the site gave it by itself (below) | Sign out |
| Sign in again | The renewal was refused, or the Keychain did not open | Sign in, Sign out |
| An admin has to approve this | The answer says so: `consent_required`, or at Microsoft AADSTS90094 or 90095 | Sign in |
| Refused | You or the site said no | Sign in |

- **As whom:** only when the plugin itself asks for `openid` and the site sends an ID token. Puffin does not add that scope. The ID token has to come straight from the token site over https, that site has to be the host of the sign-in, and `iss`, `aud`, `exp` and `nonce` have to fit. Otherwise the page only says "Signed in", with the date. Puffin reads the ID token once and does not keep it.
- **An admin's approval** can look like nothing at all: Microsoft can stop on a page of its own, and the browser never comes back. So while it waits, the page says: "Does the browser say that an admin has to approve it? Then choose Cancel and ask them."
- **Words of the site** are never shown. Puffin shows a sentence of its own, with the code of the error when it has a known form.
- **Sign out** deletes the tokens here. The page says that this does not take away the permission at the site, and where to do that is up to the site.

**The window with rights** has for each account: "Lets you sign in at *login.microsoftonline.com* as you. It asks for *these scopes*. *graph.microsoft.com* gets what you sign in with." The scopes stand there exactly as the site knows them, as Puffin cannot know what each one means. An account is marked with "This can change or send things in your name", unless every scope is one that surely only reads: `openid`, `profile`, `email`, `offline_access`, or a name whose last part is `Read`, `Read.All`, `ReadBasic`, `ReadBasic.All`, `readonly` or `read`, as in `Chat.Read`. **In doubt it counts as changing.** When the site says in its answer that it gave more scopes than were asked, those count too.

### Sending needs you

**With an account, or a key of section 12, a request that is not GET or HEAD needs something that you did.** Reading stays free.

| From | It may send |
| --- | --- |
| A panel | Within 5 seconds after your own click or key in that panel, and one request for each. The app sees the click, as for copying to the clipboard, and a plugin cannot make one. Moving the mouse and scrolling do not count |
| Its code, in a tool for agents | While a call of that tool goes on that you allowed, or that the mode or your choice for this tool allows (section 4), such as Full access or "Don't ask" |
| Its code, in a command | While a command goes on that you chose |
| Its code at any other time, a tool that only reads or only fetches | Never. It gets: "Puffin only sends something with your account after you did something" |

A service that wants a POST only to look something up, such as with GraphQL, falls under this too: Puffin cannot tell the difference. A plugin cannot ask for a right to send while you are away. Only you can let a tool do that, with "Don't ask" for a tool that a scheduled run uses, or with Full access.

### Tools that only fetch

Looking something up has to ask less often than sending, or people say yes without reading. So a tool can name the one account or key that it fetches with: `"fetches": "teams"`. In Accept edits, and in Auto with Puffin's safeguards, it asks once per chat, also when that account is marked. All other tools of that plugin ask each time there. Ask still asks each time, Plan refuses it, and Auto and Full access ask nothing.

**Asking once rests on four things together, and none can be left out:** only GET and HEAD, only one account, no other way out, and nothing handed on. The code says so too, where it checks them.

**Puffin holds it to that,** whatever the plugin says. The code of a plugin has no network of its own: the engine does each request, and knows for which process. So such a call runs in a third kind of process, sealed as the others:

- **It can only `fetch`, with that one account or key, and only GET or HEAD.** Without a body, and with no header but `Accept`, `Accept-Language` and `If-…`, because some services take another method from a header. Another account, another key, or a request without one is refused, as that could carry what it found to another site.
- **It has nothing else:** no files, no git, no commands, nothing to keep, show or follow, and no way to call something of Puffin or another plugin. It gets the input of the agent, and gives one answer.
- **Each call has a new process, which ends with the answer.** So nothing is remembered for a next call, and nothing can be handed to a process of the plugin that may do more.

Its answer goes to the agent, as words of others. When the agent then wants to send something with another tool, that tool asks.

**What this does not stop**

- **A service that changes something on a GET.** Puffin cannot see that. A good service does not do it.
- **What the agent puts in the question** goes to the sites of that account, such as words from your files in a search. That is why it still asks once.
- **The plugin itself can read.** Its panels and other code can fetch with the account at any time, all that its scopes allow, and without a question. With the right to read chats that code can also see the answer of a tool. The window with rights says so: "Its panels and code can read there without asking. Sending needs a click of yours, or a tool or command that you allowed".

### Attacks

| Attack | What stops it |
| --- | --- |
| Another program listens on the port and gets the code | Puffin listens before the browser opens, on `127.0.0.1` and on `::1` with the same port, as a browser can choose either. If one of them is taken, it takes another port. A stolen code is worth nothing without the PKCE verifier, which never leaves the engine except to the token site |
| Another program or a web page sends an answer of its own | Only a GET with the right `Host`, path and `state` counts. The rest gets a 404 and does not end the sign-in, so that nobody can end it by being first |
| The code is used twice, or stays in the history of the browser | It counts once, and only with the verifier. The page that you see has no script, asks for nothing, is not stored and gives no referrer |
| **Mixed-up sites:** a plugin's own sign-in site sends you on to Microsoft, with a client that is not its own, to get that code | Each site has its own path to come back to, and Puffin only takes an answer on the path of the site where this sign-in began. When the answer names its site (`iss`), that has to fit too |
| **A plugin uses the client ID of a known app,** such as one of Microsoft's own, that needs no new permission | Such an app did not register our path, so a site that compares the path refuses. With the exception for `http://localhost` the user has to type that ID, and the page says: "Only use the ID of an app of your own or of your organisation, and never one that a plugin tells you to use". Puffin refuses the IDs of well-known Microsoft apps, with both addresses and also when the plugin names one itself, such as those of Azure CLI, Azure PowerShell, Office, Visual Studio and Graph Explorer. That list is never complete. A site that allows every path for desktop apps does not, and there only the window with rights helps |
| `authorize` is a real site, and `token` one of the author | Both stand in the window with rights. When they differ it is marked: "*other.example* gets the code of your sign-in, and with it your account" |
| A plugin names a host of its own for the token | Nothing technical can tell that it is wrong. Each host is in the window with rights, and marked when it is not under the same domain as the sign-in site and not one that Puffin knows to go with it (Microsoft, Google, GitHub). The checker says it too |
| A tenant such as `../..`, `x@evil.example` or `a?b` | Only letters, digits, dots and dashes, 128 at most, no two dots in a row, and a letter or digit at both ends. After filling in, the site and the number of parts have to be the same as before |
| The plugin sends the token elsewhere | As in section 12: scheme, host and port of this very request have to fit, no redirect to another site, a connection of its own, no address in your own network. The header `Authorization` is refused from a plugin |
| A site says the token back | Taken out as in section 12: access, refresh and ID token, and also the ones before, as long as they can still work. The answer of the token site goes to nobody |
| The token site sends something odd | Only JSON, 100 KB at most, no redirect. The kind has to be `Bearer`, and a token has only the characters that a header can have |
| An update wants more scopes, another site or another host | The window with rights comes with what is new, and the tokens are deleted. Also when you go back to another version |
| Another plugin, or a swapped file | As in section 12: what is encrypted says what it is for |
| A plugin or an agent starts a sign-in, to surprise you | Only a click on the page of the plugin can. The browser shows the real site, with its address |
| An agent sends something in your name through a tool | The rules of section 4 hold. A tool that uses an account has the network, so it never counts as one that only reads in the sense of section 4. Plan refuses it and Ask asks each time. **In Accept edits, and in Auto with Puffin's safeguards, it asks each time when an account of the plugin is marked,** and once per chat when all of them only read. This is for each tool of that plugin, because Puffin cannot know beforehand which account a tool will use, except one that only fetches (above). In Auto the agent's own check judges the call and Puffin asks nothing, and Full access asks nothing. Your own choice for a tool comes before all of this (section 4) |
| It is in a log, an error or the record | Errors have the name of the site and a known code. The address with the code or the `state` is never logged |

### In the Studio

Its documents and the checker know `accounts`. The checker refuses a secret in `plugin.json`, `http`, a `fill` outside the path, a host that is not in `network`, and a `fetches` that names no account or key of the plugin. An account and a key cannot have the same id. It warns when `offline_access` is missing at Microsoft, since you would have to sign in again about every hour. In a preview nobody signs in and `fetch` with an account says so, as for keys.

### What is left

- **"Don't ask" for a tool that sends** lets words of others reach further. An agent that reads your messages can find one in there that tells it to send something, and then nobody is asked. The step in the chat and the record show it afterwards.
- **A click says that you did something, and not what.** A panel can send something else than its button says, once for each click. And while an allowed tool or command goes on, the code of the plugin can send more than that was for, because all of it runs in one process.
- **The plugin can do all that the scopes allow, on the sites that you agreed to.** It never has the token, but it has the answers, and can use them in its panels and tools, and send them to its other sites. The window with rights says so.
- **A token can do more than was asked.** A site can put rights in it that you gave the same app before. When the site says so in its answer, the page of the plugin shows it.
- **The refresh token is worth more than a key:** with it somebody is you for weeks. What macOS does not stop (section 12) holds here too.
- **Signing out here** does not end the sign-in in your browser, or at the site.
- **An organisation can refuse** Puffin's way in, such as with a rule that wants a managed app. That cannot be solved here.

### Tests

Against a sign-in server of our own, on this computer. It takes exactly the requests above and refuses all else, such as a secret, an `Origin` or another `redirect_uri` the second time. No real ID is in the repository. It plays: signing in, a wrong `state`, a wrong path, **every one of these also with the plain address,** the plain address where it is not allowed, the button in the explanation of AADSTS50011, a second answer, an address that is pasted, Cancel, signing out while the tokens are on their way, the time limit, a taken port on one of the two addresses, mixed-up sites, rotation, a server that withdraws the old token, two requests at the same time, expiry, refusal, a full disk and a crash at each step of a renewal, an update that changes each bound part, and tokens in answers, errors, the log and the database, each field that a plugin may not fill, each part of an ID token that does not fit, an IV that is never the same, and sending without a click, with one click for two requests, and outside an allowed call. Of a tool that only fetches: each other method, account, key, site, header and call is refused, and a second call knows nothing of the first. The app tests use a stand-in for the browser. **Nothing goes to Microsoft.** The user tries that, and with it what is not proven above.

### Decisions of the feature owner

1. **The address to come back to has the sign-in site in it:** yes, with the exception for Microsoft above, if the security reviewer agrees.
2. **`token` on another site than `authorize`:** yes, clearly marked in the window with rights.
3. **Ask each time in Accept edits when the account can send or change something:** yes, and so in Auto with Puffin's safeguards. It was also so in Auto, until the user decided that Puffin asks nothing of its own there. In doubt about a scope it counts as changing. Full access stays free, and what only reads asks once per chat. A tool can say that it only fetches, and then asks once per chat too, because Puffin holds it to that.

## 14. Asking an agent

A panel can ask your agent something and use the answer, such as a short version of a long talk. It needs the right `agents:ask`, and `"needs": "1.4"`.

`puffin.call('puffin', 'ask', { text, strength })` gives `{ text }`. `text` has 1 to 20,000 characters. `strength` is `everyday` (at first) or `strong`. It needs no chat, and nothing of it appears in one.

### Who answers

**The agent of your last chat, or the first one that is there, and never another one in its place:** its maker is the one that you chose. It has nothing but the text. A prompt cannot hold an agent to that, so the options of its program have to. **Tried** with the installed programs against a server of our own that plays the model, so that we could read all that was sent:

| | Can it be closed off? |
| --- | --- |
| **Claude Code** 2.1.358 | **Yes, except for one thing.** `tools: []` alone is not enough: `claude` itself reads each `@/path` in the text and sends that file along. With `--restricted`, and its variables for attachments, instructions and memory, it does not. A version that does not know `--restricted` does not start. No settings of yours go along, but how you sign in. Puffin also reads what `claude` says that it has, and refuses the answer when that is a tool, a server or a plugin. **What stays:** it tells its model the email address that you signed in with, see “What is left” |
| **Codex** 0.177.4 | **No, so it is not used.** With every feature off its model still gets `apply_patch` and `tool_search`, your own `AGENTS.md`, and each skill that the text names with `$` |
| **Antigravity** 1.6.4 | **No, so it is not used.** Its model always gets all 15 tools, also those for commands, files and the web, and your `GEMINI.md` |

When your agent is Codex or Antigravity, the plugin gets a problem that says so, and which agent can be asked. `cannotAnswer` in an adapter has the reason, and without `answer` there nothing can reach it.

It gets a fixed instruction of Puffin, and then the text, marked as the words of a plugin. Its folder is new and empty, and goes away after it. Each question is a new process, so nothing is remembered. Only text comes back, at most 50,000 characters, without what looks like a key and with what cannot be seen written out. When it fails, the plugin hears only of which kind that was, such as that nobody is signed in or that the agent is at its limit, in words of Puffin: what the agent or its maker wrote about it can name your tools and account, so it goes no further.

### You are asked first

**At first Puffin asks you before each question.** The engine holds it, and nothing goes to an agent before your yes. You see the plugin, the agent, the model and the full text exactly as it is sent, also signs that cannot be seen, from left to right as in an approval. A long one says that there is more below. A yes counts once.

- **While it is open that panel can do nothing else:** each other call gets `busy`.
- **After a no** the plugin hears so, and cannot ask again for 5 seconds.
- **It goes away** when the panel closes, the window or the connection of the device is lost, or the plugin is turned off, updated or removed. A yes that comes later does nothing. The text is only in memory, never in the database.

**You can turn that off for a plugin,** on its page. Then each question still needs a click or key of yours in that panel in the last 5 seconds, one for each, as in “Sending needs you” (section 13). All limits stay.

- **Only you can,** with a request of the window or of a paired device of yours. No plugin, panel, tool or agent can set it, read it or suggest it. `plugin.json` has no field for it, and the checker refuses one.
- **It is on again** after an update that changes the rights, hosts, accounts, keys or words of the plugin, when the same id comes from another place, and after the plugin was removed, also when it comes back with Undo.

### Limits

- Only a panel in which you are. Never code without a screen, a tool or a command.
- One at a time for each plugin, 20 an hour (one that gets a no counts too, and turning it off and on does not begin anew), two minutes each.
- It ends when the panel closes, the plugin is turned off or updated, or you stop it.
- When your subscription is at its limit nothing is asked, and Puffin looks again after your yes.
- **What it used** is kept for each plugin and stands on its page. A limit in dollars belongs to a chat in Puffin, and there is no chat here, so none of those counts for it.
- **The record of what was done** has who asked, when, whether you said yes or it went by itself after your click, and how many characters went. Never the text.

In the Studio `ask` only gives what `example.json` has, so a preview never reaches an agent. The checker says when code without a screen uses it.

### Attacks

| Attack | What stops it |
| --- | --- |
| The text tells the agent to read a file, run something or open a site | It has no tools, and a call that the model makes up is refused. `@/path`, `/command` and `$skill` do nothing |
| The text names a file so that the program itself sends it | `--restricted` and the variable for attachments. Always looked at in `tests/claude.test.ts`, and with the real program in `tests/real/plugin-asks.spec.ts` |
| It asks for your instructions, memory, servers or an earlier question | None of them is there |
| It shows you another text than it sends | The engine makes both from the same one, and the panel has no part in the question |
| It hides words with signs that cannot be seen | They are written out, in what you see and in what is sent |
| It asks again and again until you say yes | 5 seconds after a no, 20 an hour, one at a time |
| It goes on in the panel while you read, so that you click on something else | All its calls are refused as long as the question is open |
| It uses up your subscription | The limits above, and with the question off a click for each |
| Its code, or an agent through a tool of it, asks | Refused in the engine: only the app knows a panel, and says which one. From another device the engine knows it from when it was opened ([remote.md](remote.md)) |
| It clicks in its own panel | A click that a page makes itself does not count |
| An update that quietly wants more | The question is on again |
| The answer has a key or gives orders | Keys are taken out. The answer goes to the panel only, as text |

### What is left

- **The email address of your sign-in.** `claude` tells its model that address, and nothing in it turns that off. Puffin takes it out of the answer, also with other signs between the letters. That is a filter and not a lock: a model that is asked to write it backwards or in a code of its own gets it past. An empty settings folder would hide it, but then a renewed sign-in could be lost and you would be signed out. A plugin without `network` has no way to send it on.
- **You read the text, or you do not.** A long one with something of your chats in the middle goes to the maker of the agent when you say yes.
- **With the question off, a click says that you did something, and not what.** The panel can ask something else than its button says, once for each click. The record says how long it was.
- **The answer can be wrong,** or do what the text in the question tells it: a plugin that lets it read words of others gets an answer that those can steer. It has no tools to do harm with, but the panel shows it to you.
- **An update that only changes the code** leaves the question off when you turned it off.
- **A new version of `claude`** can add something by itself that we do not know yet. The test with the real program is there for that.

### Tests

`tests/plugin-asks.test.ts` plays all of the above with the fake agent. `tests/claude.test.ts` has every option that reaches Claude Code, so that whoever adds one has to look at it. `tests/app/plugin-sending.spec.ts` clicks in a real panel, and `tests/app/hostile-ask.spec.ts` tries to get a yes for more than the user read. `tests/real/plugin-asks.spec.ts` starts the installed `claude` against a model of our own on this computer, with files, instructions, servers and hooks planted around it, and reads all that it sends. **Nothing goes to Anthropic.**
