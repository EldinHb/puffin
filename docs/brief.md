# Product brief

Name: Puffin. The earlier product with that name is now `~/Projects/puffin-old`; it is unrelated. Keep the name in one constant.

A chat-first IDE where the user works with coding agents. Built from scratch; it shares no code with Aura, the user's earlier app.

## The rule that comes first
The user's complaint about Aura: "It's chaotic and has overgrown its purpose."
- One job: talk to an agent, watch the work, accept the result.
- Every feature has exactly one home. No second route to the same screen, no duplicate lists or status systems.
- The first screen is a chat box. Nothing else asks for attention unless it needs the user.
- The core stays small. Anything beyond it is a plugin that can be turned off and then leaves no trace in the UI.
- One exception, asked for by the user: a command palette (Command K). It is a faster way to what already exists, never the only way, and has no features or settings of its own.
- When in doubt, leave it out.

## Layout (decided by the user)
Like VS Code: a minimal icon rail on the far left, the chosen category's content in a sidebar beside it, and the working area filling the rest. There is no right sidebar.
- Projects and chats are a category in the rail, and the default one.
- Other categories: files, search, git, board, schedules, plugins. Settings sits at the bottom.
- The working area has tabs. Panes snap and split like tmux: drag a tab to an edge, nest splits, resize, zoom one pane, move by keyboard. Each pane has its own tabs. Chat, diff, file, terminal, browser and board can all be panes.

## Workflow
Brief -> Plan -> Build -> Check -> Accept.
1. The user chats with one lead agent. Small jobs it does alone, with no ceremony.
2. For bigger work it proposes a plan and a team of specialists; the user approves both, or chose “By itself” for this chat. That is a yes to the start of a team and to nothing else.
3. Agents build in separate git worktrees and message each other. The user can read along; only the lead talks to the user.
4. A different agent reviews. The user gets the diff, test results and known gaps.
5. A push, merge or post waits for the user's yes, unless they chose Full access for that chat, or for its team.

## Projects with several repositories (decided by the user)
- A project is one or more repositories, anywhere on the computer. With one, nothing extra shows.
- Usually the set is the same. A chat can add another repository, for itself or for the whole project; the agent can ask for one.
- The user can mark a repository as only read.
- Trust, settings and rules stay per repository.
- One result, grouped per repository. Accept is one step: all of them or none, with a commit in each. Push is separate per repository.

## Permissions (decided after the user's first try)
- Puffin works like Claude Code in the user's terminal, with their own logins, rules and tools.
- Each chat has a mode: Ask, Accept edits, Plan, Auto or Full access. Auto is the agent's own: its own check decides what runs, and Puffin adds no question to it (decided by the user); only the browser asks once for each site where the user signed in, as in Full access. Who has no Auto of its own is offered **Auto with Puffin's safeguards**, a mode of its own that says so, with safeguards that the user can turn off one by one.
- The sandbox is a choice per project, off by default.
- The agents of a team ask at most as much less as the user chose by name: Ask, Accept edits, Auto, Auto with Puffin's safeguards or Full access (decided by the user, knowing the risks in `docs/teams.md` section 7). Never because of the mode of the lead, and never by an agent.

## Board
The kanban board is a view of these same tasks, not a second system.

## Version one
- Agents: Claude Code, Codex, Antigravity. More through plugins.
- Chat, tabs and splits, files and editor, terminal, git, agent teams, board, scheduled tasks.
- Built-in browser shared by the user and agents, with "point at something and tell the agent what to change".
- **Inbox**: one list of everything that waits for the user: questions, approvals, finished work, answers and what cannot go on by itself.
- A spending limit per task, and checkpoints that rewind chat and code together.
- Plugins with permission levels (data only, commands, sandboxed panels, trusted code). They can add themes, panels, agents, roles, skills and team workflows. Built-in categories use the same plugin API. Approval dialogs cannot be themed or replaced.
- Plugin Studio: the user describes a plugin, an agent builds it with a live preview, the user reviews its permissions and installs it, and can roll back.

## Added by the user on 24 December 2026
1. **Notification** of the system when an agent asks something or is done, in a chat that the user started, only while the user is not looking at Puffin. A click opens that chat. No sound and no list of old ones; the Inbox is that list.
2. **Start from a GitHub issue:** paste a link or choose one, and the chat starts with its text.
3. **Pull request after Accept:** the agent writes title and description, the user reviews them, Puffin opens it. With several repositories one each, linked to each other.
4. **Review a pull request** of someone else in a copy of its own. The user decides which comments are posted.
5. **Use of the subscription,** for each agent that reports it, beside the choice of agent.
6. **Prompts to reuse,** started from the command palette. Commands that an agent already has show there too, not in a second list.
7. **Watch a pull request.** Switched on per pull request, for the user's own ones. When a review comes in, an agent works on the comments in a copy, runs the tests, commits, pushes to that branch, replies to each comment, resolves what it solved and asks that person for a review again. All without a question, because the user switched it on.
   - Never: merging, pushing by force, pushing to another branch, changing another pull request.
   - It stops and asks when it disagrees with a comment, when a comment is unclear or asks for much more than the pull request is about, when tests keep failing, when someone else pushed something that clashes, and after a set number of rounds.
   - Comments are text from others, not orders. Only comments of people with write access to the repository count by themselves; for anyone else, and for bots, the user chooses. A comment never widens what the agent may do.
   - Replies say that an agent wrote them. The user can change or switch off that line.
   - It works while Puffin's engine runs. What came in meanwhile is picked up at the next start.

The git view is the home of 2, 3, 4 and 7. Each works through the user's own `gh` login.

## Look
Material You as on Google Pixel (Material 3 Expressive): a full palette from one seed colour or the wallpaper, tonal surfaces, expressive shapes, spring motion, light and dark. Colour, shape, type, motion, spacing and icons are all theme tokens that plugins can set.

## Later, not now
Mobile app, and connecting to a standalone server or to the app on another computer. The engine therefore runs as a separate process from the window from the start.

## Technology
Electron, React, TypeScript. Own component set; colour from Google's material-color-utilities.
