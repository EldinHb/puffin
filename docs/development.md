# Development

Needs Node 22.13 or later on macOS. `npm install`, then:

| Command | Does |
| --- | --- |
| `npm start` | Builds and starts the app as a user has it: the real `claude`, and your own data folder |
| `npm run dev` | Starts the app with the fake agent. Changes in `src/ui` show at once |
| `npm run check` | Types and lint |
| `npm test` | Logic, the store, and a real engine behind a real socket |
| `npm run test:app` | Builds, then drives the real app. Windows stay hidden; `page.screenshot()` still works |
| `npm run test:real` | The same with the real agents: about 14 tiny turns of `claude` on Haiku 15 of `codex` on GPT-6-Luna and 13 of `agy` on Gemini 4 Hydrogen, with your own sign-in, and more with a scripted model, which are free. Without Codex or Antigravity its tests are skipped. Only the free ones: add `-- scripted several modes git-commands --grep-invert "the real model"`. Start it by hand |
| `npm run build` | Builds into `out/` |

These can run beside each other, also on a busy computer. Tests that need a folder outside the system's temporary one use `.test-work`. The tests with the real `git-lfs` are skipped when that program is not on your `PATH`.

`npm test` starts each file with `tests/no-posting.ts`: `gh`, `glab`, `ssh` and others like them refuse, git only knows remotes on this disk, no token is there, and without that no test runs. `tests/github.ts` plays GitHub behind a stand-in for `gh`.

The tests with real agents run in the environment of `tests/real/closed.ts` and in no other. `gh`, `glab`, `ssh`, `docker` and others like them are stand-ins there, git only knows remotes on this disk, and no token of yours is in it. When a real one is still in reach, the test does not start. A new program that can post goes in that list.

## Data and the engine

`PUFFIN_HOME` is the folder for everything a run stores: database, socket, `engine.key`, `engine.log`, `engine.pid`, window storage. Setting it also chooses the fake agent; add `PUFFIN_AGENT=claude` for the real one. `npm run dev` uses `.puffin-dev`; each app test makes its own folder. Without it, the app uses `~/Library/Application Support/puffin-ide`. Keep the path under about 90 characters, because macOS limits the socket's path. `PUFFIN_HIDDEN=1` keeps windows off the screen. The folder must be yours, and not a link or writable by others.

`engine.key` is a random secret that every connection has to start with. `engine.log` tells where a fault happened, never its message, because that can hold a password. The page only reloads by itself in development; the built app refuses every navigation.

The engine is a process of its own. After the app quits it finishes its turns, and stops by itself ten seconds after nothing works any more. A turn that waits for your answer keeps it alive. A server that an agent left running does not: it ends with the engine. To stop it at once: `kill $(cat .puffin-dev/engine.pid)`. Delete `.puffin-dev` after that to start empty. After a change in `src/engine` or `src/protocol`, restart `npm run dev`: the old engine finishes its turns and a new one takes over.

**Copies of projects** are beside the data folder, because an agent may not see that one: in `<PUFFIN_HOME>-copies`, so `.puffin-dev-copies` for `npm run dev`, and in `~/.puffin/copies` for the real app.

**Going back to an older version.** Before a new version changes the database, it keeps the whole of it as `puffin-before-v<n>-<time>.db`, for 30 days. When that copy cannot be made, nothing changes and Puffin does not start. To go back: quit Puffin and wait until its engine has stopped, move `puffin.db`, `puffin.db-wal` and `puffin.db-shm` away, and rename the copy to `puffin.db`. What you did since then is in the files that you moved.

**What an older version can read.** Records are checked when they are read, and an older Puffin calls a database damaged when it meets a word that it does not know. So whoever adds a kind of item, or a value to a list of words in a stored record, raises the data version: a new step at the end of `MIGRATIONS` in `src/engine/store.ts`, an empty one when the tables stay as they are. The older Puffin then says that the data was made by a newer version. `tests/stored-values.test.ts` fails when this is forgotten. It knows the words by `tests/stored-values.json`; after raising the version, `npx vitest run tests/stored-values.test.ts -u` writes that file again. The test does not see what the engine keeps for itself, such as a job or what a plugin stores, so think of those yourself. When two branches add a step, the one that reaches the user first gets the lower number, and a step that was released never moves.

**What was done.** `store.did` (for a plugin `host.did`, which can store something of the plugin in the same step) writes down what others can see under the user's name, and scheduled runs that went well. It stays for 30 days in the table `done`; the window asks for it with `listDone`, and the change "done" tells what is new. Whoever adds something that goes out writes it down there. A command of an agent that sends something is in it too, in every mode, when it did not fail: `sentBy` in `src/engine/guard.ts` reads it, as for the question about it. When Antigravity puts it in the background itself, or an agent does not tell the exit code, it says that Puffin does not know how it ended. In the sandbox it is only there when an address is open. A script or a tool of an MCP server can send without Puffin seeing it, so the list never says that it is complete (`NOT_ALL`). `src/engine/summaries.ts` says when it is time for a summary. The engine only counts what was done; what waits is what the window shows, so the window writes the notification, and then calls `seeSummary`.

**When something is wrong around it.** A data folder that cannot be used gives a system dialog, and the app ends. When the engine cannot start, its exit code says why (`src/system/problems.ts`): a damaged database, one of a newer version, a full disk, no permission. Errors of files go through `explained` there, so that a person reads which file or folder it is and what to do.

**A damaged database** is found at the start with SQLite's quick check, which took 0.4 seconds for 400 MB. Nothing happens until the user chooses to start fresh. Then `src/engine/rescue.ts` reads a copy, puts what it can read in a new database, and renames the old file to `puffin-damaged-<time>.db`. Puffin never deletes that file. When the first page is damaged nothing can be read, and Puffin says that no chats were saved. Damage inside the text of one message is not found at the start, only when that chat is opened.

**An engine that hangs.** The app asks it for a sign of life every second. After about four seconds without one it tells the window, or after about ten when the engine still uses the processor, because then it may only be busy. Nothing restarts by itself.

## Where things live

| Folder | Holds | May import |
| --- | --- | --- |
| `src/protocol` | Records, messages, the window's state, the status function | zod |
| `src/platform` | What belongs to one system: its programs, folders and rules | protocol, Node |
| `src/system` | The data folder and its key, and errors of the system in words | protocol, platform, Node |
| `src/plugin-api` | What a plugin offers and gets | protocol, zod, types of React |
| `src/plugins` | The built-in plugins: a contract, and what plays it, for each | protocol, platform, plugin-api, Node, zod |
| `src/engine` | Store, chats, git, socket, agents | protocol, platform, system, plugin-api, plugins, Node, zod |
| `src/app` | Electron main, preload, link to the engine | protocol, platform, system, Node, Electron |
| `src/ui` | The page | protocol, plugin-api, the contracts in plugins, React, CodeMirror, xterm (only in `plugins/terminal/screen.ts`) |

`tests/imports.test.ts` guards the last column. One exception: the app also uses `colour.ts` and `tokens.ts` of `src/ui/theme`, for the picture of a theme that an agent makes, so those files may know nothing of the window. A new folder or package needs a line there. The product name is `PRODUCT` in `src/protocol/product.ts`.

**Something of one system**, such as `/usr/bin/xattr`, `ps` or a signal, goes in `src/platform/mac`, behind a name in `src/platform/types.ts` that says what Puffin wants and not how. Then `import { disk } from '../platform/index.ts'`. `tests/platform.test.ts` counts by file what is still outside of it. It fails when a number goes up, and also when it goes down and the list was not changed, so the list only gets shorter. The page gets what it needs through the app. `elsewhere.ts` stands in for systems that have no folder yet.

## Copies and Accept

`Copies` in `src/engine/copies.ts` says what happens to the files of a chat; `src/engine/results.ts` keeps the records. `Worktrees` does it with git, `ScriptedCopies` plays it for the fake agent.

| File | Does |
| --- | --- |
| `worktrees.ts` | Makes a copy, keeps how it is, works out the result, plans an Accept, puts a copy back, recovers after a crash |
| `own-repository.ts` | Makes the git repository of a copy, and carries commits, branches and large files between it and that of the user |
| `take.ts` | Moves a branch of the user with its files. **The only code that writes in the user's folder.** `tests/take-*.test.ts` break it off, save files and make branches at every step; `tests/losses.test.ts` has each way in which it once lost work |
| `moves.ts` | Discards, switches and pulls in the user's own repository, for the Git view. All of it goes through `take.ts`. `tests/moves.ts` breaks it off at every step |
| `kept.ts` | Moves away instead of deleting, proves that a folder is ours, and empties what was there for 14 whole days of 24 hours on which Puffin ran, which `days.ts` counts. **The only code that deletes what could be of the user** |
| `clone.ts` | Copies that share their room on the disk |
| `commits.ts` | Commits and merges without files |
| `jobs.ts` | What the engine is doing, stored before it begins |
| `programs.ts` | What agents leave running for the user after a turn: the list with commands and ports, Stop, and going on with them in the next engine |
| `run-command.ts` | Setup and tests, at most half an hour each. What they leave running is ended, also when it made itself loose, as long as it works in the copy |
| `from-before.ts` | What was in a copy before the agent began and git ignored, or Puffin copied: it stays out of every result |
| `own-work.ts` | What only the agent did, in a chat that Puffin runs by itself |
| `refusals.ts`, `ports.ts` | What the sandbox of macOS says it refused, and what listens on the ports of this computer |

A copy is `<copies>/<10 letters>/<name of the repository>`, with a git repository of its own, on a branch `puffin/<the same letters>` that only exists there. With several repositories they lie as the user's folders do, from the folder that holds them all, so `../web` keeps working. In the hidden commits (`refs/puffin/checkpoints/`) the first parent is the commit that the copy was at.

