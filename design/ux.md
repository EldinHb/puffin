# How it works

Open `prototype/index.html` and press send to play a small job. The dashed button at the top right jumps to other screens and is not part of the app. The agents are scripted.

## Finding your way

**The sidebar chooses, the working area shows.** The rail picks a category, the sidebar lists what is in it, and a click opens it as a tab. This gives every feature one home.

| Category | The sidebar chooses | The working area shows |
| --- | --- | --- |
| Projects and chats (default) | what needs you, chats per project | the chat |
| Files, Search | a file, a found line | the file |
| Git | your own changes, commit, push | your diff |
| Board | all tasks, or those of one chat | the columns |
| Schedules, Plugins, Settings | one of them | its page |

- Clicking the active icon hides the sidebar. At first launch it is hidden, because there is nothing to choose yet.
- What you open from a chat opens beside it. An open tab is never opened twice.
- `+` in a pane offers only what has no category: terminal, browser and panels from plugins.
- **A terminal without a tab** stands in the chats sidebar, at the top, with a button that stops it. A click opens it again. The group is gone when there are none, and it is there again after a restart.
- Files, Search, Git, Board, Schedules and Browser are plugins. Turned off, their icon, tabs, buttons and commands go.
- Plugin Studio is a chat with a preview pane beside it.

**Files and Search** say whose files they show, above the list and in each tab: your folder, or the copy of a chat, which is only for reading. A file with unsaved work has a dot in its tab, and the work is there after a restart. When the disk has something newer, a bar in the tab offers to show what differs, to take that one, or to save yours. Nothing is overwritten before you choose.

**Git** is for your own repositories; what an agent changed is in its chat until you accept it.

- **A tick is what goes in the next commit**, the same as `git add`. With no tick the button says “Commit all”. Enter commits, Shift + Enter makes a new line, the space bar ticks the chosen file and Delete discards it.
- **Discard has no question, but Undo.** Push has a question, because it cannot be taken back: it shows the address, the branch and the commits, and does exactly that.
- **When both sides have new commits** you choose merge or rebase in the list. What a hook or git says is shown there as it is, and what you wrote stays. A discard that a crash cut off can be brought back there, and commits that a rebase left out or that no branch has any more are named.
- **A click on a file** opens your changes in one tab per repository, at that file. It follows the disk. A click on a line number opens the file there.
- **Several repositories** stand below each other, each with its own branch and commit. Command K finds branches by name.

Who was typing in a tab can go on typing after the palette or the pane keys, in the tab that then shows.

**A terminal** gets every key, except Command K and the pane keys. A change of theme, pane or category leaves what runs in it alone.

## Command palette

**Command K** (Control K outside macOS) opens one box for chats, files, categories, tasks and commands. Each row runs the same code as the button, key or sidebar item it stands for. It has no settings, and approving a plan or accepting work stays in the chat, next to the reason.

- **Order:** start of the name, initials (`nc` is New chat), start of a word, inside a word, then a small typo (`temrinal`). A typo shows only the likeliest names, and none when something has the letters as typed. Empty, it shows recent items and four commands. The last row searches inside files.
- **Shortcuts** stand beside the command, from the same list the pane keys use. A command that cannot work now is not shown. When you type its name, nothing that only looks like it takes its place, and the box says why it cannot.
- **Plugins** can add commands. They are named on the permission screen and show where they come from.
- **Motion:** it springs in but takes typing from the first key. The highlight glides; results change at once.
- **Finding out it exists:** no button. An empty new chat says “Command K finds chats, files and commands.” until you have used it, and Settings lists it under Keyboard. First launch stays silent: there is nothing to find yet.

- **Prompts** are texts to use again, for all projects or one. Settings → Prompts makes, changes and removes them; removing can be undone. In the palette one goes in the reply box after what is there, with the cursor at the end, and you send it. Outside a chat it goes in a new one.
- **What an agent can do by name** (its commands and skills) stands in the same list, with the agent beside it, only for the agent of the chat in view. It goes in front of what is there, because an agent only knows it at the start of a message.

## Inbox

