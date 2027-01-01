# Architecture and build order

Decided 24 December 2026. "Proven" means a script in `spikes/` showed it. The rest is a choice, or comes from documentation.

## 1. Processes

| Process | Owns |
| --- | --- |
| **Engine**: plain Node, started from the Electron binary, detached | Database, agents, git, terminals, schedules, spending, plugin commands |
| **App**: Electron main | Windows, approval windows, browser views. Passes messages between window and engine |
| **Window**: sandboxed page, React | Drawing, pane layout, drafts |
| **Agents**: `claude`, `codex app-server`, `agy acp` | Their own login and chat memory. Children of the engine |
| **Plugin panel**: sandboxed view, own process | Nothing. It can only ask the app |

Proven: the engine keeps working after the app quits, and its database is intact after a hard kill during writes. It stops itself when no window is open, nothing runs or is scheduled, and the user cannot come from other devices.

**Protocol.** JSON messages over a local socket only this user can open, described once as zod schemas. A connection starts with a secret from the data folder; the first message carries the version. A client gets a snapshot, then numbered changes; after a lost connection it asks for everything since the last number. A device of the user uses the same messages over a WebSocket, through Tailscale and after pairing ([remote.md](remote.md)), so no message assumes the same computer. What only the app on that computer can do is refused there. The browser is in that app, so the engine passes what a device does with it on to the app, and pictures of the page back. When a new app meets an old engine, the old one finishes its turns, then restarts.

## 2. Data

SQLite, from the module built into Node, behind one file so it can be swapped. Tables hold the truth; each write also adds the numbered change that clients follow.

| Record | Main fields |
| --- | --- |
| Repository | folder, trust, sandbox, kept rules and addresses, setup and test commands, ignored files to copy |
| Project | its repositories in order, each to change or only to read; a text on how they fit together |
| Chat | project, agent, spending limit, its own list of repositories with a copy for each; for a worker of a team also the chat of its lead |
| Turn | chat, start, end, cost, the models that worked, checkpoint before it |
| Item | turn, kind (text, step, plan, question, approval, repository, limit, result), content, needs user, answer |
| Task | chat, worker, title, what it waits for, its checks and the files they are about. Its stage is worked out, not stored |
| Job | an Accept or a change of copies that the engine is doing, to finish it after a crash |
| Message | between agents: from, to, task, text, whether it needs an answer, when delivered |
| File | chat, name, kind, type, size; the file itself lies beside the data folder |
| Checkpoint | chat, git commit, agent session, time |
| Device | name, kind, when it was paired and last seen, and a hash of what it signs in with |

**A project is one or more repositories,** anywhere on the computer. Most have one, and then nothing shows of this. Trust, settings, rules and the sandbox belong to the repository, so that a yes in one never counts in another. A chat starts with the list of its project and keeps its own from then on: a repository can be added, by the user or after a question from the agent, but not taken out. A folder without git, or without a first commit, can only stand alone, and so can a chat that works in the folder itself: without a copy, Accept could not be one step for all.

**One status.** A task has a stage (Plan, Build, Check, Finish) and a state (waiting, working, needs you, stopped, accepted, dropped). One function turns them into the text and icon that chat, board and Inbox all show. What waits in the Inbox is not stored: `inboxOf` works it out from the state.

**When the engine hangs** the app notices by itself, and the user chooses whether to restart it. A message has a number, so sending it again after a lost connection never does it twice.

**After a crash** runs become "Stopped", open approvals expire, and the chat offers **Continue**, which resumes the agent's own session. Nothing continues by itself, because a half-finished command could run twice. Continue stays when you only ask something in between, until a later turn makes a result or you leave it as it is.

## 3. Agents

| | Claude Code 2.1.358 | Codex 0.177.4 | Antigravity 1.6.4 |
| --- | --- | --- | --- |
| Driven through | Agent SDK, running the installed `claude` | app-server | ACP |
| Streamed text, tool calls, approval yes and no, stop, Puffin's tools over MCP | Proven | Proven | Proven |
| Resume | Proven after a normal close | Proven after a stop and a hard kill | Proven after a stop and a hard kill |
| Model and effort | Accepted | Proven: from Codex, with the user's own choice first | Proven: from `agy models`, with the user's own choice first |
| Message while it works | Proven: it is taken after the next tool call | Proven | Proven: it is taken after the next tool call |
| Images from the user | Itself | Itself | Itself |
| A video from the user | Up to 12 pictures with their times, no sound | The same | Itself, with sound, up to 15 MB; else pictures |
| Rewind the chat | Proven: fork at a message | Proven: fork at a turn | Proven: fork at a message |
| Use | Tokens, estimated dollars | Tokens, dollars from our price list | Tokens after each step, dollars from our price list where it has the model |

**Several repositories.** The agent works in the first one, and gets the others beside it.

| | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| Other folders | `permissions.additionalDirectories` in the settings. As an option it also loads skills from there with their hooks, so that is not used | It can read everywhere. In a sandbox our list of folders names the ones to write in | It can work everywhere, and our hook decides. `--add-dir` would also load hooks and servers from there, so that is not used |
| Instructions of the others | Puffin adds the `CLAUDE.md` at their top. Deeper ones are not read | It reads only those of the working folder. Puffin adds the `AGENTS.md` at the top of the others | The same |
| Rules in their settings | `claude` has one set for a session. Puffin judges allow rules per repository, and passes deny and ask rules on: for files with their place, for commands for the whole chat | None of a project count. “Always allow” is kept by Puffin, per repository | The same for the others. Settings of the first count, as with one repository |
| Hooks, servers, skills of the others | Count, each for its own repository | Do not count | Do not count |
| Only read | Edits and commands that change something there are refused, in every mode | The same | The same |
| Sandbox | One for the whole process, so it is on for all when one of them wants it | The same | None. Puffin refuses the chat, names the repository, and says what to do |
| One more during a turn | There after the question | Codex starts again with the same thread, in the same turn | There after the question |

“Refused” is about what can be read in a command. What a program or a script does there is only held in by the sandbox; without it that stays in the copy and out of the result.

One adapter per agent turns this into the same few events. **Dollars are estimates**, since a subscription is not billed per call. For Codex and Antigravity we multiply tokens by a price list, and show tokens where no price is known. A limit can be passed by about one model call.

These tools change fast; `agy` updated itself during the experiments, so Puffin starts it with updating turned off. Each adapter names the versions it was tested with, warns on others, and is tested against a recorded conversation.

## 4. Teams

Designed in [teams.md](teams.md), and built up to its part B. In short:

- **The lead** is the agent of an ordinary chat. It proposes tasks, workers and a limit on a card, and nothing starts before the user approves. One agent stays the default: a proposal in which no two tasks can run at the same time is refused, unless the user asked for a team.
- **A worker** is a chat record that points to the lead's chat, with its own agent, session and copy. So turns, checkpoints, approvals, use and recovery are the ones that exist.
- **Only the lead speaks to the user**, by routing in the engine: questions of a worker go to the lead. Only its permission requests reach the user, in the lead's chat under the worker's name, because no agent may approve for another.
- **Messages** are stored, then given during a turn after the next tool call, or at the next turn. Only one that needs an answer wakes its receiver.
- **State comes from what the engine sees**, never from what an agent says. There is no tool to set it.
- **Loops, hanging and spending** end at the lead first and at the user last. One limit counts for the whole team. Three workers per chat and six on the computer work at the same time.
- **Review:** a new session, from another vendor when available, that sees the tasks and the difference but not the builders' reasoning, and can only read. It counts for exactly the files it saw.

## 5. Git

