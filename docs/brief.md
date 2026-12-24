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
2. For bigger work it proposes a plan and a team; the user approves both.
3. Agents build in separate git worktrees and message each other. The user can read along; only the lead talks to the user.
4. A different agent reviews. The user gets the diff, test results and known gaps.
5. A push, merge or post waits for the user's yes, unless they chose Full access for that chat.

## Projects with several repositories (decided by the user)
- A project is one or more repositories, anywhere on the computer. With one, nothing extra shows.
- Usually the set is the same. A chat can add another repository, for itself or for the whole project; the agent can ask for one.
- The user can mark a repository as only read.
- Trust, settings and rules stay per repository.
- One result, grouped per repository. Accept is one step: all of them or none, with a commit in each. Push is separate per repository.

## Permissions (decided after the user's first try)
- Puffin works like Claude Code in the user's terminal, with their own logins, rules and tools.
- Each chat has a mode: Ask, Accept edits, Plan, Auto or Full access.
- The sandbox is a choice per project, off by default.

## Board
The kanban board is a view of these same tasks, not a second system.

## Version one
- Agents: Claude Code, Codex, Antigravity. More through plugins.
- Chat, tabs and splits, files and editor, terminal, git, agent teams, board, scheduled tasks.
- Built-in browser shared by the user and agents, with "point at something and tell the agent what to change".
- "Needs you": one list of open questions, approvals and finished results.
- A spending limit per task, and checkpoints that rewind chat and code together.
- Plugins with permission levels (data only, commands, sandboxed panels, trusted code). They can add themes, panels, agents, roles, skills and team workflows. Built-in categories use the same plugin API. Approval dialogs cannot be themed or replaced.
- Plugin Studio: the user describes a plugin, an agent builds it with a live preview, the user reviews its permissions and installs it, and can roll back.

## Look
Material You as on Google Pixel (Material 3 Expressive): a full palette from one seed colour or the wallpaper, tonal surfaces, expressive shapes, spring motion, light and dark. Colour, shape, type, motion, spacing and icons are all theme tokens that plugins can set.

## Later, not now
Mobile app, and connecting to a standalone server or to the app on another computer. The engine therefore runs as a separate process from the window from the start.

## Technology
Electron, React, TypeScript. Own component set; colour from Google's material-color-utilities.
