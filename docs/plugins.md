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
| What agents know and can do | **Agent tools, skills, prompts** | Section 4 |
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
| `notify` | Send you notifications | |

- **Together they can be more.** Reading files or chats with a host is a consent of its own, marked: “Can send files of your project to api.example.com”.
- **Checked in the engine at every call,** by the `permission` in the contract. `null` stays never. **What is open is one list** (`src/engine/plugin-gate.ts`): a call that is not in it is refused, also when its contract names a right, and a test fails until somebody decided. The list says which paths a call reads, changes or lists; those are checked as asked and at the end of all links, and again with every value that is sent. Answers lose the names that were not agreed to. A link to GitHub is refused, only a number of the project's own repository counts.
- **What Puffin itself offers** is in `src/plugin-api/core.ts`: where the panel is open, what the plugin keeps (5 MB), its project's chats, their texts without what looks like a key, a draft, a notification, a site, a command, its slots. A draft and copying only count for a panel while the user is in it, and slots only for code.
- **Never, and so without a name:** sign-ins, seeing a key, approving, accepting, sending a message, committing, pushing, posting, the terminal, the pages of the browser, modes, spending, other plugins and their data.
- **The clipboard.** A page can write there after any click, and could swap a command that you copied. A panel cannot: Puffin's own script in it, in every frame, stops each such try before the page hears of it (`src/app/panels/preload.ts`). What you copy with Command C or the menu, the app takes from the panel and writes itself. A plugin has the call `copy` of Puffin, up to 5 s after you clicked or typed in its panel, and Puffin says “Copied by <plugin>”.
- **What is left:** in its own box a panel can draw anything, also something that looks like an approval. The bar above it is Puffin's and names the plugin, no real approval is ever in a plugin's tab, and Puffin never asks for a password. A plugin can also misuse a right that it has.

## 4. Agents

- **A tool** is called `plugin_<id>_<name>`, with `_` for each `-` of the id. Codex would show it that way to its model, and so instructions can name a tool for all three agents. Its code has the rights of the plugin, not those of the agent. Its answer reaches the agent as words of others. It gets `{ input, chatId, places }`; the places are the files that this agent works on. It cannot run a command in the chat of the agent that calls it, because that agent is at work there and can do it itself.
- **Its description and all skills and prompts are instructions,** so they cannot be marked that way. You read them in full before you agree, and an update that changes one asks again. At most 60,000 characters of a plugin.
- **A skill** is an .md file with a line that says when to read it. Agents see only that line, in one tool `plugin_skill`, and read the rest when they need it. So it works the same with all three. **A prompt** stands beside your own. You see its text before you send it.
- **No kinds of their own for roles and workflows.** A workflow for a team is a skill, such as “before a release, propose a team with a tester”. The agent then proposes that team, and you say yes or no as always. A kind of its own would need much code for the same.
- **Modes.** A tool says whether it only reads; Puffin holds it to that: such a tool runs in a second, sealed process of the plugin that can read what you agreed to, and cannot change, send, run, keep or show anything. In one process it could remember what it got and send it a minute later. Rights count at each call, whatever the words of a plugin say. Each call is a step in the chat, with the plugin's name.

| | Only reads | Changes, runs, or has network |
| --- | --- | --- |
| Plan | Free | Refused |
| Ask | Free | Asks each time. After a no, not again in that turn |
| Accept edits, Auto | Free | Asks once per chat |
| Full access | Free | Free |
| A scheduled run | As its mode | As its mode; a question waits for you |
| A worker, a lead until its team is done, a watch | None at first | None at first |

This is looked at in each call: a lead whose team begins during its turn is refused from then on, with a sentence. When the team is stopped, the sentence names the way out: Continue, or accept or throw away its result. Unlike these tools, the browser stays with the lead.

- **Puffin without added plugins** (after two crashes, or with Shift) counts in the engine too: `leaveOutPlugins`. No agent gets anything of them until Puffin is opened as usual.
- **Words of a plugin never widen a mode**, and none can choose a mode.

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

- `"api": 1`, and `"needs": "1.3"` for what came later. Within 1, things are only added. What must go keeps working for a year, and the checker says so before.
- All public shapes are written to one file in the repository. A test fails when something in it disappears or changes.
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
  - `agent`: `tools` (name, title, description, `onlyReads`, `input`), `skills` (an .md file and when to read it) and `prompts`. `needs` is there. `permissions` also takes a right with its paths, hosts or commands.
- **Requests:** `lookAtPlugin` (folder or address, gives a proposal with its hash), `installPlugin` (that hash, and what was agreed), `usePluginVersion`, `removePlugin` with undo, `lookForUpdates`, `startStudio`, `showPlugins` (the projects on the screen), `runPluginCommand`, `leaveOutPlugins`. `callPlugin` and `watchPlugin` get `from`, which the window fills in by the port. `Plugin` also tells origin, versions, rights and what is wrong.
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

`{ "id": "weather", "host": "api.example.com", "header": "Authorization", "prefix": "Bearer " }`, or `"query": "appid"` in the place of `header`. The host has to be in the right `network` too. The plugin then asks `fetch` with `{ key: 'weather', url: '/v1/forecast' }`: it names the key, and Puffin fills in `https`, the site and the key.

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

- **A key can do there what the service lets it do,** also change and send things. The window with rights says so. Choose one that can do little.
- **The site gets it.** Whoever has that site has the key. That is why its name stands beside the field.
- **A service can change it beyond recognition** before it says it back, or show a part of it. Puffin does not know that form.
- **A query field** can end up in the logs of the service. The checker and the window with rights say so.
- **What macOS really stops.** Puffin has no signature of a known maker yet, so the Keychain knows it by the exact bytes of its Electron. Another program is refused or macOS asks you. But a program that runs under your name can start that same Electron with a script of its own, or read the memory of the engine, and macOS does not stop that. Only a signed app with a hardened runtime will. After an update of Electron, macOS can ask you once whether Puffin may still open it.
- **In a preview of the Studio** no key goes anywhere, because it reaches no real site.
