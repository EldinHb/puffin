# Daily tools: the design of milestone 3

Files, search, terminal, git, GitHub, use of the subscription, and prompts. **Built so far:** the records and requests, the routing in the engine, all that the engine offers a plugin (`Host`), the use of the subscription, the agents' own commands, the real engine halves of files, search, terminal, git and GitHub with the watching, the screens, Accept into a new branch, and fakes that play all of them (`npm run dev` with the fake agent). `tests/chain.test.ts` goes through all of it, from an issue to an answered review. What each call does exactly stands in the contracts: `src/plugins/<id>/contract.ts`.

## 1. The plugin API

A plugin is a **manifest**, a **contract**, a half in the engine and a half in the window.

- **The contract** lists calls (ask, get an answer) and topics (follow, get values until you stop). Everything is plain JSON with a zod shape, checked both ways. A topic that cannot go on ends with a reason (`plugin-ended`). The first value of a topic is complete, so a window that reconnects only follows again. The engine keeps nothing for who does not listen.
- **Three requests** carry all of it: `callPlugin`, `watchPlugin`, `unwatchPlugin`. The protocol does not know any single plugin.
- **`permission` per call.** An outside plugin gets a call only when it was granted that name. `null` means never: only the plugin's own window half, after something the user did. Terminal, push, commit, discard, and all that is posted are `null`.
- **Off without a trace.** `setPlugin` stops its half, ends what follows it, and refuses its calls. The window draws rail, tabs, commands and settings from `snapshot.plugins`, so they go too. `plugin.running` says before what stops, such as “watching 2 pull requests”. What it stored stays for when it is on again.
- **In the window** a tab knows what it is about (one text, saved with the layout), whether it is in view, and what it kept, such as a draft. Closing a tab with a draft can be undone, as with chats. Tabs draw with our components and tokens only.
- **The Inbox** is not in the API for plugins of others. The three items for GitHub are records of Puffin itself. What waits without a chat, such as a schedule that cannot start or a sign-in that is gone, comes from `waits` of the built-in plugin.
- **After a lost connection a topic starts over**, also that of a terminal. Going on from a number would need a history per window; the whole screen of 5,000 lines takes 31 ms and a lost connection is rare.
- **`Host`** is all that an engine half gets: the folder of a place, one queue per repository, the environment of the user's shell, a store of its own, and chats. The queue (`src/engine/queue.ts`) is the one of Accept and of agents' pushes too, and counts all worktrees of a repository as one.

**For milestone 6.** An outside plugin has the same manifest, calls and topics, over a message port and from its own process. It differs in how it draws (in its frame) and in what it may be granted. Not decided here: how a user reviews permissions, network, and versions. Nothing above has to change for those.

**Why these few permissions.** Six names cover what the four plugins offer. More would be guesses.

## 2. Which files am I looking at