One list of what waits for you, **first in the rail**, with a number. It shows one thing at a time with the same card as in its chat, and an answer brings the next one. `design/inbox-and-prs.md` has all of it. In the list of chats a chat that asks says “Needs you”.

## Modes

Each chat has a mode: how much the agent asks. It stands in the reply box beside the model, always visible, and can change at any time, also while the agent works.

| Mode | In short |
| --- | --- |
| Ask | Asks before edits and commands, unless they only read or a rule allows them |
| Accept edits | Changes project files without asking if you can get them back. Outside the sandbox, most commands ask. New chats start here |
| Plan | Reads and makes a plan, changes nothing until you agree |
| Auto | Judges by itself what is safe, asks about the rest |
| Full access | Asks nothing, also not before a push or a change to your own folder |

- **Changing it:** the menu explains each mode in a line. Shift + Tab in the reply box goes to the next one, but never to Full access: you choose that by name, in the menu or the palette, without a dialog. Tab and F6 still leave the box.
- **No slip gives Full access.** The palette finds it only by “full” or “mode”, always last and never chosen beforehand, also not when it was used lately. The mode of now is in the list, marked “Now”.
- **The sandbox** has one quiet line in the mode menu and its tip when it is on for the project, and nothing when it is off.
- **Full access** has a colour and an open lock of its own, in every pane and theme. In the narrowest pane the icon stays. While a team works in it, the reply box says “Team: Full access”, whatever the mode of the chat is.
- **A mode the model does not have** stays in the menu, with the reason.
- **Always allow** stands on an approval where the agent offers it, with the exact rule in words. It counts for the project; Settings, Projects shows it and takes it back. A push never has it.
- **"Allow, and switch this chat to Auto"** stands on an approval as text at its left, last for Tab, where Auto would judge it. Never for a push, a post or an address. The chat then says what Auto does.
- **A ready plan** waits in the chat and in the Inbox. One button goes on in the mode you normally use, a menu has the others, and a field says what should be different. Full access is never the proposed one.
- **Settings:** New chats has the mode that chats start in. Projects has a sandbox switch for each project, off at first, that says what it does and what it does not do.

## Several repositories

With one repository nothing of this shows. “Add a repository” stands where you need it: in the folder choice of a new chat, in the menu with the model of a running one, in the chat's own menu, in the palette and in Settings, Projects.

- **A chat with more** has one extra button, “2 repositories”: for each, whether agents may change it or only read, another one, and “use these for every new chat”. What is running keeps its copy, so a repository cannot leave a running chat.
- **The agent can ask for one.** The question names the folder, the reason and what the folder brings; one answer both adds and trusts it, for this chat or for new ones too.
- **Settings, Projects** has the projects of several repositories first: name, repositories, and how they fit together, which every agent gets. After that, once for each repository: test command, setup command, files to copy, the sandbox and what you allowed.

## Tasks

One task has one stage: **Plan, Build, Check, Finish**. Finish holds both work that is ready to accept and work you accepted, which leaves the board after a week. The chat and the board draw the same tasks. Cards cannot be dragged or added: new work starts in a chat, and a stage changes because work happened.

| What happens | Reaches you? |
| --- | --- |
| Waiting, working, being reviewed, agents talking | No. Visible in the chat, on the board and in the agent messages |
| Plan and team are ready | **Yes**: approve, change the agents or the limit |
| An agent cannot go on without a decision | **Yes**: the lead asks one question; other tasks go on |
| The spending limit is reached | **Yes**: allow more, go on without a limit, or stop and keep the work |
| Reviewed and tested | **Yes**: accept it or throw it away |
| Accepted, thrown away or stopped by you | No |