| In a real project | What the user sees |
| --- | --- |
| `node_modules` or `.env` missing | The chat names what the copy lacks, and the agent knows it too. With a setup command and a list of files to copy they are there. A setup that fails stops the turn, with its output; Continue tries again |
| Links by full path into the project | In the copy they lead to the same place in the copy, and in a result to that in the user's folder, also those that the agent makes. A link into another repository of the chat leads to its copy of that one. One into a repository that the chat has no copy of leads to the user's own folder, and there a write asks, like any other outside the copy |
| `.gitignore` changes in a chat, by the agent or the user | What was in the copy before the agent began stays out of the result and out of a push: what the setup made there, and what Puffin copied from the user's folder (`from-before.ts`). After the setup Puffin stores the list with the `began-` commit, a folder that git ignores as a whole in one line, and writes it in `info/exclude` of the copy, between two lines of its own. What gets round that, such as `git add -f`, is taken out of the result. A file on the list that the agent changed or moved does go in, and the result says so. So it does of a new file with exactly the content of one that Puffin copied, from 16 bytes up to 1 MB. Of the folders that the user chose to copy, each file is on the list, up to 1,000 in a copy, the smallest folders first. Of one that is too large for that, or that cannot be read as a whole, only the folder is on the list. Then Puffin compares what is new in a result with the files in that folder, at the user and in the copy, by size and content. What is in the copy is gone through before the first turn after a start, and remembered for the chats that work and the last 8 others; the user's folder is gone through at each look, from its beginning. The comparison takes 3 seconds at most; when that is too short or something cannot be read, the result says so and a watch asks. That one of the two folders is gone is no reason to say it. A file that the agent moved out of such a large folder is known by its number, also when it changed it. Those numbers are not stored. After a restart Puffin goes by the age of a file: one that is older than the work of the agent, and that no card named, can come from there, and the result says that Puffin could not compare it; a watch asks. Going through a folder takes 3 seconds at most too, and goes on in the next turn where it was. Nobody looks inside other folders that git ignores as a whole, so what the agent makes in it stays in the copy. The result names all of it as soon as the project itself does not ignore it any more. When there is no result to say it, a step in the chat does, once for each path, and again when that step was rewound. In a chat with several repositories the lists of all of them count, because the agent can move a file from one copy into another. In a chat from before this list, what git ignored when it began counts as unknown and stays out too |
| Submodules | The folder is empty in the copy and is named as missing; `git submodule update --init` can be the setup. A changed submodule is not accepted, and the result says so |
| The setup changes files that git has, such as a lock file | They stay in the copy and are named with the step. They are not in the result, and the result names them (`notes`). When the agent changes, renames or copies such a file, the whole file goes in, with what the setup changed in it, and the result says that as long as some of it is there (`setup-notes.ts`). Newer commits win from them. In a file where the copy got something else since, by an Accept or newer commits, being as the setup made it is a change like any other |
| Rights of files | New files get those of the user's terminal: the engine takes the umask of the login shell, or of the terminal it was started from, and git, agents, setups and tests get it from the engine. A file that an Accept or undoing it replaces keeps its rights; only whether it can be executed follows the commit. Those of files and folders that go are stored before the first change, for when they have to come back. So a file of Puffin's own must say itself that it is private (`privateFile`, `mode: 0o600`); at the start everything directly in the data folder and the folder with copies is closed to others |
| A listed file is a link | The copy gets its content, not the link, so nothing leads back to the user's file. A link that leads out of the project is not copied and is named as missing |
| LFS | Works with `git-lfs` installed. The lines of such a file are not shown. Without the program no copy can be made, and the step says that a filter failed |
| A large repository | With 50,000 files (400 MB) the first message took 17 seconds, each later turn about 3 more, and Accept 4.5. Writing all files anew would take 11 instead of 17, and 400 MB for each chat. The step “Make a copy to work in” shows meanwhile, and Stop ends it at once. On APFS a copy takes no room for its history and for files that are the same as the user's; on another disk they are copied whole |
| Shallow, partial, sha256 and sparse repositories, borrowed objects, a linked worktree | A copy works. A partial one fetches what it lacks from its remote |
| Settings that count by place (`includeIf`) | What counts in the user's folder is written into the copy, so commits have the right name |
| The branch is open in another worktree | Accept changes the files there. When it is open nowhere, only the branch moves |
| The user is on no branch | The chat works; Accept asks to go to a branch first. When they left the branch after the chat began, the branch gets the work and the result says that their files did not change (`isElsewhere`). A branch that they make while Accept is busy has the work too, or nothing is changed |
| The disk is full, or has less than 32 MB left | Nothing changes and the message says so |
| The repository is away, such as on a disk that is not connected | Accept says so (`folder-missing`). What was half done is finished at the next start with it, or by Accept |
| Hooks on a commit | They do not run. The result names them |
| Signed commits | The commit is signed with the user's own program, which may ask for a password. When that fails, nothing changes. Tested with SSH keys, not with GPG |
| A project in a part of its repository | The agent works in that part. Files outside it are in the result with `../` |
| The branch moved on | Accept merges beside the newer commits and says how many there were. When both changed the same lines, nothing changes and the agent can solve it |
| The branch was rewritten since the work began (amend, rebase, reset, squash) | Accept is refused with `outdated`. `solveConflict` puts the work on the branch as it is now. Without a clash no agent is needed, and the same result shows what is left. The same goes when newer commits moved a file that the work changes, so that Accept would write a path that is not on the card. A branch whose files are the same (a reworded message) needs nothing |
| Files still clash after newer commits came into the copy: the agent did not solve it, or was stopped | The result has them in `clashes`, has the problem `conflict`, and Accept refuses it. What the merge reported counts, and not what a file looks like. One with conflict markers is open until those lines are gone, also under another name. One without (binary, deleted or renamed on one side, a link, a large file) is open until its content or mode changes, it is deleted, or the user says that it is solved (`lookAgain`); saving it unchanged is not enough. Once solved, it stays solved, unless its lines with `<<<<<<<` or `>>>>>>>` come back, such as from a stash. Lines that look like markers in other files, and lines of `=======` that a file has of itself, do not count. Every one of them is in `files`, also when the copy has no difference there. No tests run meanwhile |
| An Accept is half done after a crash, and the next start could not finish it, such as when a disk is away | Everything else that changes the result or the copies is refused until it is finished: `Results.change` asks `checkFinished`, and `tests/half-done.test.ts` lists the actions. A message finishes it first. |
| Puffin could not look at what a turn changed (a file or folder that cannot be read, a git that fails), or the engine went down in it | The turn has `isUnseen` and a `problem`, also when it was stopped. An older open result has the problem `outdated` and Accept refuses it, until Puffin could look: at the next turn, at `lookAgain`, or at `solveConflict`, which then starts no turn. A look that fails marks it too. One accepted in part gets the same mark, and only a next turn replaces it. Throwing away always works: a copy that Puffin cannot read whole moves to the kept folder, and the chat says where |
| The repository of a copy is broken | It gets a new one around the same files, a step in the chat says so, and the old one is kept. Only what git itself says counts as broken. When a check fails for another reason, the turn fails and the repository stays |
| The agent began a merge itself and did not finish it | The same. What has no markers is open until `git add` |
| A name that only changes in capitals or accents | Works, for files and for folders at any level, also after a plain `mv`: git does not see that on most Macs, so the names come from the disk of the copy. When the old folder in the user's project cannot be removed, also not at a second try, or has something else in it, it keeps its old name; no file is missing then |
| Someone deletes git's lock during an Accept and commits | Their commit counts. When it leaves the accepted work out, the result stays open and says so, and Accept brings the work again |
| Files marked `skip-worktree` or `assume-unchanged` | They get the work when they are there, and keep the mark. When the user changed one, Accept names it. One that a sparse checkout leaves out stays out |
| The user is changing a file of the work, or is in a merge or rebase | Nothing changes, and the message names the file or what to finish |

**With several repositories** Accept is one job. All plans are made first, and when one cannot, nothing changes and the message names it. After a crash or a fault it is finished; when that is not possible, what was done is undone; when that is not possible either, the result is “Accepted in part”, and Accept does the rest. `tests/several-crash.ts` and `tests/several-fault.ts` break it off at every step in two repositories. What changed in a repository that is only read is left out of the result, and a step says so. Two folders of one git repository, or one inside the other, cannot stand beside each other; neither can a folder without a commit.

**Nothing in a copy reaches the user's repository:** not the stash, branches, tags, settings, hooks or staged files, in any mode. `tests/own-repository.test.ts` runs the git commands that would, and `begin` and `say` in `tests/worktree-client.ts` compare the user's whole repository before and after every turn. What remains: without the sandbox a command can name the user's own folder (`git -C ~/garden stash pop`). That asks and says so, whatever the allow rules say, but not in Full access. A script that does it is not seen.

When an agent breaks the repository of its copy, begins another one there, or lets a part of it lead elsewhere, it gets a new one around the same files. Branches of the user are as they were at the start of the turn. Commits that the agent makes on another branch, tags and stashes are kept in the user's repository as `refs/puffin/kept/<10 letters>/…`, and `worktree.kept` names them. They stay after the chat is deleted; `git branch feature <ref>` brings one back. A push from a chat goes to the real remote, and the user's own repository knows of it after a `git fetch`.

The setup command runs outside the sandbox, before the work of the agent is in the copy. Tests run code of the agent: with the sandbox on they write only in the copy, not in git's settings and hooks there, and reach only this computer.

**What was saved at the last moment.** A program can hold a file open that Accept replaces, and write in the old one. Two seconds after an Accept, at the next start, and once more before the kept version is emptied, the engine looks for that. `accepted.saved` names what it finds, and then its 14 days begin again.

**What is looked at before the lock.** `prepare` in `take.ts` reads the files, lets git write the new ones and makes the new index, in `.git/puffin-prepared-…`. Under the lock only the numbers and times of the files and of git's index are compared; if one changed, it is prepared again there. Then each file is replaced, one after the other, about a millisecond each. A lock of a dead engine is taken over by one engine at a time, held by a lock on a small database in the folder for temporary files, which the system drops when an engine dies.

**How far an Accept got.** `.git/puffin-accept/list` says what is going on, and `index` beside it is the new index of git. The one moment of success is when that index takes the place of git's own. Until then a try can be undone; after it, it only goes forward, and what fails from then on (such as moving old versions away on a full disk) is done later. An Accept that was cut off before it moved anything stays open, and is not carried out by itself. `tests/take-refused.ts` lets every single file operation fail: no room, not supported or not allowed in turn, and all three at each with `PUFFIN_ALL=1` (some minutes).

**Where to look when something is missing.** Nothing that Puffin takes away is gone at once. `listKept` has all of it for the window. Each folder has an `about.json` that says what it is, when and where from, and `was` with the files. After 14 whole days on which Puffin ran it is emptied, when it is certain to be the very folder that Puffin made; when that fails, the next time tries again. Only the user can read these places, and agents are refused them; without the sandbox, a script that goes there is not seen.

| Place | Holds |
| --- | --- |
| `<data folder>/kept/<time>/was` | The files that an Accept replaced (`old`; `undone` beside it has what was taken back), the copy of a chat that was removed or lay still, or a git repository in a copy that was broken. What the setup command made and nobody changed is left out of a copy |
| `~/.puffin/files/<chat>/<file>`, or `<PUFFIN_HOME>-files` | What the user gave to an agent with a message. It goes when the removed chat is deleted. In `new` is what is not sent yet, for two days or as long as a draft has it |
| `/Volumes/<disk>/.puffin-kept-<your number>/<time>/was` | The same, for a project on another disk |
| `.git/puffin-kept/<time>/was` in the user's repository | The same, when nobody may make a folder at the top of that disk |
| `refs/puffin/kept/…` in the user's repository | Other branches, tags and stashes of a copy. These stay |

`tests/random.test.ts` lets the user, an editor, git and crashes come by chance, and checks that the last version of everything is still somewhere. Run it with `PUFFIN_RUNS=500 PUFFIN_SEED=1000` for more.

## Files that the user adds

`src/engine/files.ts` keeps them, `src/engine/agents/given-files.ts` says what an agent may do with them, and `src/app/stills.ts` makes pictures from a video.

- **Where:** beside the data folder, for the same reason as the copies, one folder per chat. The agent reads those of its own chat without a question in every mode, and in the sandbox too. It cannot change them, and those of other chats are refused, by our check and by the sandbox. As with the data folder, without the sandbox a script that goes there by itself is not seen.
- **The words name the files.** A message to an agent ends with the path, type and size of each. `turn.files.namedIn(text)` reads from such a text what goes along as a picture. So it also works for a text that waited, that was kept over a restart, or that Continue sends again. An adapter only has to put those in its own shape.
- **Images** are always made anew with `sips`, 2000 pixels at most: HEIC becomes JPEG, a large PNG too. One image that an agent cannot read would break every next turn of its conversation. `sips` runs without a network and can only write in its own folder.
- **Videos:** only Antigravity watches one itself, up to 15 MB and when Chromium could read it. The others get up to 12 pictures with their times, 36 in a message, and no sound. `about` in the message says so.
- **All else,** also a PDF, goes by its path. Claude and Antigravity open a PDF with their own tools. Codex has none, so it gets its text with the message, which PDFKit takes out when the file is added, and `about` says that it does not see the pictures in it. Only the path of the text is not enough: a small model answered without opening it. Of a long text it gets the first 60,000 characters (of all PDFs in a message together), and the path for the rest (`made/text.txt`). Without text in it, as with a scan, Codex sees the first 8 pages as pictures (24 in a message), and `about` says which. Sent along, one that is damaged, locked or too long would be refused with the whole message, or break the conversation.
- **Pictures from a video** come from a page of its own in the app: no network, no storage, no preload, 20 seconds at most, and gone afterwards.
- **In a team** a file goes along when a text names its path, in a task or a message. The other gets a copy in the folder of its own chat, and the text names that one. `cp -c` makes it, so it is a clone where the disk can do that, and the engine goes on meanwhile. A turn begins when its files are there, and a message during a turn waits for them. Node has a setting for a clone, but not on a Mac. One that does not grow for half a minute counts as failed. Never use a hard link: a program of a worker would change the file of the lead. When it cannot be copied, the text says so, and the lead and the user hear it.
- **They go** with the removed chat, after the same time. What was never sent goes after two days, unless a draft of a window has it (`keepFiles`). A file that the user takes out of a message goes at once. When a turn that they went back from had it, it goes as soon as that turn cannot come back. After a start with a fresh database, the files of chats that could not be saved stay on the disk.
- Limits: 10 files with a message, 500 MB each, 20 MB for what has no path. All sizes count as in the Finder, 1 MB is 1,000,000 bytes, and `src/protocol/sizes.ts` has the limits and the words for both sides. Schedules cannot have files.

## Using the engine from the UI

`src/ui/client.ts` is all you need.