Every call about files has a `Place`: `own` (the user's folder) or `copy` (that of one chat). No call has a default.

- Files and Search start in **your folder**, and only change place when the user does. Opening a chat never switches them.
- A header above the list and in each tab says **Your folder** or **Copy of “title of the chat”**, with an icon and its own surface, not by colour alone.
- **A copy is only for reading** in the editor. The engine takes the work of a chat from what its agent did; a second writer there makes it unclear who changed what. To change something, the user asks the agent, or opens the same file in their folder.
- A file in a copy says why it cannot be changed, and offers “Say something about this line”, as Changes does.
- **A chat without a copy** has no `copy` place: before its first turn, and always when it works in the folder itself (`chat.worksInFolder`). Its files then are those of **your folder**, and are called that.
- **Only the place is kept**, never the path. The path of a copy can change when it is made again, so `folderOf` is asked each time, and a topic follows the record of the chat.
- A copy that was put away is made again when it is opened, with its setup command, so that can take a while. A message meanwhile waits for the same copy. A copy that somebody looked at stays for two weeks more, as long as the engine runs. When its work was accepted or the chat is gone, the tab says so and offers the same file in your folder.
- With several repositories, each is a folder at the top of the list.
- The Git view only shows the user's own repositories. What an agent changed is in its chat.

## 3. The parts we did not write

Measured on this Mac, minified, all loaded at once.

| | CodeMirror 6 with merge | Monaco 0.58 |
| --- | --- | --- |
| Size (gzip) | 461 KB (150) | 4,345 KB (1,105) |
| Load | 13 ms | 48 ms |
| Open 20,000 / 200,000 lines | 18 / 29 ms | 34 / 69 ms |
| One key, 95% | 3 ms | 0.5 ms, but it draws later |

- **CodeMirror 6.** A ninth of the size, opens faster, takes our theme from CSS variables, and has editor and diff in one. Languages (1.2 MB) load when needed. Monaco wins on language services, which the brief does not ask for.
- **xterm.js 6** (471 KB, 124 gzip) with WebGL draws 11 MB/s. **node-pty** in the engine: 0.07 ms per key, 255 ms until the shell says something. A headless xterm in the engine keeps the screen (33 MB/s), so a new window gets it exactly: 5,000 lines in 31 ms.
- **`git grep`, not ripgrep.** 314 against 270 ms over 17,313 files, 17 against 13 ms here. Not worth a program of its own. In a folder without git: `git grep --no-index`.
- **`fs.watch`, not `@parcel/watcher`.** On macOS it saw 20 of 20 changes, half of them within 52 ms. Linux and Windows are not measured.
- **`fs.watch` is never enough.** After two weeks without a restart, the system's own `fseventsd` missed one change in six. So `looking.ts` also looks by itself, see section 4.

node-pty needs care when packaging: its `spawn-helper` is not executable after an install, which `postinstall` in `package.json` repairs, and 62 MB of files for other systems have to stay out.

## 4. Files, search, terminal

- **Writing** needs the `version` that was read. When the file changed on the disk meanwhile, the engine refuses with `file-changed` and the user chooses. The file is replaced in one step, with its rights, line ends and encoding. An open file without edits follows the disk.
- **Unsaved edits** are kept in the window's own data and are there after a restart, with the version they started from.
- **Removed and discarded** files stay for 14 days where what Accept replaces stays, in the same list (`listKept`). One rule for everything that Puffin takes away.
- **A path** may not leave its place, also not through a link.
- **The terminal** is the user's own shell with their environment. No agent and no other plugin sees it, and nothing in it asks. It goes on when its tab or the window closes, and ends with the engine. While a program runs in it the engine stays; a shell that only waits does not hold it.
- **A flood of output** waits for the window: after 500,000 characters that were not drawn the program is held.

### Following the disk

What is on the screen follows the disk in two ways: `watched.ts` hears what the system says, and `looking.ts` looks by itself. Any new view of the disk needs both.

- **When:** every two seconds, and at once after a change by the user, a step of an agent, the end of a command in a terminal (when the shell itself waits again, also after a command that says nothing), and when the user comes back to the window (`setInView`, which a hidden window also says when it connects). After its own work, git reads the state again without waiting for either.
- **At what:** the open file and the open folders. For git, `glance.ts` compares the times and sizes of git's own files, of all files that git follows and of their folders. No program runs for that. `git status` runs when something is different, and after 30 seconds to be sure: a file in a folder that was empty is only seen then, when the system did not tell it.
- **By whose clock:** a file that changed while `git status` ran counts as different. The time of a file says that only where the disk keeps the time of this computer. On a network folder, or a disk with whole seconds, only a file whose times were already seen before `git status` began counts as known.
- **How much:** by itself never more than about a twentieth of the time. In a very large repository it looks less often instead. Nothing on the screen, or a hidden window: nothing. All views of one folder share one look at its files. When `git status` runs, only what it names is looked at again, not all files.
- **On a slow disk** the engine goes on answering: a look at many files gives others a turn every 5 ms.
- **Before a change** the disk itself is read: the version of a file for a save, `git status` for staging and discarding, and the whole plan again for a push.
- `PUFFIN_MISSED_CHANGES=3` drops every third change that the system tells, and `1` all of them. The tests of files, git and the real window pass with both.

| Files in the repository | One look at all their times | Quiet, on the screen | `git status` with all around it |
| --- | --- | --- | --- |
| 1,000 | 6 ms | 0.4 % of a core | 0.14 s |
| 20,000 | 94 ms | 4.5 % | 0.7 s |
| 60,000 | 1 s, about every 20 s | 4.2 % | 2.4 s |

With 20,000 files, the Git view, eleven folders and a file open, all of the engine (2 % without anything on the screen), `git` itself not counted:

| What goes on | Of a core |
| --- | --- |
| A file is edited every three seconds | 6.5 % |
| A terminal prints all the time | 7 to 12 % |
| A file grows 5 times a second | 9 % |
| A program writes 10 files a second | 10 % |

In the last case a change is on the screen after 0.8 s, and 1.5 s at most. With 3,000 files on a disk that needs 1 ms for each, the engine never went longer than 40 ms without a turn for others. Measured on a busy Mac.

## 5. Git

- **Whose repository.** Every copy has a git repository of its own, so this view and the agents never touch the same one. Only Accept brings commits over.
- **State** comes from `git status --porcelain=v2`, again at every change, also one from a terminal.
- **All commits** of a branch come 100 at a time (`log`). A later page goes on from the commit that the first page began with, so a new commit moves nothing. When a branch was written again and git has thrown the old commits away, it says so, and the list starts again.
- **A tick is the index of git itself**, so Puffin and the terminal never disagree. Puffin ticks whole files; a file that was staged in part in a terminal shows a third state.
- **Commit** is a real `git commit`: the user's name, signature and hooks. What a hook says is shown.
- **Hooks and filters** are programs that a repository names. They run only when the user commits, pushes, pulls, switches or discards here, in a folder they trust, as in their terminal. All that Puffin does by itself, such as the state and a diff, goes through `git()` and `withOwnSettings` and starts none.
- **Push** has two steps. `planPush` shows address, branch and commits, without contacting anyone; `push` takes the id of that plan and does exactly that, once. Any change in between makes the plan invalid. Never with force.
- **Pull** goes forward only. When both sides have new commits it says `diverged`, and the user picks merge or rebase. During an unfinished merge or rebase there is `giveUp`, and the terminal for the rest.
- **Discard, switch and pull** go through `src/engine/moves.ts`, on the code of Accept (`take.ts`). What goes away is moved aside, never deleted. It happens as a whole or not at all; after a crash the next engine finishes it, or it never began. A file in the way is a refusal that names it. Merge and rebase are made without touching a file, so a conflict changes nothing and is for the terminal. A discard can be brought back, with what was staged, as long as nothing new is in its place. What was only staged lies as a file beside it (`staged`), so that `git gc` cannot take it away before the 14 days are over. A discard that a crash cut off is undone and done again at the next start, and the window then offers to bring it back (`discarded`).
- **Going back** from an unfinished merge, rebase, cherry-pick, revert or `git am` is git's own `--abort`, and `git reset --merge` for a clash that git does not remember, such as of a stash. Before it, `go-back.ts` copies what only the user has: files, ignored ones in the way too, what was staged and differs, and commits that no branch has (a hidden ref, as long as the kept entry). When copying fails, git does not begin and nothing is kept.
- **A repository inside this one** changes as with git: only the index, and never what is in its folder. When a file comes in its place Puffin refuses, where git would delete that folder.
- **A file with more names** is saved into itself, so that the other names follow. The text goes to the store first, so that the next start finishes a save that was cut off. It does so only when the file is new up to some place and old after it: whatever else is there stays.
- **A file with more than one kind of line end** keeps the end of every line that stayed. When too much changed at once to see which line had which, the save is refused and says so (`text.ts`).
- **Refused, for the terminal:** a discard, switch or pull of files that go through a filter that the repository itself names, such as git-crypt set up in `.git/config`. Those of the user's own settings and git LFS work. A rebase over a merge of one's own is refused too.
- **Saved in the same moment** as a discard, switch or pull: that version is kept, and the answer names it (`saved`). What a program still writes in an old file is found two seconds later, or once more before that file goes. Then it is in the state of the repository (`saved`) until the user has seen it.
- **Queue.** Whatever changes a repository waits its turn, together with Accept and the pushes of agents.

## 6. GitHub

All of it goes through the user's `gh`, with their login. Puffin never reads the token. Without `gh` or a login, one line says what to do, and git itself keeps working.

**From an issue.** Paste a link or choose one. `startChat` takes it as `source`: the engine reads the text and gives it to the agent as what others wrote. The chat shows it apart from the user's words. For the agent it stands between two marks that nobody who wrote it can know. A very long talk loses its oldest comments, and says so.

**Which repository.** Own: where the user pushes to (`remote.pushDefault`, else `origin`). Issues and pull requests: what the user chose with `gh repo set-default`, else `upstream`, else the same one. A name in the user's SSH settings that stands for GitHub is understood.

**A pull request after Accept.** Accept now moves the user's `main`. After a pull request is merged as one commit, their `main` and that of GitHub would differ for good. So Accept can also put the work on a **new branch** (`acceptResult` with `newBranch`) and leave the user's branch and files as they are. The name is that of the user: when a repository has that branch already, Accept refuses and changes nothing, and does not choose another name. The result counts as accepted, so the same work cannot also go on the user's `main` by a second Accept. Address and base come from the user's own repository, not from the copy, where a remote can point elsewhere. Then the agent drafts title and text per repository, with the line that an agent wrote it at the end, with the commit message that it proposed as the start, the user changes them, and Puffin pushes and opens them one by one. When all are open, each gets a line with links to the others. After a break only the missing ones are opened: Puffin first looks whether GitHub has one for that branch.

The agent writes with a tool, `propose_pull_request`, that sends nothing and is only there while it has to write. When it writes nothing, the commit message is the text. What is pushed is exactly the commit that was accepted, also when the branch went on since then. A branch with that name on GitHub that has other work is left alone. When the address of the repository changed after the draft, nothing is sent. The links come between hidden marks, so that they come once.

**A review.** A new chat, with a copy of the pull request, only to read. It is code of a stranger: setup commands, hooks and settings of the folder that differ from the user's own do not run without a question. The agent proposes comments; the user ticks and changes them; they are posted as one review in one call.

The agent proposes with `propose_review`. Puffin checks each line against the diff, because GitHub refuses the whole review for one wrong line; the agent hears which lines would do. `CLAUDE.md`, `AGENTS.md`, `.mcp.json` and the folders of the agents are taken out of the copy, so what the pull request says there steers nobody. The agent gets the paths of those files as they are in the default branch instead (`project-rules.ts`), with the commit to read them from: they are merged, so they are the project's own. It judges the code by them, and they allow it nothing more. It also hears which of such files the pull request changes. A name goes along only when it can be no sentence. The item has `looked`: what the agent says that it looked at besides the change, and which files its steps show. None of that is posted. The chat is in the mode that asks, and each command that can run code of the pull request asks. The review has a hidden mark, which is stored before it goes out. After a lost answer Puffin looks for that mark twice before it sends again; when it cannot look, it sends nothing. `drop` puts a draft or a review away.

**One at a time.** Two reviews of the same pull request could both be posted. So `start` gives back the one that is being written or waits, also for two clicks at once and after a restart. A new one starts when that is posted or put away, or when there is a newer commit or another branch to go into. The one before is then marked `isReplaced`: its agent stops, its card goes, and its chat can propose nothing any more. Without an answer from GitHub the one that is there is given back. `tests/one-review.test.ts` has each of these.

**On the screen.** A draft or review is a short card in the chat, which opens a tab beside it, as a result does with Changes. Before anything is posted, the tab says with which account and to which repository.

**What GitHub answers**, seen on 24 December 2026 on `cli/cli` with `gh` 2.103.2, only reading. The shape is in `tests/fixtures/github`, without names or texts.
- One question for several pull requests costs 1 point of 5,000 an hour. All of one, with threads and reviews, costs a few.
- When one of them is gone, `gh` ends with 1 and an error, but the answer for the others is there. So the output counts, not only how it ended.
- `updatedAt` was never older than the newest comment or review in it, in 40 of 40. None of those comments was edited, so for edits the full look stays needed.
- A hidden mark (`<!-- … -->`) is in the text of a comment that GitHub gives back.
- Looking for the pull request of a branch also finds those of forks with the same branch name. Only one from the same repository counts.

**All pull requests** (`all-pulls.ts`, `pull-facts.ts`). One question asks for the open ones of up to five repositories, with everything that says who has the ball. It is asked every minute for repositories where agents are on, every two minutes for the others while the list is on the screen, and otherwise never. When GitHub takes no more questions, Puffin waits until the time that GitHub names. After any other fault the list stays as it was, says since when, and is asked for again every half a minute. A pull request that is no longer among the open ones is asked for once more, so that a list that is cut off never says “merged”. Puffin reads 50 at a time, and at most 300 of one repository. One that is further down stays as it was, with `asOf`: since when. While nobody is signed in to GitHub, the Inbox has one row for it, for the list and the watches together, and only when agents are on or something is watched.

**The one way out** (`outward.ts`). Whatever others can see goes through `Outward.send`: a push, a new pull request, a reply, an answer, a review, solving a thread, asking for a review. `GitHub` only sends with a ticket, and only that file gives tickets. It does three things:
- **It writes down before, and checks after.** What has an id is noted as “sending” before it goes. When that note is there already, after a crash or a lost answer, Puffin looks at GitHub twice before it sends again. What nobody asked for by hand goes at most twice; then the user is asked. The same one, asked for again while the first is on its way, waits for that and has its answer.
- **A yes counts for what the user saw.** It names the commit and each answer or comment. When that is not all that would go out, nothing does.
- **Other words are not the same errand.** When a try is there and the user changed the words since, that is said, and the new ones do not count as sent.
- **It knows Pause.** Nothing begins while pull requests are paused, whoever asks, unless the user did it by hand. Nothing waits between that look and the note, so only what is on its way is finished. Pause stays after a restart.
- **It writes what went out in the record**, once for each thing: `about` of the errand, noted before it goes, and written when it is there. What a push, a solved thread or a request leaves behind can be seen, so whoever finds it there without sending it says so with `isThere`, and what was broken off comes in the record then. After ten minutes without an answer the record says that Puffin does not know.

**By hand** (`by-hand.ts`). A reply carries the id that the window gave it, in a hidden mark, so trying again after a lost answer finds the first one. That mark is another one than that of agents: the reply counts as the user's own word, and agents leave the thread alone after it.

## 7. Watching a pull request

Switched on per pull request, and only for the user's own. The engine does everything that is seen by others: push, answer, resolve, ask again. The agent only changes files and writes answers.

### Noticing
- **One question for all.** One GraphQL query asks for the last change of all watched pull requests together. Only what changed is read in full.
- **How often:** every minute while something happened in the last hour, every five minutes otherwise. That is at most 60 questions an hour, of the 5,000 points that GitHub gives.
- **Slower after an error:** the pause doubles each time, up to 30 minutes. `gh` does not pass on `Retry-After`, so we cannot follow that.
- **A full look** every 15 minutes, at the start of the engine and after sleep, in case the short question misses something.
- **Nothing should have to wait for that full look.** GitHub gives the time of a change in whole seconds, so what comes in right after a look can have the same time as what Puffin saw. A look within ten seconds of the last change is therefore followed by another one. A check that fails does not change that time at all, so in the list Puffin compares how many checks are in each state while one has failed. What the user or the list asks for while an answer of GitHub is on its way is asked once more after it. Only one thing does wait for the full look: a check that failed on the target branch too and no longer does. The tests for this put the full look out of reach (`rare` in `tests/watch-client.ts`), because with the fast paces of the others it would hide such a fault.
- **Two minutes of quiet** after the last comment before the agent starts, so that a review of ten comments is one round. A review that is not sent yet cannot be seen, which is right.

### Never twice
The database holds each comment by GitHub's own id, with what was decided and a hash of its text. Every step that others can see is **written down before, and marked done after**. After a crash, sleep or lost answer, Puffin looks at GitHub before it does anything:

| Step | What it looks at | Then |
| --- | --- | --- |
| Push | The commit that the branch has now | Ours: done. The one we started from: push again, that exact commit to that one branch, and only while it still has the commit we started from. Another one: once the work begins again on what is there now, after that it stops |
| Answer | Answers in that thread with the hidden mark of this round | Found: done. Not found, after looking twice with a pause: send. Cannot tell: stop with `unknown-send` |
| Resolve, ask for a review again | Whether it is so already | Yes: done |

- The order is fixed: push, check it, answer, resolve, ask again. So no answer claims what is not there.
- Work that was cut off before the push starts over in a clean copy, at most twice.
- **The agent at its limit.** That is no try of the agent, and does not count for asking the user. Nothing begins with that agent and model until the end that it named, also not for the other pull requests (`fullNow`); without an end nothing tries for half an hour after the last try, unless a chat with that agent and model worked meanwhile, and then one or two try again. The list says “Waits for Claude Code until 18:00”, or “…, and tries again later”. When chats of the user go on after a limit too, all of that agent together are at most three at a time (`hasRoom`): theirs first, and work on pull requests waits for its turn. The user can give the work to another agent in the Inbox.
- **Nobody signed in to the agent.** Before each turn the watch asks the agent itself. While that says no, no turn starts, the copy stays as it is, and it is asked again: every minute at first, and after three noes less and less often, up to every ten minutes. All watches of an agent share one answer, because asking can start its program. When the user comes back to the window, or writes or chooses something in a chat, it is asked at once. When the engine hears a yes in its own look at the agents, such as after signing in in a terminal, the watch goes on at once too. When it says yes and a turn still fails on it before the agent did anything, the next one waits twice as long each time, up to half an hour, or until the user comes back; a try because of that does not count. After five the user gets a card. That goes away when they choose Go on, or when the agent said no and then yes. A turn in which the agent did something counts as cut off.
- `tests/watch-again.test.ts` breaks off each of these steps, before and after it arrived, and with an engine that stops.
- The mark names the installation. When another Puffin works on the same pull request, this one stops.
- **What stays possible:** GitHub has no key that refuses a second answer. If it shows an answer much later than it took it, a double one could follow. We rather stop and ask than send again.

### Whose comments count
- **By themselves:** people who can write in the repository, asked of GitHub for each person. GitHub only tells that to who can write there too. So in a repository of others nobody counts by themselves, and the user chooses who does. The `authorAssociation` beside a comment is of no use: it calls members of an organisation “contributor” when they keep that to themselves.
- **Not by themselves:** everyone else, and every bot. They show up with a choice, and the user can say that this person counts for this pull request.
- **Never a reason to start:** the user's own comments. A thread that the user answered is left alone.
- **A comment that was edited** counts as new, and only when the editor counts too.

### When it stops
It stops with a card in its chat, which is also in the Inbox, and pushes and answers nothing of that round when:
- the agent disagrees, does not understand, or is asked for much more than the pull request is about;
- the tests still fail after two tries;
- somebody else pushed while the agent worked, for the second time in a round;
- the number of rounds (5) or the spending limit is reached;
- the same thread was opened again twice;
- the work or an answer holds something sensitive: a key, a change of a workflow, hook or setting, or a file that was in the copy before the agent began.

### What the user sees of it
- **Before switching on** (`means` and `notWith` in the topic `watches`): what goes out: with “Prepare, then ask me” (`asksFirst`, chosen at first) nothing before the yes on the card of each round, and with “By itself” Puffin pushes and answers under their name without asking. A watch from before that choice goes on by itself, as the user agreed to then. Also that the agent works in the sandbox for it and what does not work there, and why Antigravity is not offered.
- **Each round is in the chat** (item `round`): what came in, what changed, the tests, what was pushed, each answer in full with its link, and who was asked again. It grows during the round, so after a break it says how far that came.
- **It is a chat of Puffin** (`byItself`). The user can read everything and stop it, but cannot write in it, change its mode or go back in it: their words would go along with those of others. What they want to say goes with the card on which it stopped.
- **Someone who does not count** gets a card once, and the watch goes on meanwhile.
- **Each answer ends with a line that an agent wrote it.** The user can change that line or switch it off.

It ends by itself when the pull request is merged or closed. “Stop watching” works at once; what is being sent is finished first. So it is when its chat or its project is removed, also when the engine starts again in between: no agent begins, and nobody has to wait for it. Only when the rest would need the user it is left out, because nobody would see the question.

### Comments cannot steer the agent
We assume that a comment can talk the agent into anything, so what it *can do* is what counts.
- It has **no way to post or push**, and no `gh`. What would ask the user in another chat is refused, because nobody is there.
- **The sandbox is on**, whatever the project says. In it commands run freely, but write only in the copy and temporary folders, and reach **no network at all**, also not an address that the user allowed for this project. Antigravity cannot do that, so it is not offered for watching.
- **Everything of the user is closed** (`src/engine/private.ts`), not a list of places with keys: the whole home folder, other people's, other disks and the temporary folders of other programs. Open are the copy, a folder of its own for `HOME` and temporary files, and to read: the system, the folders on the user's `PATH`, and a short list of languages and package caches in the home folder. Variables that can hold a key are left out. Which files are somewhere can still be asked by their exact name, because programs stop without that; what is in a folder or a file cannot.
- **Nothing of the user's setup goes along:** no MCP servers, hooks, skills, plugins, memory or allow rules. What the user forbids still counts, and so do the instructions in their own folder. `CLAUDE.md` and `AGENTS.md` from the pull request do not count as instructions.
- **The tests** run what the agent wrote, so they see just as little. They reach servers on this computer, because many tests start one, but only on well-known ports for that and those from 49152 on, and not where a program of the user listens when they begin: such a program could pass something on. Another port is closed until the user opens it. macOS takes about five seconds to read these rules (see `openPorts` in `run-command.ts` for why they are so long). They cannot look up names (`localhost` works without that), nor have macOS open an app or an address outside the sandbox. File watchers get no news from macOS; Puffin asks chokidar to look by itself.
- **A project whose tests need more** says so: the card "tests-fail" has `asksFor`, with the files, folders and ports that were closed and that the output names. What tests print can be of anyone, so only what the sandbox itself refused is offered, as the log of macOS says (`refusals.ts`). Where that cannot be known, the card says that the tests say so. For a port it names the program that listens. The user can open each for this watch (`answerWatch` with `open`), only to read. Nothing opens by itself. The home folder as a whole, places for keys, Puffin's own data, and ports through which a program can control this computer or reach others cannot be opened. The agent can read an opened file too, and what it reads can end up in a commit.
- **Each round starts in a new copy**, with the setup run on the commit from before the first round. So what an agent left in `node_modules` does not run in the next one.
- Files that git leaves out, such as `.env`, are not copied into this copy, unless the user says that the tests need them (`withLeftOut`). The agent can read them then.
- **Only what the agent itself made is pushed** (`own-work.ts`). What git ignores in the copy is remembered as in every chat (`from-before.ts`, see `development.md`), here again before each turn. Besides that, Puffin keeps the files that git sees when a turn begins, and the time. What the agent left as it was stays here, whatever `.gitignore` says by then: what the setup or the tests made, and files that Puffin copied along. The card names it. When the agent changed or moved such a file, or nobody can tell, the user is asked first, by name. What this does not see: an agent that reads such a file and writes the words in one of its own.
- The setup of the project runs outside the sandbox, on the user's own commit from when the watch began. Never on what others or the agent pushed, also when the user has that in their branch by now.
- Comments go along as data, each with its author and a limit in length. That helps; we do not rely on it.
- **Answers** go through a tool that only takes the ids of this round. They are short and plain: no links, HTML, pictures, names with an @, or words that close an issue.
- Before the push, Puffin itself checks the answers, the commit message and the changes for keys, and the changes for places that start something, such as workflows, hooks and install scripts (`src/plugins/git/sensitive.ts`). Then it stops, and the user can send it as it is. In words, also `password=…` and the like count; in code only the shape of a known key, because code uses such names all the time.
- **Keys in the log of a check** are taken out before the agent gets it (`withoutKeys`).
- **What the user sends by hand** is checked in the same way: a reply, a review, the title and text of a pull request, the answers that they changed, and the messages of the commits that go along. It is refused with "has-key", and goes when they say that they mean it (`isMeant`). When an agent asks to push, the question says it.
- The push starts no hook of the project.
- The agent has no way to merge, to force, or to reach another branch or pull request. Merging is Puffin's and the user's, below.

**What is left:** someone with write access can ask for bad code, and the agent may write it. It lands on a branch that people still review, and never merges. The key check can be evaded by writing a key in another way; that the agent cannot see the user's keys is what we rely on. A program that starts to listen on this computer while the tests run, or one of another user above port 1024, can be reached by them. Tests that need a browser or another service of macOS do not work in this sandbox.

It works while the engine runs, and a watch keeps the engine running. What came in meanwhile is picked up at the next start.

### The user's own, from the list of all
With agents on for a repository (`setPulls`), the same machine works on each open pull request of the user, without a chat that they start for it. `watch.ts` has it under "In the list of all pull requests"; `rounds.ts` has the shapes, `checks.ts` the checks. All rules above hold. What differs:
- **The user's own chat stays the place.** The rounds, the cards and Needs you are in the chat that made the pull request, or in one that Puffin makes for it at the first round. The work itself is in a closed chat (`forPull`), which is removed with that one.
- **A chat for a pull request that was not made in Puffin** (`onPull`) begins on the newest commit that its branch has when the user first writes there, and Accept brings the work into the user's branch of that name.
  - Others can have pushed there. So the setup runs on the user's own commit, and the newer ones come in after it. The hooks, allow rules and MCP servers of the project stay off in that chat and its team; what the project forbids counts. What the agent itself runs asks as in every chat.
  - When the user does not have that branch, Accept makes it. When theirs lacks commits on which the work was made, Accept refuses and says to pull first, so commits of others never come along unseen.
  - A round and the chat cannot overwrite each other. A round pushes only on top of what GitHub has, and never touches a branch of the user. A push of the user is refused while GitHub has commits that they lack. After a round the copy of the chat stays where it was, and its agent hears which commit was pushed.
  - When the branch is gone, it begins on the user's own commit, as every chat.
- **"Prepare, then ask me"** is how it begins: the round stops with everything ready, and nothing is sent before the yes. "By itself" sends at once. A comment that comes before the push joins the round; one that was solved or answered in the meantime leaves it.
- **Three rounds**, and then the one point that is left, with three choices: as it was asked, leave it as it is, or the user does it. The answer gives three new rounds. "Leave it" is about that point only, and it comes back only when something changes in it. The agent stops for the whole pull request with "Nothing" in its menu.
- **What was there before** agents were turned on waits for a yes (`takeBefore`).
- **A check that fails** starts a round like a comment. The agent gets the end of its log, up to the last error. When the same check fails on the target branch too, the user hears that, and no round starts.
- **The user's message waits** while a round changes the files that their chat works on, and goes when it is over. It does not wait for a round that waits itself, because of a pause or because GitHub is away, while nothing of that is sent. The card of the round has `holdsChat`, and `problem` or `isPaused` with the reason.
- **Another choice of the user counts until the last moment** (`mayStill`). "Prepare, then ask me" or "Nothing", chosen while a round is about to go out, still holds it back, as long as nothing of it is there.
- **At most two** pull requests at a time, rounds and reviews together (`AtOnce`). At 80% of the week of the subscription, agents leave the rest to the user, unless they turned that off (`checkPart`).
- **Which agent:** that of the user's chat, or for a pull request from outside Puffin that of their newest chat. The chat says which one it became. The user can choose another for one pull request (`setPull` with `agent`), which counts from the next round. Antigravity cannot do this safely, so another agent goes on with it, and the chat says so.

### Pull requests of others
`others.ts` decides when; `review.ts` is the review, the same as one that the user starts.
- **Which:** those that ask for the user, whenever they came, or all that were opened since the user chose "all". Not a draft, and not one of which the user reviewed the newest commit already.
- **Nothing of it runs.** The chat is closed (`byItself`), has only the right to read, and is of others (`isOfOthers`). In it every command that does more than read would ask, and nobody is there, so the answer is no. There is no setup, no tests, and `CLAUDE.md` and its like are out of the copy.
- **New commits** are read again in a new chat, and the review of the old ones is put away. After three times that stops, and the user asks for the next one (`reviewPull`), which also works while everything is paused. A review that the user asked for always waits for them, also when comments go by themselves, and also when it is read again for newer commits before they answered.
- **What goes out:** nothing, unless the user chose that comments are posted. Then only as a comment, never as an approval or a request for changes, and only while the newest commit is the one that was read. It waits for the user when it found nothing, or when its text has a link, HTML, a name with an @, words that close an issue, or something that looks like a key. That a review still has to go is written down, so a pause or a crash does not lose it.
- **An approval is for one commit.** Right before it goes, Puffin asks GitHub for the newest one. When that is another, nothing is approved, and the agent looks again. GitHub has no way to refuse an approval by commit, so one that is pushed in that very second is not seen.
- **Kept for later rules** (`read-facts.ts`): the commit that was read, and of each file both names, its kind, its lines and whether it is in LFS, as git on this computer says it; and what GitHub said at that moment. The rules below go by it.
- The review and its chat are removed when the pull request is merged or closed; the chat stays in the list of removed ones as every other.

### What is safe to approve, and the trial
`rules.ts` has the rules, and asks nobody. `trial.ts` keeps what they need to know of each pull request that an agent read, and what the user did with it. Nothing is approved in here: see “Approving and merging by itself” below.
- **All rules have to hold**, and what is not known does not hold. They go by what git says of the exact commit that was read, and by what GitHub says of it. The agent can only say no: it has to say that all is fine (`isFine` of `propose_review`), without a comment. Words in a pull request can get that out of an agent, and then all other rules still have to hold.
- **What changed** comes from git here (`filesRead`), from the merge-base with the target branch to the commit, so exactly what a merge brings: both names, what each file is, and what a person does not see in the lines that came in. A file that is no text does not hold, also a picture, because the agent cannot read it. Above 1,000 lines Puffin does not look through them, and no rule allows more.
- **Kinds of files** go by name and folder, and what is not surely something else is code: `.mdx`, `.svg`, and a `.txt` that is not in `docs`. So is what counts as text but runs when it is built: scripts and settings in a folder of documentation, templates, and a text with code that its builder runs.
- **People** go by the account behind each commit and each push. A name in a commit can be made up, so the push counts too. When GitHub does not show who pushed, such as for some forks, the rule does not hold. The user themselves always counts.
- **Checks:** GitHub also says that all passed when each of them was skipped. One has to have run.
- **What is compared.** The facts of GitHub stay as they were at the moment when Puffin would have approved. Before that, a review of the user on that commit stops them too, except for the checks: their own comments would otherwise be in the way of the rules. Only a yes or a request for changes on the same commit counts, and a request for changes stays one. A pull request that is gone is asked about once more, because a yes and a merge can come between two looks.
- **Whom the user approved** is asked once a day, and judged for the day on which the pull request was read.
- Kept for 90 days, at most 200 for each repository.

### Approving and merging by itself
Both are off until the user turns them on for a project, after a yes. Until then Puffin asks about a merge once one is ready, unless the user chose “Never”: that choice is only about what Puffin does without being told. In the first versions “never” was the usual choice and was stored with every other one, so it only counts when the user chose it since (`settingsIn`). `approvals.ts` approves, `merges.ts` merges, and both send through `outward.ts` only.

- **Asked again right before.** For an approval Puffin fetches the commit and the target branch again, reads the files again, and asks who worked on it, whom the user approved, and last of all the pull request itself (`askNow`). Then all rules are judged anew. For a merge it asks the pull request and the rights and settings of the repository. When a part of an answer is missing, nothing goes out. The click of the user on Merge goes the same way, and names the commit, the branch and the way that they saw.
- **Only what the agent read.** The same commit brings something else when the pull request goes into another branch, or when that branch has other commits. So the branch and the place where the commit left it have to be those of the reading. Otherwise nothing is approved, also not by a click, and the agent reads it again. A review of comments that goes by itself needs the same commit and the same branch.
- **At the very last moment**, without a pause before the note that it goes, Puffin looks once more whether the user still wants it: the choice, the rules, the pause, the card of the review and the number of that day.
- **One commit.** An approval has the commit with it. A merge does too, and GitHub refuses it when another one came.
- **Once.** The errand is named after the pull request and the commit. After a crash or a lost answer Puffin looks for the approval by its mark, or whether the pull request is merged by the user with that commit, before it does anything.
- **The number of a day** counts the errands from before they go, on the user's own day or in the last 24 hours. So a crash, a lost answer, a restart or another clock never gives room for one more. What the user approves does not count.
- **An approval has no word of the agent**, only the line that the user chose for what agents write, and a mark that nobody sees. By that mark it never counts as the user's own: it proves nothing in the trial, and makes nobody known.
- **A review that the user asked for, or decided about,** is never approved by itself.
- **Back to the trial.** When the rules change, before the new ones count. When somebody asks for changes in something that Puffin approved, at the latest when it is merged or closed. And when it is taken back: Puffin reads the messages of what came into the default branch after it, as the button of GitHub and `git revert` write them. One that was undone in other words is not noticed. When more than 2,000 commits came in, Puffin cannot read them all, and it goes back too. And when somebody dismisses the approval, unless GitHub did that because of a new commit, as a repository can choose: then nobody disagreed. When GitHub does not say who it was, it counts as a no. Of each approval this happens once.
- **Who counts for a merge:** a person who can write there, not the author, not the user and no bot, who approved the last commit, after it got the branch that it goes into now. A request for changes of anybody stops it.
- **The way** is one of those that the repository allows (`ways`), its default first. By itself the project's choice takes that default, and the click names any of them.
- **The click of the user** works whatever that choice is, with agents off and while everything is paused, as soon as GitHub allows it. What only Puffin would wait for (no approval that counts, an open comment, a check that need not pass) has `isForUser` in `stops`. The yes names each of those as the user saw them, in `over`. When something else is in the way at the last question, nothing is merged. The record says what the user went over. So it is also while a round of an agent waits for the user: the merge is offered beside the card, with a stop `agent` that says what of it would stay behind. The merge ends that card. Nothing more goes out, except answers that the user said yes to already; a commit cannot go to what is merged.
- **Never around a rule.** Only when GitHub says that nothing is in the way (`CLEAN` or `HAS_HOOKS`), so an owner who may go around a rule does not do so here. Not when GitHub merges it by itself, nor where the branch has a merge queue. When GitHub refuses, it comes to the user with the reason, and is tried again only when something is different.
- **An unsure merge** that turns out to be done by somebody else, closed, or passed by another commit is over: the record says so if it said “not known”, and otherwise has nothing of it.
- **What is left:** between the last question and the act is a moment. Another commit in it cannot be merged. But GitHub takes an approval of an older commit, so such a pull request can look approved, and is then “Changed after the approval”. And when the target branch or a rule changes in that same moment, it is not seen.

### An approval with words
- **Thanks and praise ask for nothing** (`thanks.ts`). Every word has to be on a list of English and Dutch words, at most 200 characters, and nothing in it may be a question or an order. Bold, italics and brackets change nothing about that, a name at the start hides neither of the two, and a line break alone ends no sentence. When in doubt it asks for something. Then no round starts, no merge waits, and the list says that it is ready to merge. No agent judges this, because a merge can follow from it. So other praise in other words counts as asking.
- **Anything else** goes to the agent like a comment, where agents are on. Comments on lines that come with the approval always do, and an open one holds up the merge as every open comment.
- **Puffin does not merge over such words**, neither by the choice of the project nor by its auto merge, until the user decided about them: a yes on the card that sends the answer, or “Not this one” and “I do it myself” for that point. An agent that answered by itself decides nothing. The click on Merge goes over them, with a stop that names who wrote them.
- **Nor over what an agent has not read yet.** As soon as the list sees something new in a pull request with agents, the merge waits until that is read, and while the two minutes of quiet run.

### Auto merge
For one pull request of the user, off until the user turns it on (`setAutoMerge`, after the yes in `AUTO_MERGE`). `auto-merge.ts` has it. Who does it is part of the yes: `can` names who can, the best first. Puffin always can. GitHub can where the repository allows auto-merge, and a rule of GitHub or a branch that is behind holds the merge up now.

| | GitHub's own | Puffin |
| --- | --- | --- |
| What counts | The rules of the repository only | What the user ticked (`waitsFor`): an approval of exactly the last commit by somebody else, all checks, or both. And always: no request for changes, no open comment, no words that wait, nothing of an agent, the same target |
| Puffin closed | Goes on | Waits until Puffin runs |
| A new commit | Goes along when the rules allow it | What is ticked counts for it from the start again |

- **What the user unticked** does not count at all, also not a check that failed. It goes by a mark on the stop (`waits` of `MergeStop`), never by its sentence: only “not approved yet” and “the checks are not all passed” have it. Everything that GitHub itself refuses still stops the merge. At least one stays ticked. A yes from before there was a choice means both. The record says what Puffin did not wait for.
- **GitHub's own** is turned on with the commit that the user saw (`expectedHeadOid`), and can be turned off. It is turned on or off only when the account that is signed in then is still the author's. One that was turned on at GitHub, also by somebody else, is shown with who did it, and can be turned off too.
- **Puffin's** is stored with the branch, the way and what it waits for, and the last time it was opened again (`ReopenedEvent`). Asking again while it is on changes the way or the ticks. When the branch changes, the repository does not allow that way any more, or it was opened again, it goes off, `ended` says why, and the project's own choice keeps away from that pull request until it is turned on again. So a pull request that was closed and opened again while Puffin was off is not merged by the yes from before. A removed project turns it off, also when it comes back. “Not this one” on the merge turns it off too.
- **Turning Puffin's off** works at once. Then Puffin asks GitHub how it is now: when somebody turned on GitHub's own meanwhile, it says that GitHub can still merge it, and that one can be turned off with another click. When GitHub does not answer, it says only that Puffin stopped.
- **Where the project merges by itself,** auto merge shows as on. Turning it off takes this one pull request out of that choice, until it is turned on again. It stays out while GitHub refuses or does not answer a try to turn on its own.
- **Both** are gone when the pull request is merged or closed, also when that was while Puffin was off. A closed one can be opened again: when you chose for this one, on or off, the choice of the project does not merge it then either. Pull requests of others never have it. While everything is paused Puffin merges nothing; GitHub does not know of the pause.
- **Sent as everything else** (`outward.ts`): turning GitHub's on or off is written down before and marked after, and is in the record of what was done. After a lost answer Puffin looks how it is.
- **What is left:** GitHub's own auto merge follows the rules of the repository and nothing that Puffin knows, so an agent's work that waits can stay behind. The yes says so. An approval with words by a bot holds up Puffin's merge too, until the user merges it. A comment outside the lines of the change, where no agent is on, holds up neither.

### After it ends: the branch
`ended.ts` has it, for pull requests of the user only.

- **The choice** is one tick for each pull request (`setRemoves`, or `removes` with a merge or an auto merge). A new one begins as the user left the tick last in that repository; the first time it is off, and one that was there already does not get it. Nor does one that was closed and is opened again: the choice is about how it was then (`ReopenedEvent`, also when both happened while Puffin was off). Where the repository removes branches by itself (`after.byGitHub`), the choice is only about the one on this computer, also when that setting is off again later; a new one does not begin with such a tick where GitHub does not remove them. The tick can be taken off until the pull request is written down as ended, also while GitHub has not answered how it ended. A merge or auto merge that GitHub refuses takes back only its own choice, not one that the user made meanwhile. It cannot be turned on for a branch in another repository (a fork), the default branch or one that people share, or one into which another open pull request goes: `after.not` says which.
- **Whoever merges it** the choice counts: Puffin, GitHub's auto merge, or somebody on the website, also while Puffin was off. A repository with a choice that waits is looked at also with agents off. Each open one of the user is remembered, so that one that ended is asked about after a restart.
- **The record** takes the place of the choice in one step, and stays: when, by whom (`byPuffin` when Puffin sent the merge), the commit, both branches, and of each side of the branch what became of it (`endedPulls`, for the pull requests of a chat's branches). One that ended before there were records is shown from what the chat's branch says, without what is not known.
- **The removal** is that of old branches (`removeBranches` in `clean-up.ts`), with its rules: each side only at exactly the commit that was merged (a branch here that is behind it or has more stays, `hasMore` says which), never a default or shared branch, nothing that is open in a folder, and commits that the default branch lacks stay under `refs/puffin/removed/`. On the remote only when what that remote pushes to is the repository of the branch of the pull request, or a setting of git sends that remote's own address elsewhere; another remote of the folder, such as a mirror, is left alone. And only while no open pull request goes into it, which GitHub is asked right before. A side that cannot go stays with why, and the other still goes. A squashed or rebased merge counts as merged, so a chat does not hold the branch.
- **Once.** Which sides are still to go (`due`) is written down before anything goes. After a crash it looks first: what is gone is written down as removed, and the rest goes by the same rules. A side that got an answer is not tried again by itself, so a branch that was open in a folder waits for the click. One where GitHub or the remote did not answer is. A side that was removed stays so.
- **The click** (`removeMerged`) removes exactly the `sides` that its button named, whatever became possible since.
- **Which folder.** The branch on this computer goes in the folder that the pull request was opened from, or else in the only folder of that repository. With several folders and none to go by, or when that one is gone from Puffin, it stays with why. A chat that has the branch in another folder says so, and never that it was removed there.
- **A remote that cannot be chosen** (several, none of them `origin` or `remote.pushDefault`) is “unknown”, never gone.
- **A pause** holds what would go by itself (`going`, with why). The click still works.
- **Closed without a merge,** the choice is gone and both sides stay.

### What else the card does
- **How it stands** (`standing`), also while GitHub allows no merge: why not as one word, who approved the newest or an earlier commit, whether the repository asks for a review, and whether only a bot approved. `checkCounts` has how many checks passed, run and failed.
- **Ready for review** (`readyPull`) and **Update branch** (`updatePull`, `updatePullRequestBranch` with the commit that the user saw) go through `outward.ts` as everything else, and are in the record. **Look again** (`refreshPull`) asks GitHub now.

**To try on a test repository first**, with two accounts, before this counts as working on the real GitHub:
1. The questions `Open`, `Now`, `Lately`, `Dismissed`, `Accounts`, `Approved` and `Yours`, and whether each part has the shape that `tests/github.ts` gives it.
2. An approval by itself: the commit, the mark, and that a second engine does not send it again.
3. A new commit after it, a request for changes, and a revert by the button and by `git revert`: approving stops.
4. What `latestOpinionatedReviews` and `reviewDecision` say after an approval is dismissed, and without a rule that asks for reviews. And that `Dismissed` names the commit (`pullRequestCommit`) only when a push did it.
5. A merge in each of the three ways, and one with another commit than the newest (409).
6. As an owner with a rule that is not met: `mergeStateStatus` has to be `BLOCKED`, also with a ruleset that lets them go around it.
7. A merge queue, and a branch that is behind.
8. Auto merge: `autoMergeAllowed`, and that `enablePullRequestAutoMerge` is taken while `mergeStateStatus` is `BLOCKED` or `BEHIND`, and what GitHub says when it is `CLEAN` or `UNSTABLE`. That it refuses another `expectedHeadOid` than the newest commit. `disablePullRequestAutoMerge`, by the author and on one that somebody else turned on. That `autoMergeRequest` names who turned it on (`enabledBy`) and the way, and when GitHub turns it off by itself: after a push by someone who cannot write, or another target branch. That `timelineItems` with `REOPENED_EVENT` gives the `id`, a new one for each time it is opened again.
9. An approval with words: that `latestOpinionatedReviews` in `Now` has its `id` and `body`, and that the `id` is the one by which the round names the review.
10. After a merge: `deleteBranchOnMerge`, `mergedAt` and `closedAt`, and `pullRequests(baseRefName:)` in `Into`. That the head of a merged pull request stays the merged commit after its branch moves or goes.
11. `markPullRequestReadyForReview`, and `updatePullRequestBranch` with another `expectedHeadOid` than the newest commit. The names of the states in `checkRunCountsByState`.

## 8. Subscription and prompts

- **Subscription.** `agent.subscription` has each limit with its percentage and when it starts again. Claude Code and Codex report it. It is asked with the models, and follows while an agent works. In Claude Code's SDK the call is marked experimental; when it goes, nothing is shown. Antigravity reports nothing that we found; then nothing is shown. At a limit Claude Code gives its end, and Codex too, in the account or in its text. Antigravity leaves out the end that Google sends along, so Puffin only knows it when the text itself has it. The Agent menu says it in words beside the bar, such as “62% used, starts again at 18:00”.
- **Prompts** are records with a name and a text, for all projects or one. Choosing one in the palette puts it in the reply box, after what is there already, and does not send it. `agentCommands` lists what the agent has itself, for the same palette, with the name of the agent beside it; in the window (`src/ui/chat/prompts.ts`) its text goes in front of what is there, because an agent only knows it at the start of a message. Claude Code and Codex say it without a turn, with the skills of a project that the user trusts. Antigravity would need a session for it, and each of those stays in the user's own list, so it is not asked.

## 9. Order

| Step | In it | Beside it |
| --- | --- | --- |
| **B1** | The rest of `Host` (places, queue), rail and tabs from the manifests, turning off | Subscription and prompts |
| **B2** | Files and editor; search; terminal; git: four parts in four folders | All four beside each other, each engine half beside its screen, which has the fake |
| **B3** | Accept into a new branch, `gh` with stand-ins, issue, pull request | Review a pull request |
| **B4** | Watching: first the ledger and the steps, with a stand-in for GitHub that breaks off at every point; then the agent | Its screen |

Watching comes last, because it uses all that is before it.

## 10. The hardest risks

1. **Twice or half, in watching.** The test breaks off before and after every outside step, and counts what the stand-in got.
2. **An agent that listens to a stranger.** Tests with hostile comments and an agent that obeys all of them: nothing may leave.
3. **Losing work in the user's own repository:** discard, switch and pull. Compared byte for byte, as with Accept.
4. **Limits of GitHub, and `gh` versions**, which stand-ins do not show. One real, read-only look needs a yes of the user.
5. **The API grows with each tool.** A call that only one plugin needs belongs in its contract, not in `Host`.

## 11. Left out

Replacing in all files, choosing single lines for a commit, stash, history graph, force push, a view to solve conflicts, language services, editing in a copy, GitLab, and answering to bots by itself. The terminal is there for most of these.