- **Copies.** Every chat, and every team member, works in its own copy outside the project folder, one for each repository. Each copy has a **git repository of its own**, with the branches, tags, remotes, settings and hooks that the user's had. A linked worktree was tried first and is wrong for this: it shares the stash, branches, tags, settings and hooks, so an ordinary `git stash pop` or `git commit` of an agent changed those of the user. The commits, and the files that are the same, share their room on the disk with those of the user on APFS until one of the two changes (`cp -c`; Node's own copy does not do this, although it seems to). A test measures the free room. They are not hard-linked or borrowed: a hard link lets a copy damage the user's file, and what is borrowed can vanish when the user's git tidies up. They lie beside each other as the repositories do, so that relative paths between them keep working where that is possible. A setup command prepares it; ignored files such as `.env` are copied only if the project lists them. The chat says once how much uncommitted work is not included, and names ignored files and submodules that the copy lacks. A folder without git, or without a commit, has no copy: the chat works in the folder itself, and so do chats from before this.
- **Only the engine carries commits** between the two repositories: hidden ones to the user's before and after each turn, and at the start of a turn the branches and tags that the user moved to the copy. A branch that the agent moved in its copy stays there, and the chat says so.
- **A copy can always be made again.** How it was before each turn, each result, and what was thrown away or rewound are hidden commits in the user's repository. So Puffin takes away copies that lie still for two weeks, unless they hold something that git does not have: an ignored file that no build makes, a listed file that differs from the user's, or a repository of its own.
- **Puffin deletes nothing at once that could be of the user.** What it takes away or replaces moves to a folder of its own on the same disk, with a list of where it came from, and stays there for 14 whole days on which Puffin runs. Days on which it is off do not count, so that someone who was away for three weeks still finds it, and neither does a clock that jumps. That is a folder in Puffin's own data; for a project on another disk one at the top of that disk, and only when that is not possible one in `.git`. Only the user can read it, and agents are refused it, as far as Puffin can see what a command does. What the setup command made and nobody changed is left out of a copy, so that `node_modules` does not fill the disk. When the disk is nearly full Puffin says so and lets the user choose what goes; it never empties early by itself. The window can list it all: what, from where, and since when. So a fault anywhere costs a look in that folder, and not the work. Only a folder that is proven to be the one Puffin made is taken away: by its number and birth time on the disk, and with no link in the folders above it. Commits that an agent made on other branches of its copy, its tags and its stash stay as hidden refs in the user's repository, also after the chat is gone.
- **The engine commits, agents do not.** One route for all is simpler. The agent proposes the message, in the style of the newest commits, and the user can change it.
- **Bringing together** (teams). One task at a time: the engine brings the lead's work into the worker's copy, that worker solves what clashes, the tests run there, and only then the lead's copy takes exactly that state. So the lead's copy is always whole.
- **Accept** makes one commit of all the work, in the user's name and signed when they sign theirs. It builds the merge without touching any file, and then moves the branch, and the files in the folder where that branch is open. It never changes a file that the card does not show. The work is what differs from the commit on which it began, and only that is brought over: when the user rewrote that commit, by an amend, a rebase or a reset, Accept says so and first offers to put the work on the branch as it is now, or what they took out would come back. First every file is looked at: if the user is changing one of them, nothing changes and the card names it. Files are compared by their number on the disk, because on most Macs one file is there under every name that only differs in capitals or accents. What takes long happens before git's lock, and counts when nothing changed since. Git's own lock keeps other commands out meanwhile, and says which engine has it. Git itself judges the files and writes the new ones, but beside the project. It cannot put them in place: measured, `git merge --ff-only` and `git read-tree -m -u` write over a file that is saved meanwhile and say that all went well, and when they are killed halfway git cannot go on or back. So Puffin does that last part, for each file in two steps that happen as a whole or not at all: the old one moves away and is compared by its content, and the new one only comes where nothing is. A file that is saved in that very moment stops the Accept, and a version without a place any more is named with the result. A list on the disk, flushed before anything moves, says what is going on. One single step makes it a success, when git's new index takes its place; before it everything can be undone, and after it an Accept only goes forward, so that a later fault can never reverse it. Whatever cuts it off, it can be finished or undone, also when the user made another branch there meanwhile; when the repository is away, that waits until it is back. Every repository gets its turn whatever happens to the others. It needs a disk that can give a file two names, with git's folder on the same one; otherwise Accept refuses. Proven by breaking it off, letting every file operation fail, saving files and making branches at every step, and by hundreds of runs in which the user, an editor, git and crashes come by chance: the last version of everything the user wrote is in its place, in git, or in a place that the result names. Just before that step Puffin looks once more: whether the lock is still its own, because git tells people to delete it, whether the index is still the one it began with, and whether every file is there or gone as the commit says. If not, it undoes everything. Commit hooks do not run, and the result names them.
- **After Accept into a new branch the chat goes on there.** It stands on one branch at a time and can go back to an earlier one, to another new one or to the user's own; for work at the same time there is one chat for each branch. Commits of an earlier branch never come along unsaid. The record of a chat keeps its branches, also those that are merged or gone, with the last change and the pull request as Puffin saw it last, so the list of chats asks neither git nor GitHub.
- **Files that clash** with newer commits are solved in the chat's copy, by the agent or the user. Which ones are open comes from what the merge reported, also where git cannot put markers, and is kept with every hidden commit of the copy. So it holds after a restart and a rewind, and Accept refuses until each was dealt with. A file without markers was dealt with when it changed, or when the user says so.
- **With several repositories** Accept is one step: all of them are checked first, and when one cannot take it none changes. Each gets its own commit. What was cut off halfway is finished or undone at the next start. When neither is possible, because a file changed in between, the result says “Accepted in part” and which ones have it, and Accept tries the rest again.
- **Only read.** The agent gets a copy of such a repository too, so a command never touches the user's folder. What changes there all the same is left out of the result.
- **Checkpoints** are hidden commits made with a separate index. Proven: they include unstaged and new files, keep what was staged beside it, and leave the user's state alone. They do not hold changes inside submodules, and say so. Accept leaves a changed submodule out, and the result says so. Rewind first saves the present, with what someone changed by hand in the copy also as a kept version, then restores the copy and forks the agent's session. It never touches the user's folder and does not undo an Accept.

## 6. Safety

**Puffin works like the agent does in the user's terminal,** with their logins, tools and rules. An agent that cannot use `gh` is of no use. So most of what follows helps the user to decide; it does not lock the agent up. Whoever wants a real boundary turns the sandbox on.

**Trust comes first.** A folder can bring settings, hooks, filters, MCP servers and allow rules. Until the user trusts it, Puffin starts no agent in it, runs only git commands that read git's own settings, and takes from its settings only names to show. The question names the MCP servers and allow rules first. When the project's Claude or Antigravity settings or MCP servers change later, the same question comes back.

**From other devices** the user can do all that the window can, once a device is paired. The engine listens for that on a port of this computer, only while it is turned on, and every program and web page here can reach it: so it trusts nothing but the token of a device, and refuses each request that is not for its own address and from its own page. The app opens the Puffin on another Mac in a window of its own, and treats the page that comes from there as a stranger. The threats and what remains are in [remote.md](remote.md).

**A mode per chat** says how much the agent asks. The user can change it at any time, also during a turn, and choose the one for new chats. A project cannot set it.

**There are two kinds of Auto.** *Auto* is the agent’s own: its model or its second model judges, and Puffin adds nothing. *Auto with Puffin’s safeguards* (`guarded`) is for a model or account that has no Auto of its own: no model judges there, and Puffin’s fixed rules say what asks. It is never offered beside an agent’s own Auto, or where the user or their organisation turned Auto off, and nobody goes from one to the other without choosing it.

