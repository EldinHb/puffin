# How it works

Open `prototype/index.html`. It starts at first launch; press send to play a small job. The dashed button at the top right jumps to other screens and is not part of the app. The agents are scripted.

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
- Something opened from a chat (changes, browser, agent messages) opens beside it. An open tab is never opened twice.
- `+` in a pane offers only what has no category: terminal, browser and panels from plugins.
- Files, Search, Git, Board, Schedules and Browser are plugins. Turned off, their icon, tabs and buttons go.
- Plugin Studio is a chat with a preview pane beside it, so there is no new kind of screen to learn.

## Needs you

It sits **at the top of the Projects and chats sidebar, and is gone when it is empty.** Everything that needs you starts in a chat and is answered there, so the list belongs with the chats. A row only takes you to the question; the buttons are in the chat, next to the reason. A number on the chats icon is the only sign in other categories.

Not chosen: its own rail icon (a second place to check, usually empty), a bell or pop-ups (they interrupt), and a home screen (the first screen is a chat box).

## Tasks

One task has one stage, named after the workflow: **Plan, Build, Check, Land**. The chat and the board draw the same tasks. Cards cannot be dragged: a stage changes because work happened.

| What happens | Reaches you? |
| --- | --- |
| Waiting, working, being reviewed, agents talking | No. Visible in the chat, on the board and in the agent messages |
| Plan and team are ready | **Yes**: approve, change the agents or the limit |
| An agent cannot go on without a decision | **Yes**: the lead asks one question; other tasks go on |
| The spending limit is reached | **Yes**: allow more, or stop and keep the work |
| Reviewed and tested | **Yes**: land it or throw it away |
| Landed, thrown away or stopped by you | No |

- **Work is folded.** Under each reply is one line, “Worked for 48 s”, which opens to the steps.
- **Agents talk in their own tab.** The lead's chat shows one card with a status per task and a count of messages. You read along there, and write only to the lead.
- **Land** puts work on main on this computer. **Push** is separate, in Git, and always asks.
- **Rewind** is on each of your messages. It takes chat and code back together and can be undone.
- **Approval windows** (push, install a plugin) use a fixed look that themes cannot reach.

## Panes

Drag a tab to a pane edge to split it, to the middle or the tab row to join it, or to the outer rim to split the whole area. A preview shows the result; Escape cancels. A pane that would become too small does not offer a split. Double-click a divider to make both sides equal.

**Control B** turns on pane keys, as in tmux. A strip shows the keys, and they stay on until Escape, so you can press several in a row.

| Key | Does |
| --- | --- |
| Arrow | Go to the pane on that side |
| Shift + arrow | Push the tab that way: its own pane first, then into the next pane |
| Option + arrow | Resize |
| Z, = | Zoom or go back, make panes equal |
| [ ], X, Escape | Previous or next tab, close, done |

F6 moves between rail, sidebar and panes. Dividers also take focus and arrow keys. A mode was chosen over loose shortcuts because Option and Command combinations clash with editors, terminals and window managers.

## Look

One seed colour sets every colour. Focus is a lighter or darker pane, not a border. Each agent has its own shape, and **a shape that keeps changing means that agent is at work**; a text always says the same. The Ledger theme changes shape, type, spacing, motion, progress bar, icons and agent shapes.

## Left out, and why

- **Command palette, status bar, notification centre, dashboard:** each is a second route or a second list.
- **Agent worktrees in Git:** their diff has a home in the chat. Git is for your own changes and for pushing.
- **Adding tasks on the board:** new work starts in a chat.
- **Comments on diff lines, sidebar resizing, tab groups:** useful, but nothing here depends on them.
- **Only missing from the prototype:** opening a folder, signing in, a plugin store, and error screens for a lost connection or a failed agent.

## Questions for you

1. **Is Needs you in the right place?** Recommended: yes. The cost is one extra click when you are in another category.
2. **Control B for pane keys?** Recommended: yes, and changeable. Pressing it twice would send it to a terminal, for tmux inside the app. The prototype does not do that yet.
3. **Should small jobs also be reviewed by a second agent?** Recommended: no; the tests are enough and it stays quick. You can ask for it in the chat.
4. **May the lead spend up to the limit without asking?** Recommended: yes, with $5 for a chat and $10 proposed for a team. The amounts are guesses.
5. **When does landed work leave the board?** Recommended: after a week. The prototype keeps it.
6. **Is “Land” the right word?** It is short and from the brief, but “Accept” is plainer.
