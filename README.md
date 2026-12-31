<p align="center">
  <img src="design/logo/puffin-icon.png" width="140" alt="The logo of Puffin: a small round puffin">
</p>

<h1 align="center">Puffin</h1>

<p align="center">A desktop app for working with coding agents. You talk, watch the work, and accept the result.</p>

![A team of agents at work in a chat, with a command that waits for approval](design/screenshots/app/136-team-at-work.png)

## What it does

- **Works with the agents you have**: Claude Code, Codex and Antigravity, with your own sign-in.
- **Keeps your folder safe**: each chat can work in its own copy of your project. Nothing lands on your branch until you accept it.
- **Runs a team**: for bigger work, several agents build side by side and another one reviews.
- **Lets you decide how much to allow**: from asking about each step to full access.
- **Has the rest within reach**: files, terminal, git, pull requests, a board, schedules and a browser.
- **Can be extended** with [plugins](docs/plugins.md).

| Chats side by side | One inbox for what needs you |
| --- | --- |
| ![Two chats side by side, one of them with a question](design/screenshots/app/05-panes.png) | ![The inbox, with a result that is ready to accept](design/screenshots/app/159-inbox-finished.png) |

## Get started

You need macOS, [Node.js](https://nodejs.org) 22.13 or later, and at least one of the agents, installed and signed in.

```sh
git clone https://github.com/EldinHb/puffin.git
cd puffin
npm install
npm start
```

Only want to look around? `npm run dev` starts Puffin with a fake agent, which costs nothing.

## Working on Puffin

[docs/development.md](docs/development.md) tells how it is set up, and [AGENTS.md](AGENTS.md) which tests to run.
