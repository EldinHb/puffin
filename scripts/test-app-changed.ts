// `npm run test:app:changed`: builds, then runs the specs of the app that belong to what changed since main.
import { spawnSync } from 'node:child_process';
import { appRuns } from './app-runs.ts';
import { changes, EVERYWHERE, forApp } from './changed.ts';

const run = (...args: string[]) => {
  const { status } = spawnSync('npx', args, { stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
};

const found = changes();
const choice = found ? forApp(found) : { all: 'there is no branch main to compare with' };
const given = process.argv.slice(2);
if ('only' in choice && !choice.only.length) console.log('test:app:changed: no spec of the app belongs to what changed.');
else {
  // All of them is for the user to ask. Then only those that look over the whole window, and those that are known to belong to it.
  const names = 'only' in choice ? choice.only : [...new Set([...EVERYWHERE, ...(choice.also ?? [])])].sort();
  if ('all' in choice) console.log(`test:app:changed: ${choice.all}, so nobody knows all the specs that belong to it. Only ${names.join(', ')} run. Name the others that are about your change: npm run test:app -- git chat`);
  else console.log(`test:app:changed: ${names.join(', ')}.`);
  run('electron-vite', 'build', '--logLevel', 'warn');
  for (const args of appRuns(names, given)) run('playwright', ...args);
}