- **Work is folded** into one line under each reply, “Worked for 48 s”, which opens to the steps. When another model than the chosen one worked, it stands beside it: “Planned with Sonnet 5.6”.
- **What Puffin itself did** with files, such as leaving some out or putting yours away, stands under that work and is never folded.
- **What a chat cost** stands in the reply box. When the price of a turn is not known, it says “at least”, and nothing when there is no amount.
- **A plan for a team** is a card in the chat: the tasks, who does each, and per agent a chip with its model. How much they ask, the review and the limit stand below. A mode that one agent does not have names who works in another one. No limit is chosen when the chat has none; else it is what is left. After the yes it is one line that opens. When your agent chose another model or effort than the setting, a quiet line says why, and one click goes back. The team can have every mode but Plan. It starts at Ask or Accept edits, also in a chat that is wider, and Full access asks for one yes (`specialists.md`, section 5).
- **A team at work** is one card with a status per task and a message count, and one line once it is done. A click on a task opens it beside the chat: what has to be done, what the agent did, what it changed and what the reviewer found. An agent can be stopped there alone; Stop in the reply box stops all. Turns of an agent that changed nothing are counted beside its use, because they cost too. After it was stopped, the chat goes back to before the whole team, not to halfway in it.
- **Agents talk in their own tab**, with the names above each message, a filter per agent, and what each agent used.
- **What an agent of the team asks** is asked in the chat of the lead, with its name. What the team tells the lead is a line that opens, and never looks like something you wrote.
- **A result of a team that stopped** says which tasks are not in it, and that Accept ends the team. When the tests also fail without the work of the team, the card says that they held nothing back, or that they maybe fail in a new way now. A task whose tests wait for those of another team says whose.
- **On the board** a purple card needs you, and a click goes to the question or the result. Any other card opens its task.
- **A result** is one card for as long as there is something to decide: the files, the tests, what is good to know, Throw away and Accept. After that it is one line. When work goes on, the newer card holds everything and the older one becomes a line. With several repositories the card is grouped by repository, still with one Accept.
- **What stays in reach.** Asking something takes nothing away: an open result keeps Accept, and stopped work keeps Continue. While one of them, or the card of a team at work, is not on screen, one line above the reply box stands for it. It leads to the result, continues, or unfolds to who is at what. It never accepts by itself. See `design/chat-in-reach.md`.
- **The changes** open beside the chat at the file you chose, one tab per chat, which goes along with newer results. Long lines wrap, so no pane is too narrow. A line number puts that line in the reply box, for you to say something about.
- **When Accept cannot be done**, the card says which file or repository is in the way and what to do. When newer commits change the same lines, its button lets the agent solve that. After an Accept in part it says for each repository whether it has the work.
- **A clash that is not solved** keeps the card at “Cannot be accepted yet”, with the files that still clash. Let the agent go on, or “Solve it yourself”: that opens the copy in the Finder, and then the button asks for “I solved it”. When something is still open after that, the card says that Puffin looked again, and what it is. **A branch that was rewritten** has the button “Bring it up to date”. When nothing clashes no agent starts, and the same card shows what is left.
- **A file without lines to count** says what it is instead: “Can now be run as a program”, “Not text”.
- **A notification of the system** comes when an agent needs you, is done or has failed, only while you are not looking at that chat. It has the name of the chat and what is needed, never a question, a command or code, and no sound. There is one at most: several chats share it. A click opens the chat; opening or answering takes it away. Settings → Notifications has one switch. On a Mac closing the window leaves Puffin running, so that it can still tell you.
- **An answered approval** is one line, cut off at the end, that opens to all of it. Several that you allowed in a row are one line together. What you refused stays on its own.
- **The commit message** is one line in the card: what the agent proposes, or else what you asked. It opens to all of it, to change it. It is there once for all repositories, and once for each when they differ. What you wrote stays through a restart and a refused Accept, until the agent proposes something new. When an Accept is half done and its commit has another message already, the card shows that one again, with what you wrote below it as not used, to copy.
- **After Accept**, one more sentence only when it matters: your folder is on another branch, so its files did not change; or you saved a file while Accept replaced it, with the place where Puffin keeps your version for 14 days that you use it, and a button to copy that path.
- **What Puffin keeps** is one list: Settings → Kept files. Each line says what it is, from where, since when, for how many more days that you use Puffin, and how large, with Show in Finder and Delete. Delete asks first, with the focus on Cancel. There is no “Delete all”: each is something of yours.
- **A disk that is nearly full** is said once, in the title bar, with the way to that list. It comes back only after there was room again.
- **Files that you changed in the copy** and that Bring back or Undo the rewind replaced are named at the end of the chat, with their place, until the chat goes on.
- **Removing a chat** happens at once and can be undone. Only when the agent has work on another branch, in a tag or in its stash, a small question names it first: make a branch of it and remove, remove, or cancel. Puffin keeps that work either way, but without the chat nothing shows it. The branches are in your own repository, under another name when yours is taken. No file changes.
- **Removing a project** is in the menu at its name in the list of chats, as the last line of the project in Settings, and in the palette. It never touches the folder. With nothing going on it goes at once, with Undo; otherwise a question names what stops and what waits, with the focus on Cancel. For 14 days, opening the same folder brings back its chats and their work. Agents, schedules and watches stay stopped until you start them.
- **What Puffin says about a step** of its own, such as commits that stay in the copy, is plain text. Quotes are only for words of the agent, and the code font only for commands and files.
- **Good to know** says only what can matter now: your uncommitted changes that the agent did not have, what Accept leaves out, and, when tests failed or could not run, the files that git leaves out of a copy. That there is no test command is said once per project, with a way to its settings. What is the same for all repositories is said once.
- **One place decides what a result is called:** ready to accept, running the tests, tests failed, cannot be accepted yet, accepted in part, and broken off when no repository has the work yet. The card, the Inbox, the sidebar and the tab use the same words and icon, also after a restart. While Accept is busy, the card says so. When work goes on after an Accept in part, the older card keeps saying where its part went.
- **Throwing away and rewinding** ask nothing first, because both can be undone until the next message. After a rewind, a line in the chat says what does not come back: what you accepted, and what commands did outside the project.
- **Accept** puts work into main on this computer. **Push** is separate, in Git. A push by an agent asks first in every mode but Full access. Puffin reads the command, so it does not see a push inside a script.
- **Use of a subscription** stands in the Agent menu, for each agent that reports it: “Week: 91% used, starts again on Mon at 18:00”, with a bar below it that gets the colour of a warning from 90%. An agent that does not say shows nothing, and neither does a limit that started again since it was read.
- **The spending limit** is something you choose; at first there is none, because most people pay by subscription. Settings → New chats sets one for every new chat, and the cost in a chat sets it for that chat, at any time. Without a limit only the cost shows. At the limit the chat stops and one card asks: allow more, go on without a limit, or stop there. Changing the limit in the menu answers it too. For a model without a known price it says that a limit does not work.
- **A chat that works in the folder itself**, from before there were copies or without git, says once that there is nothing to accept.
- **Rewind** is on each of your messages. It takes chat and code back together.
- **Approval windows** (push, install a plugin) use a fixed look that themes cannot reach.
- **Plugins** is a category of its own, not a page of Settings: what was added, what comes with Puffin, and what was removed. A click opens the page of one, with its switch, what it may do and its versions. “Add” takes a folder or a git address. An update that wants nothing more is one click; one that wants more asks in the window with rights, with what is new marked. The menu View has “Use Puffin’s Own Look”, for when a theme makes the window hard to use.

