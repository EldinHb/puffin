// The app: starts the engine detached, then quits.
import { app } from 'electron'; import { spawn } from 'node:child_process'; app.dock?.hide();
app.whenReady().then(() => { spawn(process.execPath, [new URL('./engine.mjs', import.meta.url).pathname, process.env.SPIKE_DIR], { detached: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).unref(); setTimeout(() => app.exit(), 300); });
