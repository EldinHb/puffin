# Spikes

Throwaway experiments behind `docs/architecture.md`. Run on 24 December 2026, macOS 27.0.1, Apple silicon. Real output is in `results/`, with home folder and email addresses removed.

`npm install`, then:

| Command | Shows | Output |
| --- | --- | --- |
| `node agents/claude.mjs` | Claude Code through the Agent SDK | `claude.txt` |
| `node agents/codex.mjs` | Codex through app-server | `codex.txt` |
| `node agents/antigravity.mjs` | Antigravity through ACP | `antigravity.txt`, `antigravity-capabilities.json` |
| `node agents/antigravity-rewind.mjs` | Rewinding an Antigravity chat, use during a turn | `antigravity-rewind.txt` |
| `node agents/gates.mjs` | Push and commit gates, rewind, talking to a busy agent | `gates.txt` |
| `npx electron browser/main.mjs` | Browser shared by user and agent (shows a window for a few seconds) | `browser.txt`, two pictures |
| `npx electron plugin-panel/main.mjs` | A hostile plugin panel | `plugin-panel.txt` |
| `sh git/accept.sh` | Accept and checkpoints beside uncommitted work | `git.txt` |
| `sh engine/run.sh` | An engine that outlives the app, and a hard kill | `engine.txt` |

The agent scripts use your own logins and spend a little of your quota. They work in a temporary folder and delete it.

Versions: Claude Code 2.1.358 with Agent SDK 0.3.358, Codex CLI 0.177.4, agy 1.6.4 (it updated itself from 1.5.30 during the session), ACP SDK 2.16.0, MCP SDK 1.32.3, Electron 45.8.2 (Chromium 156, Node 24.24.0).

## Read the results with care

- `codex.mjs` uses the approval policy `untrusted`, which Codex's documentation has since retired. `gates.mjs` uses `on-request`, the one to build on.
- In `gates.txt` Codex could not commit in a linked worktree. The script did not record why. Its documentation says `.git` is read-only in that sandbox.
- In `browser.txt` nothing shows the native view in front of our HTML. That needs screen recording permission, which was not given.
- `prefetch` in the plugin test covers requests, not DNS lookups.
- In `plugin-panel.txt`, `nested frame LOADED` is Chromium's own error page and `beacon true` only means it was queued. The line "all layers, hits" is what the server received.