## GitHub

- **In the Git list**, below what is not pushed yet, are folds: Issues and All commits. They are closed at first, and nothing is asked until you open one. A repository that is not on GitHub has only the commits. Those stand last, because older ones keep coming while you scroll; in a project with several repositories you ask for them with a button, so that the next repository stays within reach. Each line says in a word or two what matters most, such as “Checks failed” or “To review”.
- **An issue or pull request** is a tab with what others wrote. “Start a chat about this” opens a new chat with it above the message; you say what should happen and send it. “Add to the chat” gives it to the chat that you had in view last, with your next message there. A message can have ten, issues and pull requests mixed, from all repositories of the project; the paperclip has a list to tick them in, found by title, number or address. An address pasted in the message box does the same when it is of the project, and Command Z right after gives the text back. In the palette it opens the tab.
- **What others wrote never looks like yours.** In the chat it is a line below your message that opens the tab.
- **The card says why it asks:** “These changes are in a copy. Your project only changes when you accept them.”
- **Which way to accept comes first** goes by where the work stands. In one calm line the card says why it asks. With a remote, work that would go into the default or another shared branch goes into a new one: “Accept into a new branch” is the main button, with the name in a field above it, and “Accept into main” stands beside it. The agent suggests the name. What you typed stays, also with a newer result. On your own branch, or without a remote, the main button is “Accept into …” with its name, and the new branch is behind the arrow.
- **After a new branch** later work of the chat goes on in it: “Accept into fix/one”. Behind the arrow are the other branches of the chat, and “Another new branch”, which asks: separate from main, where you see the result first, or on top of fix/one, with its commits. When its pull request is merged, or the branch cannot take it, the card says so and the main button is the way on.
- **When its pull request is open** the card says that it does not have the new work yet, and “Push it to pull request 83” first shows which commits go.
- **The branches of a chat** stand in three places, by `design/chat-branches.md`. **The message box** has a chip with the branch where the next message goes on; its list goes on with another one, or starts something separate, with Undo. **The list of chats** has a line with the branch and its pull request, and the open chat unfolds all of them; it only shows. **The panel** beside the chat has all that can be done with each: go on with it, push, get newer commits, make a pull request, see what changed. With one click it pushes only commits that stand there to read, and it says so when they are not of this chat.
- **While the agent works** another branch cannot be chosen, and the list and the panel say so. When unaccepted work needs its branch, nothing changes, and the way on is a new branch on top.
- **When the main button changes**, a click that was meant for the one before does nothing.
- **A pull request to open and a review to post** are a short card in the chat, with the rest in a tab beside it, as a result has its changes. You change the texts, and leave out comments of a review. The strongest button of a review leads to it; Approve is that one only when the agent found nothing. The tab says to which repository it goes and as whom, and nothing is sent before you press the button. What you wrote stays, also after a restart.
- **Watching** starts in the tab of your own pull request. First it says what Puffin then does, and you choose what happens with the work: “Prepare, then ask me”, which is chosen at first, or “By itself”. Its chat has a strip where the message box is in others: you read along, and stop it there. Comments of others stand in boxes with their name, each round is one line that opens to all that went to GitHub, and when it stops a card says why and how to go on. What the tests ask for is opened only when you tick it.
- **Pull requests of all projects** are one row at the top of Git, which opens one tab: Waits for you, An agent is at it, Waits for others, and Done today, closed. Pause and “What is allowed” are at its top. See `design/inbox-and-prs.md`.
- **Where agents work on pull requests**, the tab of one says what the agent does, and has the card that waits in its chat. A card is about one point, so its no is “Leave it”. Stopping for the whole pull request is the menu there. Where they do not, “Watch” and “Review it with” stand there as before. A pull request has one review at a time: while one is written or waits, a line with “Look at the review” is in the place of that button. When something changed since, both are there, and a new review takes the place of the one before.
- **Words of others** are between quotation marks, without characters that cannot be seen. A tab is “Pull request 38” and never its title.
- **Without a login** one line says what to do, and everything else in Git keeps working.