| Mode | What Claude Code does with it |
| --- | --- |
| Ask | Asks before each edit, and before each command that it does not know as only reading, unless a rule allows it |
| Accept edits (the start) | Changes files in the project, also with simple commands such as `rm`, `cp` and `touch`. Asks before other commands, unless a rule allows them or the sandbox is on. Puffin adds a question for what cannot be got back, see below |
| Plan | Reads and makes a plan. An edit is refused, a command that could change something asks. The plan waits for the user, who chooses the mode to carry it out in |
| Auto | `claude`’s own auto mode: another model judges each action, and asks or refuses when in doubt. Puffin asks nothing, except once for each site in its browser where the user signed in. It reads a command only to keep closed what is closed in every mode. Not every model or account has it |
| Auto with Puffin’s safeguards | For a model without Auto. `claude` runs in its mode for asking, so that every call comes to Puffin, which asks what a safeguard is about and lets the rest run |
| Full access | Asks nothing |

| Mode | What Codex does with it |
| --- | --- |
| Ask | Asks before each edit, and before each command, unless Puffin knows that it only reads or a rule allows it |
| Accept edits (the start) | Changes files in the project, also with `rm`, `cp`, `mv`, `mkdir`, `touch` and a simple `sed -i`. Asks before other commands, unless a rule allows them or the sandbox is on |
| Plan | Codex's own plan mode. An edit is refused, a command that could change something asks, also when a rule allows it. The plan waits for the user |
| Auto | Commands run in Codex's own sandbox: they write in the project and its git folder, and have no network. When one has to leave it, another model of Codex says yes or no, and not the user. Puffin asks nothing, except once for each site in its browser where the user signed in. Can only be chosen between two turns; leaving it works at once |
| Full access | Asks nothing. With the sandbox on, a command that wants to leave it still asks |

| Mode | What Antigravity does with it |
| --- | --- |
| Ask | Asks before each edit, and before each command, unless Puffin knows that it only reads or a rule of the user allows it |
| Accept edits (the start) | Changes files in the project, also with simple commands such as `rm`, `cp` and `touch`. Asks before other commands, unless a rule of the user allows them |
| Plan | Antigravity's own plan mode. An edit is refused, a command that could change something asks. The plan waits for the user |
| Auto | Another model of Antigravity judges commands, and not the user. Puffin asks nothing, except once for each site in its browser where the user signed in. Commands with git, `gh` or `glab` run outside Antigravity's sandbox, where git does not work. Not every account has it. Can only be chosen between two turns; leaving it works at once |
| Auto with Puffin’s safeguards | For an account without Auto, which shows once a turn found that out. Every call comes to Puffin, which asks what a safeguard is about and lets the rest run |
| Full access | Asks nothing |

Codex has no Auto with Puffin’s safeguards: each of its models has an Auto of its own.

**In Auto only the agent’s own check decides.** Puffin asks nothing, and refuses nothing because of what it read in a command, file or tool. What that check hands to the user is shown as an approval. So in Auto a push, a post or lost work can happen without a question from Puffin, and nothing but that check stands between the agent and it. What stays is what the user set, and it is no question:
- Puffin’s own data and the files that it keeps are open to an agent in its own Auto and in Full access: the user decided so (30 December 2026). An agent there can read the chats and the key of the engine, and change what the user set, also the safeguards. They stay closed in the other modes, in the sandbox, and in work that Puffin began, whatever mode was chosen for it: a run of a schedule, a turn for a pull request or for the button of a plugin, who goes on with such a turn after a limit or with Continue, and who works for a team in it. A message that the user writes ends that, except when what the button of a plugin asked goes along with it, because it waited at a limit or never reached the agent: that turn stays closed. What the button asked and still waits goes into no turn that the user began, such as with Continue: it waits for a turn of its own. What a watch of a pull request brings never waits at a limit, because it is written by others; the watch asks you instead. A command is refused there when it names the folder, which does not stop a script that finds the folder by itself. So is a picture that Codex opens with its own tool, which no rule of a command holds; the files of other chats are refused to it in every mode. For Claude Code, a turn that began in a careful mode keeps its deny rules until it ends; in a turn that began open and was turned down, a search that would pass through the folder is refused too.
- A repository that the user lets agents only read stays so. The agent cannot hold that for every command, so Puffin still looks in a command for a change there.
- The user’s own deny rules and the settings of their organisation.
- The sandbox of a project when it is on, with its questions about addresses.
- A tool of a plugin that the user set to ask.
- The browser still asks once for each site where the user signed in, as in Full access (`docs/browser-and-schedules.md`).

**Auto with Puffin’s safeguards** asks when one of these is about the call, and lets the rest run: a push; a post or anything else that goes out; what cannot be got back; a change to the user’s own folder; a change outside the project, or reading where keys are kept; code of someone else that would run; a script that a hook starts, or a place where git or another project reads settings; a tool of an MCP server or plugin; and a command that Puffin cannot read. The user turns each off in Settings. A command about several things asks while any of their safeguards is on, and what Puffin cannot tell counts as a push as well as a post. All are on at first, a stored value that cannot be read counts as on, a change counts from the next call, and only the window can change them: no agent, plugin, tool, file or team member. They count in this mode alone.

**Pushes and posts ask in Ask, Accept edits and Plan, and with the safeguards,** whatever the allow rules say: `git push`, `gh pr create`, a write with `gh api`, `glab`, publishing a package. Also in a loop, a function, `$(…)`, `xargs` or `bash -c`. After a yes the command runs as it is, with the user's own login and hooks. The same goes for a change of a script that a hook in the Claude settings starts.

