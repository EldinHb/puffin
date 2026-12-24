import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FakeAgent } from './agents/fake.ts';
import { startEngine } from './engine.ts';

// The engine's own process. The app starts it with: engine.js <data folder> <socket> [--fake-agent]

declare const __BUILD__: string;

const [, , folder, socketPath, ...flags] = process.argv;
if (!folder || !socketPath) throw new Error('Usage: engine.js <data folder> <socket> [--fake-agent]');

// Electron's binary runs as plain Node because of this. The programs we start must not inherit it.
delete process.env.ELECTRON_RUN_AS_NODE;

// Everything in the data folder, including the socket, is for this user only.
process.umask(0o077);
chmodSync(folder, 0o700);

// One engine per data folder. The system frees this lock when the process ends, also after a crash.
// An engine that is just closing gets a few seconds to do so.
const lock = new DatabaseSync(join(folder, 'engine.lock'));
lock.exec('pragma busy_timeout = 5000; begin exclusive');

const engine = await startEngine({
  folder,
  socketPath,
  build: __BUILD__,
  agents: flags.includes('--fake-agent') ? [new FakeAgent()] : [],
  onReplaced: stop,
});
writeFileSync(join(folder, 'engine.pid'), String(process.pid));

process.on('SIGTERM', stop);

function stop() {
  engine.close();
  process.exit(0);
}
