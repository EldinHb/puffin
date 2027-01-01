import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { closeToOthers, connectionKey, copiesFolder, filesFolder, openDataFolder, privateFile } from '../system/data-folder.ts';
import { AntigravityAgent } from './agents/antigravity.ts';
import { ClaudeAgent } from './agents/claude.ts';
import { CodexAgent } from './agents/codex.ts';
import { FakeAgent } from './agents/fake.ts';
import { startEngine } from './engine.ts';
import { noDebugger, takeNodeSettings } from '../system/node-settings.ts';
import { kitFiles } from '../system/panel-kit.ts';
import { exitCodeFor } from '../system/problems.ts';
import { logFault } from './log.ts';
import { ScriptedCopies } from './scripted-copies.ts';
import { openerOf } from './remote/open-app.ts';
import { firstVisit, TailscaleWay } from './remote/tailscale.ts';
import { PlayedWay } from './remote/way.ts';
import { rescue } from './rescue.ts';
import { fakeFetch, fakeTokens } from '../plugins/fake-outside.ts';
import { fakePlugins } from '../plugins/fakes.ts';
import { fakeClock } from '../plugins/schedules/fake.ts';
import { browserPlugin } from '../plugins/browser/engine.ts';
import { boardPlugin } from '../plugins/board/engine.ts';
import { filesPlugin } from '../plugins/files/engine.ts';
import { gitPlugin } from '../plugins/git/engine.ts';
import { ledger } from '../plugins/ledger/engine.ts';
import { schedulesPlugin } from '../plugins/schedules/engine.ts';
import { searchPlugin } from '../plugins/search/engine.ts';
import { terminalPlugin } from '../plugins/terminal/engine.ts';
import { Worktrees } from './worktrees.ts';

// The engine's own process. The app starts it with: engine.js <data folder> <socket> <claude|fake>
// With "start-fresh" behind that it only replaces a damaged database, prints what it saved, and ends.
// When it cannot start, its exit code says why; see problems.ts.

declare const __BUILD__: string;

const [, , folder, socketPath, agent, task] = process.argv;
if (!folder || !socketPath || !agent) throw new Error('Usage: engine.js <data folder> <socket> <claude|fake>');

// Electron's binary runs as plain Node because of this. The programs we start must not inherit it.
delete process.env.ELECTRON_RUN_AS_NODE;
takeNodeSettings();

// Without this, Node writes the whole error to engine.log, with whatever is in it.
process.on('uncaughtException', (error) => {
  logFault('something nobody handled', error);
  process.exit(1);
});

noDebugger();

function cannotStart(error: unknown): never {
  logFault('starting', error);
  process.exit(exitCodeFor(error));
}

try {
  openDataFolder(folder);
  // The umask stays that of the user, because agents, git and terminals get it from here. So each file of ours says itself that it is for this user only.
  for (const place of [folder, copiesFolder(folder), filesFolder(folder)]) closeToOthers(place);
} catch (error) {
  cannotStart(error);
}

// One engine per data folder. The system frees this lock when the process ends, also after a crash.
// An engine that is just closing gets a few seconds to do so. `stop` uses the lock, which also keeps
// it from being collected as garbage: that would free it while we run.
const lock = new DatabaseSync(privateFile(join(folder, 'engine.lock')));
try {
  lock.exec('pragma busy_timeout = 5000; begin exclusive');
} catch {
  console.error('Another engine already uses this data folder.');
  process.exit(1);
}

// Before it is ready, so that the app can see whether it does something, and can end it.
writeFileSync(join(folder, 'engine.pid'), String(process.pid), { mode: 0o600 });

if (task === 'start-fresh') {
  try {
    console.log(JSON.stringify(rescue(folder)));
    process.exit(0);
  } catch (error) {
    cannotStart(error);
  }
}

const openApp = openerOf(import.meta.filename, process.execPath, process.env.PUFFIN_HOME);
const scripted = agent === 'fake' ? new ScriptedCopies() : undefined;
rmSync(join(folder, 'trusted-settings.json'), { force: true }); // Of an earlier version.

const engine = await startEngine({
  folder,
  socketPath,
  key: connectionKey(folder),
  build: __BUILD__,
  agents: scripted ? (['fake', 'codex', 'antigravity'] as const).map((id) => new FakeAgent(undefined, id, scripted)) : [new ClaudeAgent(folder), new CodexAgent(folder), new AntigravityAgent(folder)],
  hasStage: scripted !== undefined,
  kit: kitFiles(join(import.meta.dirname, '..')),
  plugins: scripted ? fakePlugins(undefined, (chatId, did) => scripted.didOthers(chatId, did)) : [filesPlugin, searchPlugin, terminalPlugin, gitPlugin, boardPlugin, schedulesPlugin(), browserPlugin, ledger],
  ...(scripted && { fetchPlugin: fakeFetch(), askToken: fakeTokens, clock: fakeClock }),
  // With the fake agent the real Tailscale is only touched when somebody says so, by hand.
  way: scripted && process.env.PUFFIN_TAILSCALE !== 'real' ? () => new PlayedWay(folder) : (memory) => new TailscaleWay(memory, undefined, firstVisit),
  web: join(import.meta.dirname, '..', 'web'),
  ...(openApp && { openApp }),
  copies: scripted ?? ((store, queue, kept) => new Worktrees(store, copiesFolder(folder), kept, queue)),
  onDamaged: stop,
  onDone: stop,
}).catch(cannotStart);

process.on('SIGTERM', () => void engine.endPrograms().finally(stop));

function stop() {
  engine.close();
  lock.close();
  process.exit(0);
}