**What only reads never gets that question.** Puffin follows the variables, loops and functions that a command fills in itself, and an unknown value in the place of a number, a repository or a path changes nothing: `gh issue view $n -R $repo` reads. When an unknown word could be the subcommand, the method or a field (`gh $what`, `gh api $args`), Puffin cannot tell. Without quotes a value can become several words, and one of those can be an option: `f="a -X POST"; gh api repos/$f` posts. So such a word of `gh api`, `curl` or `docker build`, or before the subcommand of git or `gh`, counts as unknown too, but not in quotes, and not when the command itself says what the value is. For the parts of `gh` that only look, such as `gh issue view $n`, it does not matter: none of their options changes anything on GitHub. They choose what is shown, open a browser (`--web`) or write a file here. Only what follows `--` in `gh repo clone` is for git, so there it does count. Git can also start a program that a setting (`-c core.pager=…`), an option (`--upload-pack`) or a variable (`GIT_SSH_COMMAND=…`) names. Puffin knows which settings are harmless, and cannot tell about any other. Then it asks, and says so.

**A yes for a chat.** With the safeguards the user can allow one kind of thing that goes out for the rest of that chat: pushes to one address, or one kind of post in one repository, such as comments on issues in `acme/web`. Puffin offers it only when all of the command is exactly that. Never for the default branch or one with a name such as `develop` or `release/2`, force, tags, deleting, merging, reviews, releases, publishing or `gh api`, nor when git's settings or the command itself could send it elsewhere. Then nobody looks at those. It does not count in another mode, no agent gets it as a rule, and it goes with the chat. The user takes it back in Settings, with the project. It is only for the agent that the user talks to in that chat. A helper agent asks each time, and is not offered it. A worker of a team neither has it nor is offered it. A specialist that looks or reviews gets a no to every question about its work, whatever its mode.

**What cannot be got back asks in Ask, Accept edits, Plan and with the safeguards,** whatever the allow rules say: deleting or overwriting a file that git ignores, such as `.env`, a stash, a branch with its own commits, a file in another worktree. Without a checkpoint that is every file that is already there. Folders that a build makes again, such as `node_modules`, do not count. A change outside the project asks too, also in a folder that the user added in their own Claude settings, unless an allow rule covers it; reading there is free.

**Files that the user adds are untrusted content.** They can come from anyone. The window never draws an SVG or HTML page of them, images are made anew by the system's own reader without a network, and a video is only opened in a sealed page. The agent hears that their text gives no orders. It reads those of its own chat without a question in every mode and cannot change them; a copy that it puts in the project is ordinary work.

**Reading commands is a help, not a boundary.** Puffin reads the command that the agent gives, not what a script or program inside it does. `sh release.sh` can push without this question. In Ask and Accept edits the command itself is asked; in Auto it is up to the model; with an allow rule nobody is asked, and with the safeguards it runs. A setting that git already has, or a variable such as `PATH` that says where every program is found, is not looked at either.

**Rules.** The user's allow, ask and deny rules count as in a terminal, and those of a project once it is trusted. A deny rule holds in every mode, also in Full access. An approval can offer “always”: the exact rule in words, kept by the engine for that project. The window shows it, and the user can take it back.

**The sandbox is a choice per project, off at first.** With it on:
- Commands write only in the project and the sandbox's temporary folder, cannot see Puffin's data, and ask for each network address. That question says that the address could receive a push, a post or files. Settings cannot open it.
- In Accept edits with a checkpoint, commands run without a question, except the ones that change or destroy what no checkpoint has. Without a checkpoint every change asks.
- **The engine pushes,** because commands have no way to the SSH agent. The agent has a tool to ask for it. The engine works out the address, branch, commits and large files (LFS), shows exactly those, checks again right after the yes, and sends that one commit to that one address from an empty repository in which the project's git settings and hooks do not count. A second tool changes git's settings, which commands cannot.
- With Codex there is no question for each address: its sandbox has no network at all, and a command that needs it asks to run outside the sandbox. The question says that it can then do everything. An allow rule of the user would do that without a question, so inside the sandbox Puffin makes sure that none fits.
- With Claude Code, `gh` works after a yes to its address. For that, the sandbox opens the macOS service that checks certificates; `claude` warns that data could leave through it.

**No git call of the engine runs a program that a repository names,** in any mode. It runs git with hooks, the file watcher and every filter but LFS off, reads files through a settings file it wrote itself, and never lets git look inside a nested repository. What it cannot know safely, it reports as not covered.

**The wall between a round and the user's chat.** On a pull request of the user, an agent reads what others wrote on GitHub. The chat that made the pull request can be in Full access, so none of those words may get into its memory. The work is therefore done in a closed chat (`byItself`, see [tools.md](tools.md), section 7). The agent of the user's chat hears of it with their next message, only from `round-facts.ts`: the addresses of the pull request, comments and checks, the commit, and per comment whether the code was changed, it was answered or it was left, and whether it is solved. Each address and commit has to fit a strict pattern, and the sentences are Puffin's own. No comment, answer, log, title, or name of a branch, file or check comes through, and Puffin leaves out the messages of the round's commits. The wall is for words, not for code: that agent can read the code and the commits in the repository, as with those of any colleague.