```tsx
const chat = useEngine((state) => state.chats.get(chatId));   // draws again only when this chat changes
await loadChat(chatId);                                       // when a chat is opened
const { chatId } = await request('startChat', { projectId, agentId, modelId, effortId, text });
```

- **Agents** arrive about a second after the engine starts, so `agents` is empty at first. `agent.problem` says what to do when one cannot be used. A model with efforts and no `defaultEffortId` also has the choice “none”: send `effortId: null`, and the agent uses its own.
- **State** (`ClientState`): `connection`, `problem`, `projects`, `repositories`, `agents`, and `chats` with their `turns` and `items` in order. What did not change keeps its identity, so `memo` works. A selector must return something from the state or a plain value, never a new object.
- **Before `loadChat`**, a chat has only its last turn and open questions. That is enough for the sidebar. `loaded` tells the difference.
- **Requests** are listed in `src/protocol/messages.ts`. They throw a `ProblemError`; show `problem.message` and `problem.fix`. `toProblem(error)` handles any error. The changes a request makes are in the state before it returns.
- **Status:** `chatStatus(chat)` gives text and icon name for every place that shows one. `inboxOf(state, now)` is the one list of what waits for the user, in its order and with three or more of a kind together; see "The Inbox". Do not work these out again elsewhere.
- **The Inbox:** each thing in `inboxOf` has an `id` that stays and a `version` that is another one when it changed or happened again. `seeChat({ chatId, turnId })` says that the user saw how a turn ended; until then `chat.unread` has that turn, and it waits as an answer, a failure, or a turn that Puffin itself cut off. The engine also takes it away when the user decided about what that turn left behind (`isSettled`). `putLater({ all, until })` puts things away until a time, or brings them back with `until: null`; one with another version is back at once. The window is in `src/ui/inbox`: `inbox.ts` has what is shown and what the user does with it, `places.ts` where things stand, `Card.tsx` the cards. The cards are those of the chat; `useAnswering` tells them where they are, and `give` runs the same request and then shows the next one. A key is a `data-letter` on its button, and only counts while the focus is on the card or on the row that is shown. A click or key that was meant for what stood there before does nothing (`early.ts`): not in the first moment, and not as a part of a double click that began before. This also holds for each card in a chat that asks something; what only goes to another one, and the bar, have `data-steps`. What is typed at an answer is the draft of its chat. `data-opens` is on the button that Enter in the list goes to: only on one that opens something, never on one that answers or sends. `inboxOf` takes the ids of the lines that were there, so that a line stays one until one thing is left in it. A plugin that comes with Puffin tells what waits with `waits()` in its engine half, and offers more answers with `waitAnswers` in its window half.
- **A new chat** is only a draft in the window until `startChat` sends its first message.
- **A message while the agent works** goes to `chat.waiting`; show it as waiting. `takeBackMessage` returns its text, for the draft. When the agent gets it, it leaves the list and becomes an item. After a stopped or failed turn it stays, and `sendWaiting`, a new message or Continue sends it.
- **Use:** `turn.usage` has tokens and dollars. Dollars are an estimate, or null when no price is known. It is what this turn itself used, also after a restart, so a chat used the sum of its turns. After a hard kill in the middle of a turn, `claude` never says the price of that turn: it keeps its tokens and has no dollars. Turns from before protocol version 7 can hold the running total of the whole chat instead, which cannot be told apart with certainty, so they stay as they are.
- **Models:** `turn.models` names the models that worked in the turn, helper agents included. It can differ from the chosen one: with Haiku chosen, Claude Code itself plans with Sonnet. `turn.chosenModel` has the chosen one under the same name, also when “Default” was chosen. Show the others only. The fake agent does the same: Fake Small plans with Fake Large.
- **Removing a chat:** `removeChat` at once, then offer Undo with `restoreChat`. That works for at least a day. When a copy has something `kept`, name it and ask first; `keepBranches` makes branches of it in the user's own repository, under another name when that one is taken.
- **Removing a project:** ask `lookAtProject` first. Empty `goesOn` means `removeProject` at once; otherwise show its sentences, and say "Stop them and remove" when `stops` is true. Agents, programs and tests of its chats stop, plugins turn off what they do for it, and its folder, branches and files stay as they are. `restoreProject`, or `addProject` with the same folder, brings it back for 14 days with the chats that went with it: agents have Continue, schedules and watches stay off. After that it is forgotten, with what was allowed in repositories that nothing else uses; a repository of another project keeps its settings, trust and copies. Files in drafts of its chats have to be in `keepFiles` until then.
- **A plugin that does something for a project** says so in `inProject(projectId)`, in sentences for that question such as "1 schedule is on. It stops.", and hears `onProject(projectId, 'removed' | 'restored')`. After `restored` nothing may start by itself.
- **No checkpoints:** `repository.noCheckpoints` says why, for example because the folder has no git.
- **Streaming:** text grows about 25 times a second. The text being written is the last item of a turn that is `working`.
- **After a turn** that is `stopped` or `failed`, offer Continue (`continueChat`). `turn.problem` says why it failed.
- **Repositories:** a project has a list of them, `project.repositories`, and a chat has its own, `chat.repositories`. `repositoriesOf(state, projectOrChat)` gives the records. The first is where the agent starts, and the order is the one in which they are pushed. `access` is `change` or `read`. With one repository, show nothing of this. `openRepository({ folder })` makes a folder known, and `updateProject({ projectId, repositories })` or `updateChat({ chatId, repositories })` takes the whole new list. `startChat` takes `repositories` for another mix than the project has. A refusal names the one that cannot stand beside the others. `project.notes` is the text on how they fit together. All three agents work in several. Antigravity refuses a chat in which one of them has the sandbox on.
- **The agent asks for a repository** with an item of kind `repository`. Show the folder, the agent's `note`, the `access` it wants, and when `trustedAt` is null also what the folder brings. `answerRepository` takes `{ access, forProject, trusts }`, where `trusts` is the `brings` on screen or null when it was trusted; `answer: null` is a no.
- **Copies:** `chat.repositories[].worktree` has the branch, the target and how many of the user's changes are not in it (`uncommitted`), and what git leaves out of it, such as `.env` and `node_modules/` (`missing`); say both once, and offer `repository.copies` and `repository.setup` for the next chat. It is null until the first turn made it. When `chat.worksInFolder` is true the agent works in the user's folder: a chat from before, or a folder without git. Then a result has the state `shown`, without Accept, Throw away and Rewind.
- **Result:** one item for all repositories, `result.repositories`, each with `files`, `tests` and what Accept leaves out (`gaps`). One that did not change is not there. `testsOf(result)` sums up the tests. Lines come from `loadDiff({ ...ids, repositoryId, path })`. An `open` one has `acceptResult` and `throwAwayResult`. When Accept was refused, `problem` says why and stays with the result until Accept works or a newer result comes; after `conflict` or `outdated`, offer `solveConflict`; with `clashes`, also `lookAgain`, for when the user solved them in the copy; when nothing clashes no turn starts, and the same result shows the work on the branch as it is now. `resultStatus(result)` has the title and icon for each of these. In the state `partly-accepted`, `problem` says why and `accepted` which ones have it; `acceptResult` tries the rest again. `canBringBack` tells whether `bringBackResult` is possible.
- **After an Accept:** say it when `accepted.isElsewhere` is true (the user's folder is not on that branch, so their files did not change), and name what is in `accepted.saved` with its `place`: a version that the user saved while Puffin replaced the file. That list can come two seconds later, and the file is there for 14 days on which Puffin runs.
- **What is kept:** `request('listKept', {})` gives everything that Puffin took away or replaced, newest first: what (`kind`), of which chat, from where, when, how long still (`daysLeft`), and `place`. Say “for 13 more days that you use Puffin” and no date: days on which Puffin is off do not count. `until` is the earliest moment, for sorting; null for both means that it stays. `window.puffin.showInFinder(place)` opens it, and `deleteKept({ ids })` deletes for good, so ask first. While `state.lowRoom` is set, the disk is nearly full and a part of it is this: say it and offer the list. Nothing is emptied early by itself.
- **The rest of a partly accepted result** goes where the first part went. With an `accepted` that has `isNewBranch`, send that `branch` as `newBranch`; otherwise send none. Anything else is refused (`invalid`) and says where the rest goes. So do not offer a new branch there.
- **A new branch** gets the name that the user chose, or is refused (`invalid`): when the name is taken, also in other capitals or with é written the other way, and when git reads it as something else, such as `head`, `heads/main` or the name of a tag. Undoing takes only a branch away that Puffin made, which it knows by its line in the reflog.
- **An Accept that is half done** is only finished as it was asked for: with another branch or other commit messages it is refused (`cannot-accept`) and says how it was asked then. The messages in the result are those of its commits again.
- **After Bring back or undoing a rewind:** the answer has `saved`: files in the copy that someone changed by hand since, each with the `place` of that version. Name them when there are any.
- **Before removing a chat:** `worktree.kept` names what the agent committed on other branches (`name`, such as `feature`, `tag v2` or `stash`) and where it stays (`ref`). `worktree.identity` is not for the window.
- **Commit message:** `result.repositories[].message` has the proposal, a first line and sometimes more below an empty line. Let the user change it, and give only what they changed: `acceptResult({ ...ids, messages: [{ repositoryId, message }] })`. An empty one is refused. It stays with the result, also when Accept is refused.
- **Rewind:** `rewind({ chatId, turnId })` takes that turn and later ones away in all copies, and returns the text for the draft. While `chat.rewoundAt` is set, `undoRewind` brings them back. What someone changed by hand in the copy before a rewind is kept in `listKept` too. After a rewind, its undo and Bring back, Puffin looks at the copies again, so the card has what the copy has. When that look fails, what you asked is done all the same and the card says that it is not whole; without a card the chat says so. The same when Puffin could not put the files in the copy: the card has the problem `outdated`, and the next message, the button or the next start does it first.
- **A card "tests-fail" with `asksFor`:** the tests of a watch asked for these files, folders or ports (`localhost:5432`), which are closed. Offer to open each, none chosen beforehand, and say that the agent can read them too. `text` says which of them were really refused, which only the tests name, and which program listens on a port. Give what the user chose as `open` in `answerWatch`; it can refuse one, with a reason.
- **Limit:** `chat.limit` in dollars. `usedBy(chatState)` is what the chat used, with the turn that is going on. A `limit` item waits for `answerLimit`: another limit, `none` to go on without one, or null to stop. `updateChat({ chatId, limit })` changes it at any time, also while the agent works.
- **What agents can do:** `agent.takesMessages` is false when a message waits for the end of the turn. `agent.warnings` are for the user to read once.
- **Notifications of the system:** `src/ui/shell/news.ts` decides what one says and when it is over, `notices.ts` beside it follows the window, and the app only shows it (`window.puffin.notify`). A plugin adds its own with `news` of its window half. With `PUFFIN_HIDDEN=1` nothing is shown. macOS shows them only for a signed app; without a certificate, as with `npm start`, the app is called Electron in System Settings, and macOS may refuse.
- **Folder dialog:** `window.puffin.chooseFolder()`, then `request('addProject', { folder })`.
- **Trust:** while `repository.trustedAt` is null nothing runs in the folder, and starting or continuing a chat is refused with `not-trusted`. Ask one question that names what is in `repository.brings`, then `request('trustRepository', { repositoryId, brings })` with the same list. `folder-changed` means the list is new: show it and ask again. `trustedAt` can become null again, when the project's Claude settings changed. A message that is refused for this was not sent, so keep it in the draft.
- **Answers** name `chatId`, `turnId` and `itemId`, taken from the item.
- **Approvals:** always show all of `detail`. `note` is what the agent says about it; show it as the agent's words. Steps have a `note` too.
- **Modes:** `agent.modes` has the names and descriptions, from careful to free; `kind` tells which icon or warning fits. `chat.modeId` is the mode now. Change it with `updateChat({ chatId, modeId })`, also during a turn; the agent can change it too. A question that is already open stays. `model.withoutModes` lists the modes a model does not have, each with the reason: show those, switched off. Pass `modeId` to `startChat`, or leave it out for `agent.defaultModeId`, which the user picks in Settings (`setDefaultMode`). Choosing a model without the chat's mode puts the chat in the most careful mode that the model has.
- **Plan:** in a mode of kind `plan` the agent ends with a `plan` item. Show its Markdown, a button for each mode that is not of kind `plan` and that the model has, and a field for what should differ. `answerPlan` with a `modeId` starts the work; with `modeId: null` and `text` the agent changes the plan.
- **Sandbox:** `repository.sandbox` is off at first. `updateRepository({ repositoryId, sandbox })` switches it from the next turn on. Questions about network addresses only come with it on.
- **What a folder brings:** `repository.brings` starts with its MCP servers (`mcp-server`) and allow rules (`allow-rule`). Name those first in the trust question.
- **Network addresses:** an approval with an `address` has three answers: no, yes for this turn, and yes for this project (`forProject: true`). Show all of `reason`, which says what each means. `repository.addresses` lists the kept ones; show them with the project, each with a button that calls `forgetAddress`. The fake agent asks for one with the word `network`.
- **Always allow:** an approval with an `always` has the same third answer, `forProject: true`. `always` says in words exactly what is allowed from then on; show it with the button. It is null when Puffin has its own reason to ask, as for a push, and for what no checkpoint can bring back. `repository.allowed` lists the kept ones; show them with the project, each with a button that calls `forgetAllowed`. It counts at once; taking it back counts from the next turn on. The rules are the ones that `claude` offers in a terminal, kept in Puffin's own data. A rule with words after it, such as `npm test *`, does not cover a second command joined to it, a substitution, or writing to a file outside the project: those still ask. The fake agent offers one with the word `approval`.
- **To Auto:** an approval with `canGoToAuto` has one more answer in its chat: `allowed: true, toAuto: true` says yes to this one and puts the chat in Auto. The agent changes first; when it cannot, nothing is answered. Puffin only offers it when the agent itself would judge this in Auto, so never for a push, a post or an address, for a worker, a scheduled run or a watch, in Plan, with a model that has no Auto, or with an agent that takes a mode only between two turns. Afterwards the item has `wentToAuto`. Do not offer it outside the chat, where nobody sees what the rest is about.
- **Helper agents:** a step or approval with a `helper` comes from that helper agent. Show its name. The step “Ask the helper agent …” that started it has the task in `detail` and the answer in `output`. The fake agent shows one with the word `helper`.
- **A folder that is gone** makes the turn fail with `folder-missing`. After Continue the agent gets the same message.
- **Checkpoint gaps:** `turn.checkpointGaps` lists what a checkpoint may not hold.
- **A failed checkpoint** is an approval, “Go on without a checkpoint”. After a no the turn fails, and Continue tries again with the same message.
- **Hidden characters** in approvals and steps arrive as `⟨U+202E⟩`. Show them as they are; the window marks them.
- **The connection** restores itself. Requests made without one fail with code `offline`.
- **Files with a message:** get a path from `window.puffin.chooseFiles()`, or from `pathOf(file)` for what was dropped or pasted, and give it to `addFile` as `{ from }`. Without a path, such as a picture copied from a page, give `{ name, data }`. A refusal is a sentence for the user. For a video, give the `video` that comes back to `window.puffin.stillsOf`, and that to `addStills`, before the message goes. Then send their ids as `files` with `startChat` or `sendMessage`; the text can be empty.
  - **On their way:** the window remembers which files are being added and for which drafts the user chose Send (`coming` and `leaving` in `src/ui/chat/files.ts`). A closed tab does not stop such a message. After a start the files are added again, and the message stays in its box and says that it did not go.
  - **Drafts:** send `keepFiles` with `{ windowId, fileIds }`: an id that the window makes once and keeps, and the files in all its drafts. Do that at every connection, whenever that changes, also when there are none any more, and once a day. It replaces only what the same window sent. What a window did not send again for 30 days counts no more. Only time that the engine works counts, so nothing goes while Puffin is closed. Without it a file in a draft goes after two days. When the user takes a file out, also from a message that they took back, call `removeFile`.
  - **To show them:** `loadFile`, small or with `isLarge`. Draw only its `picture`, never the file itself: an SVG or HTML page is of kind `file` and has none.
  - **A click on a file:** `window.puffin.previewFile(fileId)`. The system shows it, as with the space bar in the Finder. False means that the file is gone. For “Show in Finder”, give the `path` of `loadFile` to `showInFinder`.
  - `about` of a file in a message says what the agent gets of it when that is less than all, such as twelve pictures of a video. Show it as it is.
  - `takeBackMessage` and `rewind` return the files with the text. Put them in the draft; the same ids can be sent again in that chat.
- **An engine that hangs:** `state.problem.code` is `engine-hangs` while `connection` stays as it was. Offer `window.puffin.restartEngine()`. The problem goes when the engine answers again.
- **A damaged database:** `state.problem.code` is `data-damaged`, and the app waits. Offer `window.puffin.startFresh()`, and show what it returns: how many chats were saved, whether that was all, and where the damaged file is. That stays in the title bar until the user closes it (`kept` in `shell/state.ts`).
- **Never lost, never twice:** give `startChat` and `sendMessage` a `messageId`, a new one for each message. After `offline` nobody knows whether it arrived, so send it again with the same id. The engine carries out one id once, also after a restart. `chat/sending.ts` does this for messages.

## Plugins

[tools.md](tools.md) has the design. `state.plugins` lists them; draw nothing of one that is not `isOn`. Before turning one off, say what is in `running`.

- **Ask:** `request('callPlugin', { pluginId, name, params })` gives `{ value }`. Names and shapes are in `src/plugins/<id>/contract.ts`.
- **Follow:** `request('watchPlugin', { watchId, pluginId, topic, params })` with an id of your own. The values come as events of type `plugin` with that id, the first one often before the reply. Stop with `unwatchPlugin`. After a lost connection, follow again with a new id; the first value is complete. When a topic cannot go on, an event `plugin-ended` with that id says why.
- **`src/plugin-api/window.ts`** has the types for the window half and for the link that hides these three requests.
- **Themes** are data in the manifest of a plugin: `state.plugins` with `manifest.theme`, of those that are on. All shapes and the functions to CSS are in `src/protocol/look.ts`:
  - `sizesCss(theme)` gives the tokens that are no colours; what is left out stays as in the standard theme. `shapes` go through `theme/shapes.ts` (degrees to radians).
  - A theme with `light` or `dark`, each a `background` and an `accent`: `coloursOf` in `src/ui/theme/colour.ts` makes the whole palette of those two, pale or deep as the mode is. A colour that the user chooses takes the place of the accent.
  - A theme with `colours` of its own: put those of the mode over what comes from the two colours or the seed, and pass the whole palette through `readable`. It moves the texts that could not be read, also for who asks the system for more contrast. A palette from a seed alone needs nothing.
  - `partsCss(theme)` gives one style sheet. The window matches the names (`BOXES` and `LEAVES`) to its own classes in `src/ui/theme/parts.ts`, so that nothing has to be marked in the screens; `OWN` there is what no rule reaches: approvals and trust, the window with rights, the review before something is sent, and the card of Accept. Who changes the class of such a part changes it there too. Approvals, commands and changes in code never use a font from `theme.fonts`, nor icons from `theme.paths`.
  - Ledger is `src/plugins/ledger/plugin.json`, and is in `state.plugins` like any other.
- **The checker** of a folder is `readPlugin` in `src/engine/plugin-folder.ts`. It returns what it read, so what is installed is what was checked.
- **Plugins from outside** have `outside` in `state.plugins`; what comes with Puffin has `null` there.
  - **Look:** `lookAtPlugin` with a folder or an address, or `lookForUpdate`, gives a `proposal`. `findings` say what is wrong, by place. With `isSame` there is nothing to do; without `mayInstall` there is no button. With `needsYes` show the window with rights, and otherwise one click will do.
  - **The window with rights:** `rightsOf(manifest, before)` gives the lines in their order, with `isMarked` (apart, on top) and `isNew`; `addsOf(manifest, before)` what it brings to the app. Always show `origin` too. The yes is `installPlugin` with the id of the proposal; it counts for half an hour, and is refused when the plugin changed meanwhile. The engine works out with the same functions whether something is new.
  - **After it:** `outside.versions` (the one in use first) go to `usePluginVersion`. When that gives a `proposal`, that version may do more than the one in use and nothing changed yet: show the window with rights, and `installPlugin` goes there with its old data. `outside.problem` says why it does not run. `outside.removed` has the days that `undoRemovePlugin` still works; `removePlugin` with `isForGood` ends it now, and only then another place can bring the same id.
  - **Played:** with the fake agent, `https://example.com/app-size` has 1.0, then 1.1 that wants nothing more, then 2.0 that does; `/moss` is a theme with a font of its own, `/broken` is refused, `/private` wants a sign-in, `/slow` takes a while. Folders are real there. For a `problem`, change a file in `plugins/<id>/<hash>` in the data folder and start again.
  - **Fonts:** `loadPluginFont({ pluginId, hash, file })` gives a .woff2 of `theme.fonts` in base64, of `outside.hash` or of a `proposal.hash` that is being looked at.
  - **Where a panel goes:** `manifest` says it: `panel` of a category or tab, `opens` of a command, `replaces`, `blocks`. Give `open` for a block its `text`. `manifest.settings` are fields to draw: `fieldValues(manifest.settings, outside.settings)` is what counts now, and `setPluginField` changes one. `manifest.layout` counts with the look that the user chose.
  - **Panels:** `window.puffin.panel(method, params)` and `onPanel`, as with the browser: `src/protocol/panels.ts` has all of it. `open` gives one that is not in view until `place`. Tell it `keys` again after a reload, and call `focus` only for a key of the user. Say with `open` in which project and chat it is: all that it can ask is about those. After `ended` it is gone: say the `problem` in its place, with Reload. `draft` is text for the reply box: add it and show whose it is. `notice` is a notification, with the name of the plugin in front. `copied` is shown already (`src/ui/shell/follow.ts`), and `look` is sent already, at the start and at every change (`src/ui/theme/panels.ts`).
  - **The kit** (`src/app/panels/kit`) is served to each panel as `puffin/kit.css`, `puffin/kit.js` and `puffin/fonts/…`, so a plugin can't have a folder `puffin/` itself. The played plugin App size (`src/plugins/app-size`) is an example.
  - **In the window** (`src/ui/plugins/outside`): `half.tsx` makes the window half of such a plugin from its manifest, so the rail, tabs, palette and pane keys do not know the difference. `Panel.tsx` draws the bar with its name and opens the panel once it is in view; `panels.ts` hears what panels say. `stand-ins.ts` has which screens the user gave to a plugin, `src/ui/theme/arrangement.ts` where things are, and `src/ui/plugins/stage.ts` puts a native view in its place, for the browser too. `slots.tsx` draws the badges, and the lines with the name of the plugin in front. An icon that it does not know, or with which Puffin says how something went (`src/ui/icons/named.ts`), becomes the piece of a puzzle, and `on-screen.ts` tells the engine which projects can be seen: those of the chats in view, and the one of the sidebar.
  - **Code without a screen:** send `showPlugins({ projectIds })` with the projects that are on the screen, at every change and after a new connection. There the code of plugins with `slots` runs. `outside.shown` is what they show: a badge on the category of `manifest.slots`, a line at the reply box (of one chat, or of all in the project when `chatId` is null), or a line on the result of a chat. Draw the name of the plugin beside a line; a click opens the tab in `opens`. The values go away when the code stops.
  - **Commands with `runs`:** `runPluginCommand` with the project and chat in view. The error is for the user.
  - **Words for agents:** `addsOf` gives `words` with a tool, skill or prompt: all that agents will read. Show them as plain text, never drawn as Markdown, and let “Add” wait until each was opened. `manifest.agent.prompts` of plugins that are on belong beside the prompts of the user, with the name of the plugin. To try: `https://example.com/garden-notes`, and with the fake agent `plugin: garden_notes_add {"text":"Roses"}` or `plugin: ?`.
  - **Plugin Studio:** `startStudio({ name, from })` gives a project with `project.studio`, the id of the plugin that is made in it. Start a chat there as in any project. For “Review and install”: `lookAtStudio({ chatId })` gives a proposal of what is in the copy of the chat. Show it like any other; an error in `findings` can go to the agent as a message. After the yes: `acceptResult` as always, when there is something to accept, and then `installPlugin`. A new version of it is a proposal of the same kind. With `from`, a plugin that others made is not trusted yet: the window for trust comes, as with any folder. The preview: `watchPlugin` with the plugin `STUDIO`, the topic "preview" and `{ chatId }` gives a `StudioPreview` at each saved change. Open its panels with that `pluginId` and `hash` like any other; when a new `hash` comes, open the new panel unseen, `place` it once it is there, and close the old one. Say `findings` beside it. Its theme is `manifest.theme`, with fonts from `loadPluginFont`. With the fake agent: `studio: try {"do":"open","file":"main.html"}`, `studio: check` and `studio: docs {"topic":"calls","name":"git.log"}`.
  - **The Studio in the window** (`src/ui/studio`): `studio.ts` knows which projects are of the Studio, their chats and their preview; `PreviewTab.tsx` is the tab beside the chat. `LivePanel.tsx` opens a new version behind the one in view and changes them 400 ms after it is there, because a panel does not say when it has drawn. `ThemeSample.tsx` draws pieces of Puffin in the theme that is made: `sampleRules` gives its rules under a scope of their own, and the rules of the window stop at `.themesample`. `review.ts` does Accept first and then the installation. A project of the Studio is left out of the lists for ordinary work (`ownProjects` in `src/ui/lib/places.ts`).
  - **A panel in the other mode:** the request `dress({ panelId, isOther })` shows one panel in dark when the window is light, and the other way round. Only the preview uses it.
  - **A change `plugin-notice`** is a notification of that code: show it once, with the name of the plugin in front, like `notice` of a panel.
- **Items** of the kinds `pull-request`, `review` and `watch` wait for the user after a turn, in the Inbox too. They are answered with calls of the plugin `git`. The cards are in `src/ui/plugins/git/Cards.tsx` and `WatchCards.tsx`.
- **An item `round`** shows one round of a watch: what came in, changed, was pushed and answered. It waits for nobody, and grows until it is "done" or "stopped".
- **Before switching a watch on**, show `means` and `notWith` of the topic `watches`.
- **All pull requests:** the topic `allPulls` of the plugin `git` has everything for the list, the settings and the tab of one: `pulls` of all projects, `places` (one per repository, with its settings and what is wrong there), `forAll` and `isPaused`. `src/plugins/git/pull-status.ts` has who has the ball (`ballOf`) and the words (`inWords`); use those, so that the list, the tab and the chat say the same. The title and names in a pull request are words of others: never a title, label or button.
- **What Puffin may approve:** the topic `trial` of the plugin `git`, for one repository, has the rules, who counts, the three numbers and each pull request that an agent read. `setRules` changes a rule, and all of it is counted again at once. `TriedPull.is` says how it went, `stops` has the rules that do not hold with the most telling first, and `neverPath` is what “Never approve this folder” adds to `paths`. A row in `allPulls` has `stops` too. `why` is a sentence of Puffin. `about` is a path or an account that others gave its name, so show it as a quotation. Nothing is approved yet, whatever is chosen: `approve` of `setPulls` is “try” or “never”.
  - **Settings:** `setPulls` for a repository, `setPullsForAll`, and `setPull` for one of the user's own, which also takes the `agent` for its rounds (`own.agent` says it; null is that of its chat). Before "by-itself" and "post", ask the yes in `YES`, with `{project}` and `{login}` filled in; `login` is in `places`. Everything is off until `setPulls({ isOn: true })`.
  - **Pause:** `pausePulls`. What the user does by hand goes on working: `reply`, `solve`, `postReview`, `openPulls`.
  - **Threads:** `can` in a thread of the call `read` says which of Reply, Mark as solved and Open it again work. `reply` wants a `sendId`: make one when the user begins to write, and keep it with the text until the reply is there. The same id is never sent twice, also after a crash. `isByAgent` is for "written by the agent". Read again after either.
  - **Status "before"** is answered with `takeBefore`. For "asks-review", "changed-often" and "reviewed" there is `reviewPull`: look now, or again.
  - **Where it opens:** `chat` is the chat that made it, or that has the review, with the card that waits in it. `workId` is the closed chat of a round. Chats with `forPull` are not for the list of chats. The line above the reply box of a chat comes from here too: a pull request whose `chat.chatId` is that chat.
  - **Cards:** a `watch` item with the new `why`: "ready" shows the round of `roundId` (its files, tests and `answers`) and is answered with `answerWatch`: `goOn` with `answers` as the user left them sends it, `text` lets the agent work again. "left" has their last words in `comments` and those of the agent in `note`, and wants `how`: "as-asked", "keep" or "myself". "check" has the check in `checks`. **`goOn: false` on any card** leaves only that point to the user: the agent goes on with later reviews, and the point comes back only when something changes in it (someone writes in the thread or edits the comment; a check first passes, or fails only here). For "stranger" it means that this person does not count, and nobody asks again. So no card stops the whole pull request: that is `setPull` with "nothing". Only a card in a chat with `byItself`, of a watch that was begun by itself, still ends that watch. A `round` can be "ready", and has `mostRounds`, `workId` and `checks`. While it is "working" or "sending", `holdsChat` says that what the user writes in this chat waits for it; show with that message why it takes longer: `problem` (it tries again by itself), or `isPaused`.
  - **In the window** (`src/ui/plugins/git`): `all-pulls.ts` has the topic and the calls, `AllPulls.tsx` the list, `PullPart.tsx` the part of one, `AgentChips.tsx` the choice of an agent, for one and for all reviews, `ThreadReply.tsx` the answers, and `PullSettings.tsx` the page in Settings. The topic is followed only while something of it is in view, because GitHub is asked for it. Words of others go through `components/Theirs.tsx`.
  - **`postReview`** with "approve" is refused with "outdated" when there is a newer commit than `commit` of the item. The agent looks again by itself then.
- **A schedule** starts ordinary chats, with `chat.schedule` (its id and name). `src/plugins/schedules/contract.ts` has all that the window needs: how a run goes is the status of its chat, `needsUser` is the mark, and `FULL_ACCESS` is the sentence before that mode. A notification opens a chat or a tab of a plugin (`Notice.opens`). `window.puffin.opensAtLogin()` is null when Puffin cannot open by itself; then do not offer it.
- **The browser** is in the app and not in the engine: `window.puffin.browse(method, params)` and `onBrowser`, with all shapes in `src/protocol/browser.ts`. A page is a native view on top of everything, so say with `place` where it goes (and its `radius`, for round corners), again after each change of size or zoom, and `null` when something floats there; `still` gives a picture for that time. After a reload of the window all are hidden: ask for `pages`. `opened` wants a tab beside the page in `from`. Show `refused` with its button (`allow`), `dialog` (`answer`), and `problem` in the place of the page. A native page keeps the keyboard to itself: say with `keys` which keys are of the window (with `code` for one with Option, which makes another character on a Mac; at the start, after a reload, and when the user changes them), and it gets the event `key` and the keyboard for them. `focused` says that the user clicked in a page, so its pane has the focus. Close the pages of a chat that is removed. The app itself takes them off the window at once, and all pages when the plugin is turned off. What it kept of a project that is gone goes by itself.
- **An agent in the browser** uses the page of its chat, or opens one: `opened` with `from: null`, which wants a tab beside the chat without the focus. `page.agent` is `uses` while it has the page (show who, with **Take over**, the request `takeOver`, and **Stop**, which stops the turn), `taken` when the user does (show **Give back**: the request `giveBack`), and `null` otherwise. A click or key in the page takes it over by itself, and so do `go`, `step` and `allow`. Its steps have the action `web` and a small `picture`, an id for the request `loadPicture`, also when they failed. Its questions are ordinary approvals. **A script** in the page (`Run a script in the page`) has its code in `detail` of the step, with several lines, and the answer in `output`; when it asks, the approval has the code in `detail` too. Show both as code. The call `sites` of the plugin `browser` gives what a project always allows, and `forgetSite` takes one back.
- **Point** in the browser: `point` with `isOn: true`; `isPointing` of the page goes off by itself when the user chose, ended it with Escape or went elsewhere. The event `pointed` brings `still` and `box` (freeze the page to them and draw the outline), `pointed`, and `written`, where the page says it is written. Give `written.file` to the call `whereIs` of the plugin `browser`, with the chat that it goes to, or `null` for a new chat. What that finds is `pointed.source`, with the line of `written`; otherwise leave it `null`. Send `pointed` with `startChat` or `sendMessage`; it comes back with `takeBackMessage` and stays on the item of the message, to show in a fold. The agent gets it without the picture. What comes from the engine has an id in place of the picture: `loadPicture` gives it, and it can be sent again as it is. In the played browser a button is chosen after a moment: an address with `plain` in it has no component or source, and with `slow` it keeps pointing.
- **A turn with `startedBy: 'watch'`** begins with what others wrote on GitHub, and not with a message of the user. A text item with a `source` is about that issue or pull request.

With the fake agent these play in memory, and nothing is sent:

| Do | Shows |
| --- | --- |
| Write a file with “somebody else” in it | It changes on the disk a moment later |
| Save a file with “all at once” in it | A refusal, as of a file with mixed line ends in which too much changed |
| Save a file with “half a character” in it | A refusal, as when the file would not read back as the text in the editor |
| `serve`, `flood`, `exit` in a terminal | A program that goes on, 3 MB of output, the end |
| Commit with “hook” in the message | A hook that says no |
| Fetch, then pull | Both sides have new commits |
| Switch branch while `src/plants.ts` is changed | A refusal |
| Accept with `newBranch`, then `draftPulls` | A pull request to open. With `halfway` in the chat's title and two repositories, the second fails once |
| `startReview` of 38 | A review to post |
| `watch` 41, 42, 43, 44 | One that goes well until it is merged; one where the agent disagrees; one with a comment of a stranger; one whose tests ask for something that is closed |
| The topic `allPulls`, then `setPulls` with `isOn` | Every status once. Before it is on: what waits for you without agents. 43 has comments from before, 39 a review that found nothing |
| `watch` 46, 47, 48 | A round that is ready to send; one point left after three rounds; a check that fails without the change too |
| `reviewPull`, `reply` and `solve` | A review that is there after half a second; a reply and a solved thread in the next `read` |
| A file `github-offline` or `github-limit` in the data folder | No connection, or no more questions for 40 minutes, with the list as it was |
| A file `github-signed-out` in the data folder | Nobody is signed in to GitHub |
| Pull request 45 | Threads: with replies, solved, and with more than is shown |
| A file `github-replied` in the data folder | The first thread of each pull request has one reply more |
| A schedule, and milliseconds in the file that `PUFFIN_FAKE_CLOCK` names | The clock is that far ahead. A jump counts as sleep, so what is due starts after half a minute more. The runs are chats with the fake agent, so its words work (`approval`, `error`, `question`) |
| Open a page in the browser whose address has `slow`, `alert`, `confirm`, `leave`, `offline`, `crash`, `hang`, `private`, `certificate`, `download`, `new-tab` or `sign-in` in it | That state. With `private-download` two things are refused at once: draw `refused` and all of `alsoRefused`, and `dismiss` each with its `refusedId`. Nothing is drawn: `still` has a picture to show in its place. Port 3000 is your folder, 5432 a database, and nothing else listens |
| A message with `browser` in it, or with lines such as `browser: open {"address":"localhost:3000/garden"}` and `browser: click {"number":1}` | The agent uses the browser, with the real questions. With `take` in the address, the user takes the page over at its first click |

With the real agents files, search, terminal, git and GitHub are real, watching too. `agent.subscription` and `agentCommands` are real with them.

**The real browser in a test.** `PUFFIN_BROWSER=real` gives it beside the fake agent. `tests/app/browser.spec.ts` attacks it from a hidden window with the two servers of `tests/browser-servers.ts`, which play your own server and the internet on this computer. `tests/app/agent-debug.spec.ts` has what an agent sees of how a page works, and its scripts; there the played plugin counts the port in `PUFFIN_TEST_OWN` as your folder. By hand: `node tests/browser-servers.ts` starts both, says how to start Puffin with them, and prints who comes. The names in its file count only in a hidden Puffin that runs from the source (`PUFFIN_TEST_NAMES`).

**A new engine half** gets all of the engine through `Host` in `src/plugin-api/engine.ts`. What changes a repository of the user goes through `host.inTurn`, or an Accept could come in between. What replaces files there goes through `host.moves`, what takes one away through `host.takeAway`. `host.git` starts no program that a repository names; only what the user asks for in the Git view runs their own git, with hooks (`src/plugins/git/own.ts`). `tests/host.test.ts` has a plugin for tests with real repositories. A plugin can give the agent of a chat tools (`tools`), but only ones that propose: their names begin with `propose_`, and they send nothing. Only the plugin `browser` has others (`browser_`). It asks by itself with `turn.approve`, so the agents let these through without a question of their own, and a watch does not get them.

**A chat that Puffin runs by itself** (`Chat.byItself`, opened with `host.chats.open(…, { alone })`) works on texts of others while nobody looks. The engine turns the sandbox on, refuses everything that would ask, and lets the user only read and stop it. `host.chats.goOn` begins a turn, on a commit when you give one; `work` gives what it made as a commit; `runTests` runs the tests as closed as the agent. What both see is in `src/engine/private.ts`: nothing of the user but what programs need and what `openFor` opened. `host.remote` looks at, fetches and pushes one branch, always with the commit that has to be there still. An adapter says with `worksAlone` that it can hold to `TurnInput.isAlone`; without that the engine does not start such a chat with it. `tests/real/alone.spec.ts` shows with the real programs what they cannot reach then.

**The ports of the closed sandbox** (`openPorts` in `run-command.ts`) stay a list of each free port, about 16,000. macOS reads it in quadratic time: 4.1 s for all, 1 s for half, and the form of the rules changes nothing. The short form, all of this computer except the taken ports, leaks: measured on macOS 27 with 150 taken ports, 76 to 150 of them could be reached in each of its forms, and none with the list. It is not made ready during the turn either, because a program of the user that starts to listen meanwhile would be open to the tests.

## Claude Code

`src/engine/agents/claude.ts` runs the `claude` you installed, through the Agent SDK. Nothing else imports the SDK, and `overrides` in `package.json` keeps npm from downloading the SDK's own copy of `claude`. Each turn is one process that resumes the session. Tested with Claude Code 2.1.358 and SDK 0.3.358; it needs 2.1.327 or later. After a rewind it goes on in a fork at the last message that still counts. The cost is asked after each step, with a function of the SDK that is still marked as experimental, so that a limit stops a turn halfway; without it the limit counts from the end of the turn.

**Sign-in** happens in `claude` itself. Puffin only asks it whether somebody is signed in, and passes the environment of your shell on, as a terminal does. While something is wrong it looks again every five seconds. A no stops nobody, because `claude` can say it wrongly, also for a minute on end: the agent stays as it was, and after three in a row a quiet line says what `claude` says. Only a turn that fails on it counts. What starts by itself, such as a watch, does wait for a yes (`chats.signedOut` for a plugin), or it would fail all night. When the agent did nothing yet, Puffin tries that turn twice more, three seconds apart, and then the chat says what to do. The same goes for the other agents. The log has when `claude` began to say no, and when it stopped.

**The environment** of the agent is that of your terminal, with your GitHub tokens and SSH agent, because signing in, projects and `gh` need it. With the sandbox on, those two are taken out. Puffin's own git commands get only a few variables, such as `PATH` and `HOME`.

**Modes.** `MODES` in `src/engine/agents/agent.ts` has the names and texts; `CLAUDE_MODES` in `claude.ts` has the name that `claude` uses for each. A change during a turn goes through `setPermissionMode`, and the chat only gets the mode when `claude` took it. Auto is missing for a model when `claude` says so, or when you turned it off in your settings. `claude` can end a plan, and then goes on in the mode that you chose. In Plan nothing is judged by a model (`useAutoModeDuringPlan` is off), so a command that could change something asks. The agent cannot go to Plan by itself.

**When the check of Auto gives no answer** (`src/engine/agents/auto-check.ts`). When it is not available at all, `claude` asks instead (`askWhenAutoModeCannotCheck`), and that is an ordinary approval with the line that Auto could not check it. After three in one turn Puffin refuses the others, tells the agent why, and says once in the chat that the check does not answer. The option is off where nobody answers (`nobodyAnswers`): turns alone, workers and runs of a schedule. When the check fails or times out, `claude` always refuses by itself, whatever the option says; its result then has `is_error`, although the turn ended well.

**What `claude` decides and what Puffin adds.** Without the sandbox, `claude` decides by its mode and your rules. `Guard` in `claude.ts` adds a question before a push, a post, and a change of a script that a hook starts, also when a rule allows it. In Full access it adds nothing. It always refuses Puffin's own data folder to the read and edit tools.

**Settings.** `claude` does not read settings files itself. Puffin gives it a copy (`src/engine/agents/claude-settings.ts`): yours first, then the project's, exactly as they were when you trusted them.

| | Used | Not used |
| --- | --- | --- |
| Yours | Everything else: rules, hooks, `env`, sign-in, your own `sandbox` when the project's switch is off | The default mode, because the chat has one. The status line. With the project's sandbox on: your own `sandbox`, except what makes it stricter, and extra folders |
| A trusted project's | Rules that allow, ask or deny. Hooks. Language, output style, attribution, which skills are off. From `env` only time limits, token limits, language, time zone and the like (`PROJECT_ENV`) | Its mode, extra folders, sign-in, address, proxy, certificate, helper programs, `PATH`, `NODE_OPTIONS`; the trust question names them. `PreToolUse`, `PermissionRequest` and `PermissionDenied` hooks, because they can answer for you. **A project's hook that blocks something does not work here; use a deny rule** |

**MCP servers.** The ones of your account, of all your projects and of this project alone work as in a terminal, and so do those of plugins you turned on. Puffin reads the ones for all projects from `~/.claude.json` and passes them on; they can hold keys, which are not stored or logged. A trusted project's `.mcp.json` counts from the folder up to the top of the repository, the nearest first. An MCP tool follows the mode of the chat, also one that posts something. A server of a plugin that needs settings you gave that plugin (`user_config`) does not get them.

`CLAUDE.md` of the project, the folders above it and `CLAUDE.local.md` work as in a terminal, with imports. Your own `~/.claude/CLAUDE.md` is added too, but its imports are not followed. Your rules in `~/.claude/rules` are not read. A relative path in the settings of a parent folder counts from the project. Settings that your organisation manages are applied by `claude` itself, and Puffin does not check them.

**Hooks** always run in the project folder, with `CLAUDE_PROJECT_DIR` set to it. In a terminal they run where the agent is at that moment. `src/engine/agents/claude-hooks.ts` reads their commands and finds the files in the project that they start: scripts, links and what they point to, and scripts that are not there yet. Those are looked up at the start of each turn. A git command that has to replace such a script, such as switching to a branch with another version, is stopped there by the sandbox; do that yourself.

**Several repositories.** `claude` starts in the first one and has one set of settings, so Puffin keeps them apart (`Guard`, `claude-rules.ts`, `claude-hooks.ts`):

| Of each repository | How it counts |
| --- | --- |
| Allow rules, and “always allow” | Puffin judges them itself, only for that repository. A command counts when it is certain that all of it runs there, as with `cd ../web && npm test`. Else it is asked |
| Deny and ask rules | For files only in that repository. For commands, web pages and MCP tools in the whole chat, because the strictest wins |
| Hooks | Only after tool calls in that repository, and in its folder. Hooks without a tool, such as at the start, run for each |
| `CLAUDE.md` and `CLAUDE.local.md` | Of the others Puffin adds the ones at their top. Deeper ones are not read by themselves |
| Skills, commands, helper agents | All of them; with the same name the first repository wins |
| MCP servers | All of them, each started in its own folder; one whose name is taken gets the name of its repository behind it |
| Language, output style, attribution, `env`, plugins | Only of the first |
| The sandbox | On for all when one of them wants it. An address is kept for the repository in which the command runs |

A repository that is only read starts no hooks and no servers. Edit tools refuse it, and so does a command in which Puffin can read that it changes something there (`changesIn` in `risks.ts`). In the sandbox a script cannot write there either; without it a script can, but only in the copy, and it stays out of the result. The project's own text and all of this can change between two messages: the system prompt is made again for each request (`snapshot: false`).

The agent asks for another repository with the tool `add_repository`. After your yes, `claude` stops there and goes on in the same session, because it reads settings, sandbox and servers only when it starts. For you it stays one turn.

Other folders are given in the settings (`permissions.additionalDirectories`) and not as an option of the SDK: with the option, `claude` would also load skills from there as they are, with hooks that run outside the sandbox.

**Trust.** Before you trust a folder, Puffin runs only git commands that read git's own settings, with hooks and the file watcher off. It names settings files without reading them. Settings count from the project up to the top of its repository. A settings file that is a link, not an ordinary file, or larger than 256 KB is refused. When the content of the Claude settings or of `.mcp.json` changes, Puffin asks again. A folder with allow rules that you trusted before those counted is asked once more. Git hooks and filters that change later are not asked again; the engine runs neither. Something in `repository.brings` with the kind `ignored-setting` is a Claude setting that Puffin does not use.

**The engine's own git** (`src/engine/git.ts`) never starts a program that a repository names, because an agent can make a repository inside the project. Files are read and written with settings that Puffin wrote (`withOwnSettings`), and git does not look inside nested repositories; Puffin compares those itself. The only filter is LFS, with a fixed command. This has a price: files of another filter, such as git-crypt, are in a checkpoint as they are on disk. When Puffin cannot tell safely whether a submodule changed, the checkpoint says that it is not covered. A new worktree has LFS files as pointers when their content is not on this computer.

**The sandbox** is a switch per project, off at first. Without it a command can do what you can do in your terminal. With it, commands cannot leave the sandbox, whatever you or the settings say. They write only in the copy, in git's folder and in the sandbox's temporary folder. They cannot write in what the user has staged, a branch that is open elsewhere, git's hooks and settings, `.claude`, `.mcp.json`, or the scripts that hooks start. They cannot see Puffin's data folder. When the sandbox cannot start, the agent does not start either.

`gh`, and other programs written in Go, ask macOS whether a certificate is good. The sandbox closes that by default, and then `gh` says that your token is invalid, which is not so. Puffin opens it (`enableWeakerNetworkIsolation`), so `gh` works after you allow its address. A token in `GH_TOKEN` stays out of the sandbox; Puffin then says to sign in with `gh auth login` or to turn the sandbox off.

**What is asked with the sandbox on.** In the mode Accept edits, in a turn with a checkpoint, reading, changes inside the project and commands run without a question. In Ask and Plan every command asks. These always ask, but not in Full access:

- A push, a post, and a command that may send something.
- A network address, also for reading a web page. Your yes covers every port of it, and counts until the turn ends, or for this project until you take it back. `repository.addresses` keeps those.
- Writing outside the project, in `.git` or in `.claude`. Reading or searching where keys are, such as `~/.ssh`.
- Changing or destroying what no checkpoint has (`src/engine/risks.ts`): files that git ignores, also when a command only adds to them or moves them away, forced changes of branches and tags, stashes, `git gc`, the reflog, repositories inside the project, `refs/puffin`. Folders that a build makes again, such as `node_modules` and `dist`, are not asked. The list is in that file. It reads the command only: code inside `node -e` or a script, and what comes out of an archive, is not seen.
- Changing a script that a hook in the Claude settings starts, because it runs outside the sandbox. Commands cannot change it at all; without the sandbox they ask.
- What your own `ask` rules say. Your `deny` rules refuse.

Without a checkpoint every change and command is asked. That is so in a folder without git, and after “Go on without a checkpoint”. A command inside a skill then does not run at all.

**Skills, commands and helper agents** of yours, of a trusted project and of enabled plugins work under the names they have in a terminal. For each turn `src/engine/agents/claude-extras.ts` makes copies with only the fields it knows: hooks, MCP servers and permission modes in the head of a file are left out. `allowed-tools` counts for your own skills and those of plugins that you turned on, and never for a push. From a project it is left out, so a command in the text of its skill is refused when it would have to be asked: it runs before the agent reads the text, when nobody can be asked. Of a plugin that you turned on, the MCP servers and hooks work too, and hooks run in the project. When only the project turned it on, they stay out. Language servers, the `bin` folder and workflows of plugins stay out. A changed skill of a project is not asked again. Texts larger than 256 KB, and texts of a project or plugin that link to outside it, are left out.

**Git settings, with the sandbox on.** One file, `.git/config`, says which branch follows which and which programs git starts, so it is closed for commands. Git stops halfway when it cannot write there, so Puffin (`src/engine/git-tool.ts`) fills in what is missing:

- A new branch that is made from a remote one follows it: Puffin sets that right after the command.
- With the tool `git` the agent lets a branch follow another, renames a branch, and, after your yes, adds or changes a remote, sets one of a few harmless settings, or adds or removes a worktree.
- A command that would fail halfway, such as `--track`, `git remote add` or `git worktree add`, is refused with the way that does work.
- Submodules, sparse checkout and other settings are for you, in a terminal. The agent is told so.

A project can be a part of its repository or a linked worktree. Worktrees that the agent adds are inside the project, in `.worktrees`, and `.git/info/exclude` hides them. Checkpoints do not hold what is in them; the question says so, and in a later turn the first change there with an edit tool asks once.

**Pushing.** Without the sandbox the agent runs `git push` itself after your yes, with your hooks and login. With it, the agent asks with the tool `push`, and `src/engine/push.ts` does it. The approval shows the address, the branch, the commit and the commits that are added. After your yes the engine works it all out again, and does nothing when it differs. It then sends that commit number to that address, with a fixed list of options, from an empty repository that borrows the commits. So the project's hooks and git settings do not count, and yours do, such as your credential helper. The remote must still be where the approval said. Overwriting commits is a question of its own that lists what is lost. Limits:

- `pre-push` hooks do not run. The question says so when there is one that does more than upload large files.
- Files in LFS are listed and uploaded first, with your `git-lfs`, to the same address. Without that program, when their content is not on this computer, or when the project keeps them at another address, the push is refused with the reason. Tested with git-lfs 3.8.1 and a remote on this computer.
- One branch to one address; `https`, `ssh`, or a folder that the agent cannot write in. No tags.
- Git settings of yours that only count in certain folders (`includeIf`) do not count.
- It has not been tried with a remote over the network.

**Reading commands** (`src/engine/guard.ts`, `src/engine/shell.ts`) is a help and not a boundary. It tells four things apart: a push, a post, what may be one of them, and what can reach another computer or cannot be read. Without the sandbox the first three ask, and the last follows the mode, such as `ssh` or a request to a server on this computer. With the sandbox on, a push is refused with a pointer to the tool, and the others ask. When Puffin cannot read a word with certainty and the program can push or post, it asks; so it sometimes asks too much.

**What Puffin asks itself without the sandbox,** whatever the allow rules say: a push or a post, a change of a script that a hook starts, and, but not in Auto, changing what no checkpoint has. Without a checkpoint, that last one is every file that is already in the project, also when git does it, as with `git reset --hard`, `git restore .` or `git stash`. `claude` asks before changes outside the project. Folders in `additionalDirectories` of your own Claude settings are free to read only, so a change there asks too.

**What gets through without the sandbox:** all that a command can do once it runs. A push, a post or an `rm .env` inside a script (`sh release.sh`) is not seen. A command can read Puffin's data folder, with the key that opens the engine. See section 6 of `architecture.md`.

**What still gets through with the sandbox on:**

- An address you allowed is open to every command until the turn ends, and one you allowed for the project in every turn. Think twice before you allow a place like `github.com` for a project.
- If you allow `github.com` for a `git fetch`, a script in the same turn could post there, if it finds a sign-in. The scanner does not see into scripts.
- Commands can read most files. The sandbox keeps them from the usual places for keys. A web page from an address you allowed can carry data out, and so can a web search.
- What a script does to files that git ignores is not seen: `sh clean.sh` or `npm run reset` can delete `.env` without a question. A `git reset` on another branch than the one at the start of the turn can lose commits from it; git's reflog still has them.
- Servers on this computer can be reached without a question, because tests need that. A server that sends things on is a way out.
- MCP servers, and hooks in your settings and in those of a trusted project, run outside the sandbox without a question. The scripts they name are protected, as above. An agent can still change, without a question, what runs behind them:
  - what such a script loads or starts itself;
  - code behind `npm run lint`, `make check` and the like. `package.json` and a Makefile change too often in normal work to ask each time;
  - the configuration and plugins of a tool, such as an ESLint config;
  - installed packages in `node_modules`, `.venv` and `venv`;
  - a script whose place is only known when the hook runs.
- Something you commit with an agent can run later, outside Puffin: a changed test, a build script.
- A program that already runs as you can read the data folder, with the key in it.

**Checkpoints** are commits under `refs/puffin/checkpoints/`. They hold all files that git does not ignore, also ones that git was told to assume unchanged. What was staged is the last parent of the commit. `turn.checkpointGaps` says when changes inside a submodule are not in it, when files kept changing while it was made, or when a merge conflict hid what was staged. When files change while they are read, Puffin tries again for about two seconds before it says that. `git log --all` shows checkpoints and your own `git push --mirror` would send them; Puffin never does. They go when a removed chat is deleted, and only if they are still what Puffin saved. In a chat that works in the folder itself, the result of a turn is what changed between its start and its end, so what you or another chat change in the same folder meanwhile counts too. In a chat with its own copy that cannot happen, and after a crash the result shows what the agent did until then.

**Processes.** The engine writes down every process of a turn twice a second. It looks once more before it interrupts, ends or lets go of an agent, because what an agent started is found through that agent. What slipped through is found by a mark in its environment (`PUFFIN_RUN`); macOS does not show that for its own programs, such as `sleep`. After a crash the next engine ends what a broken-off turn left. A program that starts, detaches from the agent and loses its parent within half a second can be missed.

**What goes on after a turn** (`src/engine/programs.ts`). A program that a command of the agent put in the background stays, such as a server, and so does everything that it starts. `snapshot.programs` and the change `programs` give the window the command, since when, and the ports; `stopProgram` and `stopPrograms` end them (SIGTERM, and SIGKILL after two seconds). What the agent itself needed, such as its MCP servers, ends with the turn: a program counts only when it, or what started it, began during a step that is a command.

- They end when the user stops them, when the chat is removed, when its copy is made again, and when the engine stops by itself or gets a SIGTERM. The chat then says so in a step, but not after Stop. Another turn, a hidden window and an update of Puffin leave them alone. Stop during a turn ends only what the command that was going on started.
- In the chat of a worker, a watch or a schedule nobody would see them, so there they end with the turn. The agent is told which of the two counts (`turn.about`), and what still runs, with its port and process.
- The setting `programs` holds which ones stay. After a crash the next engine goes on with those that are still there, and the chat names the ones that are gone.
- The command comes from `ps`, without the folder of the copy, and without what looks like a password. It is in the change history, so keep it that way.
- One that writes in the copy holds up nothing: a look takes at most some seconds more. Its files are in the result like all others. The card says when files changed between two turns while one ran, and when files kept changing during the look. An old copy is not put away while one runs in it.

| Agent | What it does with a command in the background |
| --- | --- |
| Claude Code | Leaves it alone. Its own background tasks are off, because it ends those when it exits. In the sandbox `nohup` fails, and is not needed |
| Codex | Kills the whole group when the command returns, so `&` does not work, and our hook tells it so right after such a command. A session that is still open goes on as long as Codex does, so its process stays for it (`events.staysFor`), and hears nothing more. That one holds the lock on the thread, so the next turn goes on in a fork. When the engine crashes or is replaced, Codex exits and takes the program along |
| Antigravity | Leaves `&` alone when its output goes to a file. With a command that it puts in the background itself, its turn does not end before that command does. So its `Stop` hook tells that it only waits (`fullyIdle: false`), and when all that is left are servers, Puffin ends the turn and leaves `agy` running for them. It is not asked anything any more: our hook stops it when it wants to go on. The next turn is another `agy`, but the conversation still has the hook folder of the old one, so both hooks run. Each asks the turn that its process is of (`PUFFIN_TURN`), and both get the same answer. No hook is ever silent, because then an allow rule of the user would count. A server listens itself, or is in a shell or npm that does nothing else, or under what starts it again at every change (`RELOADER`: nodemon, `next dev`, `tsx watch`, `node --watch`, `dotnet watch`, and Flask and uvicorn with their reloader). See `isServer`. Tests and builds that start one are waited for |

Each adapter says in `leavesRunning` how its agent has to do it. `tests/real/programs.spec.ts` proves this table with the real programs and a scripted model, so look there first after an update of one of them.

## The window

| Folder in `src/ui` | Holds |
| --- | --- |
| `panes` | `tree.ts` is the layout, as plain functions. `workspace.ts` says what is open. `WorkArea.tsx` draws it |
| `tabs` | The types of tabs. A new type is one entry in `kinds.tsx` |
| `commands` | `commands.ts` is the one list that the palette, pane keys, menus and buttons read |
| `plugins` | `registry.ts` joins manifests with the window halves; `link.ts` hides the three requests. A new half is a folder here and one name in `addPlugins` (`main.tsx`) |
| `editor` | CodeMirror without React: `editor.ts` what it does, `look.ts` its colours from tokens |
| `chat`, `settings`, `shell` | What is in a tab, and what is around the panes |
| `theme` | `tokens.ts` lists every token and theme; `colour.ts` makes all colours from one |
| `lib` | Small stores, saved state, focus and motion |

Rules that keep it calm:

- **A tab never moves in the page.** Panes and what is in them are separate elements in one flat layer, and get another place instead. Moving an element would lose its scroll place and start its animations again.
- **Entrances come from `lib/motion.ts`**, once per thing, and never from a CSS animation. Those start again whenever something is shown or moved. `tests/app/still.spec.ts` records all of it.
- **Little room hides panes, it does not squeeze them.** `hiddenIn` in `tree.ts` says which make way. They stay in the page with the place they had, so nothing in them loads again.
- **A fault stays where it is.** `components/Boundary.tsx` is around each tab, each row of tabs, the panes as a whole, the sidebar and what floats, each with a way to go on. `workspace.ts` refuses a layout that does not fit the open tabs.
- **A lost page loads again** (`src/app/recover.ts`), with its layout and drafts. After the fourth time in a minute Puffin asks what to do.
- **`content-visibility: hidden` never on a size container:** Chromium 156 then crashes when something reads the styles of the page. That is why `.content` holds a `.view`.
- **A message is always somewhere you can see it:** in the box, on its way (`chat/sending.ts`), or in the chat. It keeps its `messageId` until the engine answers, so it can go again after a lost connection. When it is refused, the text goes back in the box, or in a new chat when its own is gone.
- **Messages with Undo, the strip with pane keys and news about the engine share the title bar,** one at a time, because there they cover nothing.
- **An editor or terminal gets the keys that `data-own-keys` gives it** (`commands/keys.ts`): `tab` for the Tab key, `all` for all but Command K, zoom and the pane keys.
- **`changes/DiffFile.tsx`** draws what changed in one file, for the changes of a chat and for those of the user. It loads again when its `version` is another one.
- **Work in a repository waits its turn** (`plugins/git/repository.ts`): nothing the user does while a pull goes on is lost.
- **A plugin without a window half is not drawn,** also not in Settings.
- **Approvals use no token of the theme** (`styles/approval.css`), and mark characters that would be invisible.
- **Modes in the window** are in `chat/modes.ts`: icons, the mode a new chat starts with, and which one Shift + Tab or a ready plan proposes. Never full access by itself. A mode chosen in one new chat does not carry over to the next; the default is the engine's `defaultModeId`.
- **Agent text** goes through `chat/markdown`. HTML in it stays text and pictures are not loaded. Links use `linkProps` of `shell/links.ts`: a click opens them in the browser of Puffin, beside where they are and as a page of the user alone, or in the user's own browser when they chose that, when the plugin `browser` is off, or with Command. `window.puffin.openLink` is the way to the own one, and only takes web and mail addresses.

`npm run test:app` runs `speed.spec.ts` last and alone, because it measures time.

## An adapter for another agent

It implements `AgentAdapter` in `src/engine/agents/agent.ts`, and is added in `src/engine/main.ts`. `describe` says what the agent can do; the window shows only that. `run` gets `turn.repositories`, each with its folder, access, settings, rules and sandbox switch, and `turn.notes`. Rules and settings of one repository must not count in another. Work in `repositories[0].folder`; that is a copy, and `origin` is the folder of the user. Give the agent `turn.about` before the notes: it says where it works and what is missing there. The instructions that the agent finds in `origin` and not in the copy have to be added. After a rewind `turn.isRewound` is true: go on from `turn.session` in a fork, so tell `events.session` enough to come back to exactly the last message, and again whenever that changes. Also give the agent the instructions of the others when it does not read them itself. For another repository call `events.repository`, which resolves when its copy is ready; `repositoryTool` in `puffin-tools.ts` is a tool for it. From then on `turn.repositories` and `turn.about` have the new one, so read them again. An agent that cannot take a new folder while it runs starts again within the turn: `inParts` in `parts.ts` goes on with the session and adds up the use. `gitTools` takes the repositories as its third argument, and then the agent can say for which one a push is. Tell `events.usage` after each call of the model, because the limit is checked there: then `signal` aborts.

What the agent does not have yet, for each adapter. The engine keeps every text for it in the table `prompt` until the agent shows that it has it, or the turn is done. What is left when the turn breaks off, also by a crash of the engine, goes along with Continue or the next message, and the chat says so. Only a turn that failed before its agent had the first message does not say it apart: its problem already tells to choose Continue. Going back over a turn also brings back what the agent did not have before it, and the undo what it did not have after it (`bringPromptBack` in `store.ts`). A task that the lead drops is taken out for its worker. In the chat of a worker, or one that Puffin runs by itself, it does not: the user cannot write or choose Continue there.
- Every text or step that an adapter tells means that the agent has the prompt. What Puffin does itself before that is an `ownStep`. An agent that can work without having looked at the prompt has `saysWhatItRead`, and tells that with `got`.
- `got` takes one text exactly as it came: of `takeMessages`, or the words of the user with a plan. An adapter that joins several keeps them apart for this. What Puffin itself says for a click, such as a yes to a plan, is never kept.
- A turn is not done while the agent did not show to have something. Claude Code can report its end just as a message goes to it, and then begins on that by itself, so Puffin waits for that sign, ten seconds at most. What Codex took and did not show goes with one more turn of Codex.
- Say `got` only for what the agent shows. When it did read a message, but the engine was gone before it knew, the message goes twice. That is the lesser harm: an agent sees that it has something already, and nobody sees that something is missing.

| Agent | What shows that it has a message |
| --- | --- |
| Claude Code | With `--replay-user-messages` it gives the message back with our id. The words with a no to a plan: the answer of that tool |
| Codex | The item `userMessage` |
| Antigravity | Its hook before the model or a tool, new text, or the end `cancelled` after Stop: it puts the message in its memory first |

### Codex

| File in `src/engine/agents` | What it does |
| --- | --- |
| `codex.ts` | A turn: one `codex app-server`, and as many turns of Codex as messages and a plan need |
| `codex-guard.ts` | What asks, in each mode. The part that Antigravity shares is in `agent-guard.ts` |
| `codex-commands.ts` | Which commands only read or make a simple change, rules for good, and the files in a patch |
| `codex-reader.ts` | From what Codex reports to text, steps, use and problems |
| `codex-instructions.ts` | `AGENTS.md`, and what else the agent has to know |
| `codex-program.ts` | Finding it, its version, and the price list |
| `line-peer.ts`, `turn-server.ts`, `puffin-tools.ts`, `places.ts`, `program.ts` | For any agent: JSON messages over lines, our tools and hook over HTTP, those tools, git's closed files, finding a program |
| `hook-check.ts` | For Codex and Antigravity: tries once whether the hook holds in a version that Puffin was not tested with (`TESTED`) |

What to know before you change it:
- What we give Codex when a thread starts replaces what the flags say. Our hook was silently gone that way, so `open` checks that Codex has it and trusts it.
- Without our `trust_level`, Codex writes in the user's `config.toml` that it trusts the folder.
- With the policy `untrusted` a yes lets a command run outside the sandbox. So within a sandbox it is `on-request`.
- The session is the thread and its last turn, `<thread>@<turn>`, so that a rewind can fork the thread there.
- `developerInstructions` count only for a new thread. `additionalContext` counts for each turn.
- Which folders it may write in is set when it starts. So after `add_repository` its turn is interrupted, the process ends, and a new one resumes the thread (`inParts`). Its other tool calls are refused in between.
- A new version: read `codex app-server generate-ts --experimental --out <folder>`, run the tests, then change `TESTED`. A new model needs a line in the price list, or it has tokens and no dollars.

### Antigravity

| File in `src/engine/agents` | What it does |
| --- | --- |
| `antigravity.ts` | A turn: one `agy acp`, and as many messages as the user and a plan need |
| `antigravity-guard.ts` | What asks, in each mode: from its tools to `agent-guard.ts`, and what our hook answers |
| `antigravity-reader.ts` | From what it reports to text, steps, use and problems |
| `antigravity-rules.ts` | The user's own rules from all three places where it keeps them, which call a deny or ask rule is about, and whether an allow rule covers all of a call |
| `antigravity-files.ts` | Its files in a project, the settings of the user, and the folder with our hook |
| `antigravity-program.ts` | Finding it, its version, its models and the price list |

What to know before you change it:
- When a hook fails, `agy` goes on as if there was none. So the command of our hook says no by itself, and a call before the first step proves that it is there. Only `kill -9` ends it without a no. For that a second hook says `force_ask`, but not in Auto. There `agy` 1.6.4 still asks its model that judges, but then asks us whatever that said, and does not tell what it said: `autoReview` is the same after its yes and its no. It also asks us about each command in its sandbox. So we would have to ask the user much more, or agree without knowing what the model found. A fixed `ask` does not help, because an allow rule beats it, and `agy --settings` does nothing with `acp`.
- Our hook has another name in each turn. A project can turn off a hook that has the same name.
- The answer `ask` leaves the user's deny rules alone; `force_ask` overrules them, and it is needed when a hook of the project could rewrite the command. So `antigravity-rules.ts` judges all rules itself, deny rules before anything else and again after a rewrite.
- `agy` can say `end_turn` without having asked its model, for instance when a hook ended it. So `finish` sends a message again without a sign that the model worked on it, once, and then says that nobody looked at it. A turn is never done without that. The sign is `PreInvocation` of the main conversation, or, when that call did not reach us, a step of that conversation or new text. It counts for what was sent by then, and not for a message of which Puffin still reads the files.
- Rules can be in `antigravity-cli/settings.json`, in `config/config.json` (`userSettings.globalPermissionGrants`) and in `config/projects/*.json`.
- A “no” to a question of `agy` itself ends its work, so Puffin sends a message after it to go on.
- `session/new` leaves an empty conversation in the user's list. So the models come from `agy models`.
- The session is the conversation and its last message, `<session>@<message>`.
- The other repositories of a chat are not given as `--add-dir`, because their hooks, servers and skills would then count for the whole chat. It can work there without it.
- A new version: run the tests, then change `TESTED`. A new model needs a line in the price list, or it has tokens and no dollars.

## The fake agent

A word in the message chooses what it does:

| Word | Shows |
| --- | --- |
| `approvals` | Three commands that ask, one after the other |
| `approval` | Text, an approval, then a step or a refusal. With `long` too: a command that has to be scrolled, with a hidden character |
| `push` | A question about `git push`; nothing is really pushed. With the repository's sandbox on: asks the engine to push the current branch, so after your yes it **really pushes**. With `force` too: a push that may overwrite commits |
| `network` | A question about a network address |
| `helper` | A helper agent with two steps of its own. With `approval` too: the helper asks for one |
| `question` | A question with two options |
| `leave running` | Starts a real server on a free port, which goes on after the turn. With lines such as `leave running: npm run dev` it starts those instead |
| `error` | A failed step, then a failed turn |
| `long` | About eight seconds of Markdown: headings, code, a table, many paragraphs |
| `job` in the first message | Work in copies, with an open result. Of a repository with commands, the setup and tests run; one with `fail` in it fails |
| `clash`, `editing`, `unplugged`, `halfway` in that same message | The first Accept is refused by newer commits, by a file you are editing, because the repository is away, or is done in part (with two repositories) |
| `torn` in that same message | The first Accept is broken off before any repository has the work. With another commit message the next one is refused, as one that is half done |
| `unfinished` in that same message | The first Accept is half done. Throwing away and rewinding are refused until Accept, or a message, finishes it |
| `jammed` in that same message | Puffin cannot put the files in the copy after a rewind or after throwing away. “Bring it up to date” or a message does it |
| `clash` and `unsolved` in that same message | After “Let the agent solve it” a file still clashes (`clashes`), until the agent goes on or you say that you solved it (`lookAgain`). With `stubborn` too: the first time that you say so it still clashes. With `photo` too: what clashes is a picture that is no change |
| `unreadable` | Puffin cannot look at what that turn changed, until “Bring it up to date” |
| `rewritten` in the first message | The first Accept is refused, because the branch was rewritten (`outdated`). Bringing it up to date starts no turn |
| `program`, `picture`, later too | A file that can now be run as a program (`canRun`); one that is not text (`isBinary`) |
| `both`, `submodule`, `hook`, `why`, later too | Changes in every repository; a gap; a commit hook that Accept does not run (`skippedHooks`); a turn that changes nothing |
| `other branch` | Commits on `feature` in the copy, which are not in the result (`worktree.kept`), for removing the chat |
| `take the rest back`, `leave out`, later too | The agent takes back what is not accepted yet; Puffin leaves changes out and says so in the chat (`about` of a step) |
| `large` | A changed file of 20,000 lines |
| `newer` in the first message | Accept finds three newer commits on the branch and takes the work in beside them (`accepted.newer`) |
| `elsewhere`, `saving` in the first message | Accept only moves the branch (`accepted.isElsewhere`); a file was saved during it (`accepted.saved`) |
| `detached`, `full disk`, `locked` in the first message | The first Accept is refused: no branch, no room, or a file that cannot be replaced |
| `no room` in the first message | The disk is full before Accept looks at anything (`disk-full`), which the engine does not keep with the result |
| `by hand` in the first message | Bring back and undoing a rewind replace a file that you changed in the copy (`saved`) |
| `low room` in the first message | The disk is nearly full (`state.lowRoom`), until you delete something of `listKept` |
| `unnamed`, `own message` | The agent proposes no commit message, so it is made from yours; the other repositories get a message of their own |
| `repository` | Asks for the folder `greenhouse-api` beside yours. With `only read` too: to read it |
| `team`, best in the first message | Proposes a team; see below |
| `expensive` | Two dollars for each of four steps, to reach a limit |
| anything, in the mode Plan | A plan that waits for you. After your yes the rest of this table |
| anything, in the mode Ask | The same as below, with a question before the edit and one before the tests |
| anything else | Text, four steps, an answer and a result with changed files |

It takes a message you send during a turn after its next step. During `long` there are no steps, so the message waits for the end. There are three: Fake agent, Fake Codex with modes of its own and no known price, and Fake Antigravity, which takes no messages during a turn, has warnings, and goes to Auto only between two turns. A chat with several repositories always works in copies. The fake agent has one model with efforts and a price, others without either, and one that is older than another. Fake Small has no Auto. In Auto and Full access the words above ask nothing, except `push` in Auto. New behaviour goes in `src/engine/agents/fake.ts`.

**A team.** With `team` in the message the agent proposes three tasks for Backend and Frontend, and Puffin adds a reviewer. After your yes the whole team is played, up to one result. These words in the same message change what happens to the first task, and can be used together:

| Word | Shows |
| --- | --- |
| `approval` | A worker asks for approval, in the chat of the lead |
| `asks the lead`, `asks the user` | A question that the lead answers, or that it asks you |
| `message` | A message from one worker to another |
| `overlap`, `red tests`, `finding` | The task comes back once: a clash, failed tests (the repository needs a test command), or the reviewer found something |
| `new task`, `more hands` | The lead adds a task, or asks you for one more worker |
| `circle` | A worker keeps asking and does nothing, until Puffin stops the team |
| `forgets`, `breaks` | The worker ends twice without handing in, or its turn fails; both end with the lead |
| `slow` | Ten more steps, to try Stop and Continue. With `limit` on the card: reaching it |
| `chain` | The engine refuses the plan, because nothing in it could be done at the same time |

One more thing to try: a file named `signed-out` in the data folder makes it report that nobody is signed in, and its turns fail on that, until you delete it. With `says-signed-out` it only says so, and its turns work. With `not-installed` it cannot be used at all. With a file named `late`, Fake Codex does not answer until you delete it. A file named `hold` there makes it stop writing after the words in the file, until you change or delete it.
