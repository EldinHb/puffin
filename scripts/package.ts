// `npm run package`: makes the app for macOS in dist/, from what is in out/. Arguments go to electron-builder, such as
// `npm run package -- --dir` for only the unpacked app.
import { spawnSync } from 'node:child_process';
import { packaging } from './packaging.ts';

if (process.platform !== 'darwin') throw new Error('Puffin is only packaged for macOS, on a Mac.');
const { args, env } = packaging(process.env);
const { status } = spawnSync('npx', ['electron-builder', '--mac', '--publish', 'never', ...args, ...process.argv.slice(2)], { stdio: 'inherit', env });
process.exitCode = status ?? 1;
