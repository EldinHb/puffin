// `npm run test:app`: builds, then runs the specs that are named, such as `npm run test:app -- git chat`. Without a name all of them, for the user.
import { spawnSync } from 'node:child_process';
import { appArgs, appRuns } from './app-runs.ts';
import { ofTheUser } from './whole.ts';

const given = process.argv.slice(2);
const { names, rest } = appArgs(given);
const runs = names.length ? appRuns(names, rest) : [['test', ...ofTheUser(given, 'Name the specs about your change: npm run test:app -- git chat')]];
for (const command of [['electron-vite', 'build', '--logLevel', 'warn'], ...runs.map((args) => ['playwright', ...args])]) {
  const { status } = spawnSync('npx', command, { stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}