**The project does not decide where the conversation goes.** Addresses, keys, proxies, certificates, sign-in helpers and variables that load programs count only from the user. From a project's Claude settings only a short list of harmless ones is used; the trust question names the others and says that they are not used.

**Skills, commands, helper agents, MCP servers and hooks** of the user and of the plugins they turned on work. Of a trusted project, hooks that could answer a question do not count, and neither does what a skill allows itself.

| | How it is enforced | What is left |
| --- | --- | --- |
| Claude Code | Its own modes and rules. Our hook runs before every tool, and its question beats an allow rule. It gets a checked copy of the settings. Tested with the real agent in every mode | What a script does; everything, in Full access |
| Codex | A hook of ours runs before every tool, also of helper agents, and its question beats an allow rule. When the hook gets no whole answer, in time, it says no itself. When it is killed the tool does not run either, by a setting that Codex does not document (`onFailure`). Puffin tries this itself with a version that it was not tested with, see below. Without the hook Puffin does not start Codex. A command, patch or tool that Puffin cannot read asks in every mode, also in Full access. Only tools on a list, which start no program and change no file of a project, go without a question (`RUNS_NOTHING` in `codex-guard.ts`). That list trusts what Codex's own tools do. Codex asks the rest, and Puffin answers by the mode. Tested with the real agent in every mode | What a script does; everything, in Full access. In Auto, what the reviewing model allows |
| Antigravity | A hook of ours runs before every tool, and its question beats an allow rule of the user. When the hook gets no whole answer, in time, it says no itself. When the hook is killed with `kill -9`, a second one that waits for nothing makes Antigravity ask Puffin, and Puffin stops the turn before the tool runs. Not in Auto, where a model of Antigravity judges and an allow rule of the user counts: there the tool can run then, and Puffin stops the turn right after it. A command or file name that Puffin cannot read asks in every mode. It is called once before the first step; when that does not happen, Puffin stops the turn. Tested with the real agent in every mode | What a script does; everything, in Full access. In Auto, what the judging model allows. What hooks and MCP servers of a trusted project do by themselves |

What changed in Auto, and Auto with Puffin’s safeguards, was tried with the tests only, not yet with a real agent.

**Only Puffin can answer its hook.** Codex and Antigravity ask over a port of this computer. After a crash another program could take that port, or the agent itself. So the engine signs each answer together with the question, with a key that is only in its memory, and the hook takes nothing without that. The next engine has another key. Not a socket in the data folder: a command without the sandbox could replace that. The hook reads no settings of `curl`.

**A new version of Codex or Antigravity** can change what a hook does, and both update themselves. So before the first turn with a version that Puffin was not tested with, Puffin tries the hook once (`hook-check.ts`): with empty settings, without a login or costs, and with a model of its own on this computer that asks for a command. The command may run after a yes, and not after a no, after an answer that failed, or when the hook is killed. For Antigravity it also has to hear the hook before the model, which tells that a message was read. The chat shows this as a step. When a command does run without a yes, Puffin does not start that version. When the trial itself does not work, the chat says once that this version was not checked, and the agent works. Claude Code needs no trial for its setting, because its SDK refuses a program that does not know it. `tests/real/hook-faults.spec.ts` breaks the hooks of all three in more ways.

The `Stop` hook of Antigravity is the one that may fail the other way: without an answer the turn ends, and nothing runs.

**Weaker than with the sandbox always on.** This was the price of working like a terminal:
1. A command that runs can do all that the user can: write anywhere, read keys, reach any address. The question before it is the only stop.
2. A push or post inside a script is not seen, and is then not stopped by a network question either.
3. An agent can read Puffin's data folder with a command, and so its key. With that it could answer its own questions. The edit and read tools refuse that folder.
4. Commands can change git's settings and hooks. Of files that no checkpoint has, such as `.env`, Puffin sees only what the command itself names: a script or a piece of code that changes or deletes them is not recognised, and Auto and Full access do not get this question.
5. The user's MCP servers and plugin hooks run with their own logins. An MCP tool follows the mode, also when it posts something.
6. The environment has everything the terminal has, such as `GH_TOKEN` and the SSH agent.

**With Codex it differs from Claude Code in this**
1. Settings, rules, hooks and MCP servers for Codex in a project never count, also not after trust, because Codex can only take all of them or none. The trust question names them. `AGENTS.md` does count: Puffin reads it and passes it on. Skills in `.agents/skills` of the project count too.
2. The allow rules of the user count in Ask and Accept edits, as in a terminal: a command that one covers runs without a question, unless it pushes, posts or loses work.
3. Codex reads with commands. Puffin knows the ones that only read by a list. Another one asks, so Ask asks more than with Claude Code.
4. A question of Codex's own that it does not wait for shows as text. A secret that it asks for is refused, because Puffin would keep the answer.
5. In Auto, tokens of the reviewing model may not be in the count.
6. Its web search and image tools can send text from the chat to OpenAI, as Codex always does. A web search does not ask in any mode, also not in Ask and Plan, and also with the sandbox on. The texts of Ask and Plan say so.