## Schedules

A schedule starts an ordinary chat at a set time.

- **New** makes one at once, and it is off. An empty one that you close is gone again. What you change counts after **Save**, so a run never gets half a sentence; until then the tab has a dot and the draft survives a restart. Turning it on saves too.
- **When** is one of four: days, hours, a day of the month, or once. Below it stands what that comes down to, with the next three times.
- **Project** begins at one that can have copies, as a schedule only works in a copy. The menu says which cannot, and saving says what to do about it.
- **Mode** begins at Accept edits, whatever your last chat had. Full access asks for one yes, under a sentence that says what can happen while nobody looks. Another project or agent asks for it again. Without the sandbox the page says that it will probably wait for you.
- **After saving, Run now** stands where Save was, and has the focus, to try it while you are there.
- **The page lists the runs** with the status of their chat. A run that changed nothing says so. The list of chats has only the last run of each schedule, and older ones that work or need you.
- **The number at Schedules** counts those that cannot start, and those whose last run waits for you past its next time. The page says why, and what to do.
- **A notification** comes once when a schedule cannot start. A run that changed nothing is silent.

## Browser
- **A tab, no category.** `+` offers the page of the chat, shared with its agent, or one that is only yours; **Open a browser** in the palette puts it beside the chat. After a restart the tab is back, and loads once you look at it.
- **The address bar** says at its end whose code a server on this computer runs: “Your folder” or “Copy of “…””.
- **An agent's page opens beside its chat** without taking the focus, or behind another tab when there is no room. When the chat is not in view, it comes behind the tab in front. A bar says who uses the page, with **Stop** and **Take over**, then **Give back**.
- **What a page says stands in a bar** between the address and the page, with the name of its site. It is never a dialog, so it cannot pass for Puffin's.
- **A page is a view of the system on top of the window.** It makes way for a menu, a dialog, a drag or a glide, with a picture of it in its place, and comes back once everything stands still.
- **Keys:** Tab reaches the page as one thing, and Enter goes into it. In a page, Command K, the pane keys and F6 still belong to Puffin; every other key goes to the page. After Escape, Enter goes back into it. A click in a page makes its pane the active one.
- **Point** stops the page and asks “What should change?” beside what you clicked. Your words go to the chat of the page, or to a new one, and leave what you were typing there alone. A fold shows all that goes along.
- **In the settings of a project:** the sites that its agents may always use, and **Forget everything**, which asks first.

