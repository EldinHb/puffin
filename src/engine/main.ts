import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connectionKey, openDataFolder } from '../system/data-folder.ts';
import { ClaudeAgent } from './agents/claude.ts';
import { FakeAgent } from './agents/fake.ts';
import { startEngine } from './engine.ts';
import { logFault } from './log.ts';

// The engine's own process. The app starts it with: engine.js <data folder> <socket> <claude|fake>

declare const __BUILD__: string;

const [, , folder, socketPath, agent] = process.argv;
if (!folder || !socketPath || !agent) throw new Error('Usage: engine.js <data folder> <socket> <claude|fake>');

// Electron's binary runs as plain Node because of this. The programs we start must not inherit it.
delete process.env.ELECTRON_RUN_AS_NODE;

// Everything in the data folder, including the socket, is for this user only.
process.umask(0o077);
openDataFolder(folder);

// Without this, Node writes the whole error to engine.log, with whatever is in it.
process.on('uncaughtException', (error) => {
  logFault('something nobody handled', error);
  process.exit(1);
});

// One engine per data folder. The system frees this lock when the process ends, also after a crash.
// An engine that is just closing gets a few seconds to do so. `stop` uses the lock, which also keeps
// it from being collected as garbage: that would free it while we run.
const lock = new DatabaseSync(join(folder, 'engine.lock'));
try {
  lock.exec('pragma busy_timeout = 5000; begin exclusive');
} catch {
  console.error('Another engine already uses this data folder.');
  process.exit(1);
}

rmSync(join(folder, 'trusted-settings.json'), { force: true }); // Of an earlier version.

const engine = await startEngine({
  folder,
  socketPath,
  key: connectionKey(folder),
  build: __BUILD__,
  agents: agent === 'fake' ? [new FakeAgent()] : [new ClaudeAgent(folder)],
  onDone: stop,
});
writeFileSync(join(folder, 'engine.pid'), String(process.pid));

process.on('SIGTERM', stop);

function stop() {
  engine.close();
  lock.close();
  process.exit(0);
}