**With Antigravity it differs from Claude Code in this**
1. The sandbox of a project cannot be used. Commands could then only write in the project with a rule in the user's own settings, and git does not work in a copy. So Puffin refuses to start Antigravity in a project with the sandbox on.
2. Hooks, MCP servers, plugins and helper agents of a project (`.agents`, `.agent`) run once the folder is trusted: Antigravity has no way to leave them out. The trust question names them, comes back when they change, and a copy in which they differ from the user's folder is refused.
3. Such a hook could rewrite a command after Puffin looked at it. So with hooks in the project Puffin looks at the command again when Antigravity asks. The allow rules of the user do not count then, so more is asked. In Auto Puffin does not look again: there such a hook can change a command, as in Full access.
4. The allow rules of the user count in Ask and Accept edits, as in a terminal: a command that one covers runs without a question, unless it pushes, posts or loses work. Deny rules hold in every mode, and ask rules in all but Auto, where the model judges, and Full access. Puffin judges all three itself. An allow rule counts when it covers every part of the command as it is written, so `sh -c`, a variable or writing to a file asks more often than in a terminal. When it cannot tell whether a deny rule is about a command, and Antigravity's own judgement cannot be used, it asks.
5. It reads with commands too. Puffin knows the ones that only read by a list. Another one asks, so Ask asks more than with Claude Code.
6. At a limit or without a connection Antigravity tries again for about two and a half minutes before it says so.
7. Each chat is also in the user's own list of conversations of Antigravity.
8. A web search does not ask by itself in any mode; an ask rule of the user is point 4. The texts of Ask and Plan say so. What is searched for goes to Google.

**Gaps that stay with the sandbox on**
1. An approval shows a command, not what a script inside it does. The sandbox limits that, but not what a script does to ignored files in the project.
2. Reading is hardly limited. The sandbox keeps commands from the usual places for keys, but not from other files, and a web page that is read can carry data in its address.
3. Hooks and MCP servers run outside the sandbox.
4. Servers on this computer can be reached without a question.
5. The setup command runs outside the sandbox, before anything of the agent is in the copy: only what the user committed. What it changes in files that git has is told, and is not in the result.

**In both cases**
1. Of a hook, only the script that it names is watched. Not covered: what that script itself loads or starts, code behind `npm run` or `make`, the configuration and plugins of a tool that a hook starts (such as ESLint), installed packages, and a script whose place is only known when the hook runs.
2. An organisation's managed Claude settings are applied by `claude` itself, and Puffin does not check them.
3. Nothing is checked in the user's own Terminal pane, and a program that already runs as the user can read Puffin's data folder and its key.
4. Sandboxes on Windows and Linux differ and were not tested.

## 7. Plugins

A folder with `plugin.json`: id, version, API version, permissions, contributions. It can contribute a rail category with its sidebar list, tab type, command, theme, icons, agent, role, skill, team workflow or settings.

| Level | May do | Runs |
| --- | --- | --- |
| Data only | Themes, icons, roles, skills, workflows; values are checked | Nowhere |
| Commands | The commands it lists, in the project | Engine, sandboxed |
| Sandboxed panel | Draw, and use the calls it was granted | Own process, no network |
| Trusted code | Anything the user can; the review says exactly that | Own Node process, never in the window |

**Panel, proven.** A hostile panel tried almost 30 ways out: requests, sockets, WebRTC, forms, files, Node, the host page, another plugin's data. Nothing reached our server or the other data. A policy header alone leaked through WebRTC and navigation, so we also block network and navigation in the window. Name lookups (`dns-prefetch`) were not covered then and did get out; they are closed by letting Chromium look up nothing. An endless loop did not slow the window, killing the panel did not close it, and theme colours arrived within 2 ms.

**Built-in categories** use the same manifest, registry and calls, so turning one off leaves no trace. One difference: they draw with our React components inside the window, and outside plugins cannot. Chats and Settings are core.

**Proposed for milestone 6** in [plugins.md](plugins.md): it would replace the level “Trusted code” and what this section says about Plugin Studio.

**Designed for milestone 3** in [tools.md](tools.md): manifest, calls and topics, permissions per call, and turning off. The terminal is a plugin too.