## Panes

Drag a tab to a pane edge to split it, to the middle or the tab row to join it, or to the outer rim to split the whole area. A preview shows the result; Escape cancels.

**Control B** turns on pane keys, as in tmux. A strip shows the keys, which stay on until Escape.

| Key | Does |
| --- | --- |
| Arrow | Go to the pane on that side |
| Shift + arrow | Push the tab that way: its own pane first, then into the next pane |
| Option + arrow | Resize |
| Z, = | Zoom or go back, make panes equal |
| \| or - | Split right or down: the open tab moves, or a new chat opens if it is alone |
| [ ], X | Previous or next tab, close |
| C, T, S | New chat, terminal, sidebar |
| G | Where the next message goes on: the branches of the chat |
| W | The work of the chat: its result, what was stopped, or its team |
| Control B again, Escape | Send Control B to a terminal, done |

When there is no room for all panes at a useful size, the ones you used longest ago make way until there is; a list beside the tabs still has them. Messages with Undo and the strip with keys are in the title bar, where they cover nothing.

Shift + Tab in the reply box goes to the next mode. F6 moves between rail, sidebar, panes and Undo. Command Z takes back the last removal when you are not typing. Dividers also take focus and arrow keys. A mode avoids clashes with editors, terminals and window managers. A mode that an agent only takes between two turns is grey while it works, with the reason, and Shift + Tab passes it.

## From another device

A phone, a tablet, another browser or the Puffin app on another Mac shows the same Puffin, through Tailscale. The design, with its texts and widths, is in [remote.md](remote.md). The window on the Mac stays as it is, with one page more: Settings, Remote.

## Look and motion

One seed colour sets every colour. Focus is a lighter or darker pane, not a border. Each agent has its own shape, and **a shape that keeps changing means that agent is at work**; a text always says the same. The Ledger theme changes shape, type, spacing, motion and icons too.

**Something enters once, when it is new.** Choosing a category redraws only the rail and sidebar. Showing or hiding the sidebar changes only the width of the panes. For the build: do not declare entrances as CSS animations, because those start again when an element is shown, moved or restyled.

## Left out, and why

- **Status bar, notification centre, dashboard:** each is a second route or a second list. A notification of the system is only a tap on the shoulder: the Inbox is the list.
- **Agent worktrees in Git:** their diff has a home in the chat. Git is for your own changes and for pushing.
- **Only missing from the prototype:** opening a folder, signing in, a plugin store, and error screens for a lost connection or a failed agent.

## Decided by the user

- What needs you is in the Inbox, first in the rail. It was at the top of the chats sidebar before.
- Control B starts the pane keys and can be changed in Settings, Keyboard (not in the prototype).
- Small jobs get no second reviewer, unless you ask for one in the chat.
- The lead may spend up to the limit of the chat without asking. A team gets no limit of its own when the chat has none.
- Accepted work leaves the board after a week. The word is Accept, not Land.