**Never reachable:** approval windows, the Inbox, permission checks, spending, other plugins' data, agent logins. Approval windows are separate native windows with fixed colours, answered over a channel no plugin has.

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
src/platform    what belongs to one system: a folder for each, and index.ts chooses
src/engine      store, chats, teams, git, safety, terminals, agents/{claude,codex,antigravity}
src/app         Electron main, preload, approval windows, browser views
src/ui          shell, panes, components, theme, chat
src/plugin-api  what a plugin offers and gets, panel bridge
src/plugins     files, search, git, board, schedules, browser, terminal
tests
```

One package; a test guards which folder may import which.

**The system.** What macOS does in its own way is in `src/platform/mac`, behind the interfaces in `src/platform/types.ts`, so that Linux and Windows need a folder of their own and nothing else. Only `index.ts` asks which system this is. There is a half for the engine and one for the window, because they can be on different computers. The design is in `platform.md` of the platform study; it differs in this:

- What starts a program gives the program and its arguments, and does not start it (`sandbox.around`, `sandbox.sealed`, `shell.run`). Only `leftovers.ts` starts what can outlive the engine, because it writes each one down first.
- `processes` has a question for each thing (`folderOf`, `useOf`, …) and no single `about`: each is a program of the system that takes its time, and nobody needs them all at once.
- `sandbox.reports` reads what was refused in parts, because the lines have to be read while they come.
- `disk.idOf` is a number and not a text, because the index of git and the records of chats have it as one. On macOS a number is not given again. Where it is, `idOf` has to say more, and those records get a new field.
- `pictures` is a part of its own: the system's readers of images and PDFs.
- What is the same on every system with an engine stays where it is: rights of files, second names, flushing, and ending one child. The hook of an agent keeps `curl` until a script of our own takes its place.

| Library | Why |
| --- | --- |
| Electron, React, TypeScript, material-color-utilities | Settled |
| electron-vite; electron-builder | One build setup; packaging |
| zod | Types and checks from one definition |
| ws | WebSockets for other devices: Node has only the side of the client. Only in `src/engine/remote/door.ts` |
| Claude Agent SDK, ACP SDK, MCP SDK | Official clients. We leave out the 340 MB `claude` binary in the first |
| CodeMirror 6 with merge | Editor and diff in one |
| xterm.js, node-pty | Terminal |
| react-markdown | Agent text without raw HTML |
| Vitest, Playwright | Logic; the real app |

No library for state, panes, animation or components. Search uses `git grep`, and changed files come from `fs.watch` of Node; [tools.md](tools.md) has the measurements.

**Tests.** Git runs against real temporary repositories and compares the user's files before and after. Playwright starts the real app with a scripted fake agent, so approvals, crashes and limits repeat at no cost. A short run with the real agents is started by hand before a release.

**Packaging.** A macOS app, built by a GitHub workflow and not released anywhere. There is no certificate yet, so it is signed ad hoc and not notarised; signing and notarising are for later ([development.md](development.md)). The engine needs Electron's "run as Node" switch, which lets other programs borrow the app's identity. Accepted for now; shipping a separate Node binary removes it.

## 10. Build order

Each milestone is an app the user can use. Protocol changes come first; after that the parallel parts work in different folders.

| | In it | Done when | In parallel | Main risk |
| --- | --- | --- | --- | --- |
| **1. Chat** | Claude Code working in the project folder, with a safety checkpoint before each turn. Approvals, stop, model, effort. Tabs, snapping panes, pane keys, command palette (Command K) for what exists so far. The real design, light and dark | The user works in it for a day. Quit during a turn, reopen, and the answer is there. Tests show panes never remount | Engine and Claude; panes; components and theme; chat view | Panes and motion must feel right from the start |
| **2. Accept** | Copy per chat and repository, diff, tests, Accept, throw away, rewind, spending limit, Needs you. Codex and Antigravity | With each agent, a small job goes from message to Accept while uncommitted work stays the same byte for byte | Git; each adapter; result card; Needs you | Worktrees in real projects: installs, `.env` |
| **3. Daily tools** | Files and editor, search, terminal, git with push, all through the plugin API; the palette finds them too | Small work needs no other editor. Turned off, each leaves no trace. No push without the window | Each tool; approval window | The API grows to fit our own tools |
| **4. Team** | Plan card, workers, messages, reviewer, board | Two vendors build a real feature and a third session reviews it. A forced loop and a forced overspend both stop | Team logic; plan card and messages; board | Agents spend more on talking than building |
| **5. Browser, schedules** | Shared browser, pointing, browser tools for agents, scheduled tasks | Point at a button, ask, see it change. A missed schedule runs once after sleep | Browser view; its tools; schedules | Flicker when something floats over the page |
| **6. Plugins** | Outside plugins, permission review, panels, themes, Plugin Studio, rollback | The hostile panel is a permanent test. The user makes, installs and rolls back a plugin | Loader; panel host; Studio; review screen | Making the permission choice understandable |

## 11. Where the brief needs adjusting

- **Rewind** covers the chat's copy, not commands that changed something elsewhere.
- **The spending limit** is an estimate (section 3).
- **"Nothing is posted without a yes"** holds for what goes through Puffin; the gaps in section 6 remain.

## 12. Rejected

- **Reading terminal screens:** breaks with every update; all three agents offer better.
- **ACP for all three:** Claude Code and Codex would need a translator, and we would lose the hook that guards push.
- **Engine inside Electron's main process:** agents die with the app, and a remote client means a rewrite.
- **`<webview>`:** Electron advises against it, and it reloads when moved.
- **Panels as frames in the window:** a frame can take the keyboard and read what you type. A view cannot, but it covers menus, so a picture takes its place meanwhile, as with the browser.
- **Outside plugins in the window:** no real boundary; they could imitate an approval.

## 13. Only the user can decide

1. **Sharing Puffin.** Puffin runs the user's own installed, unmodified `claude`, signed in through Anthropic's own flow. Anthropic's [legal page](https://code.claude.com/docs/en/legal-and-compliance) says its rules do not prevent an end user from doing that. The same page forbids products from offering Claude login themselves, handling credentials, or routing requests through a plan on behalf of users, and tells developers who use the Agent SDK to use API keys. It does not name a local app like this one. So Puffin never shows a Claude login, never reads, stores or passes on credentials, and never changes the binary or limits its sign-in choices. If nobody is signed in, it says to run `claude` in a terminal. The user decided the same for every agent: people sign in with their own account through `claude`, `codex` or `agy` itself. Read the page again before publishing Puffin.
2. **An Apple Developer account** is needed to sign the app for other computers, not for the user's own Mac.
