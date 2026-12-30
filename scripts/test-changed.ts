// `npm run test:changed`: the tests of vitest that belong to what changed since main. Also takes what vitest takes.
import { spawnSync } from 'node:child_process';
import { changes, forVitest } from './changed.ts';

const found = changes();
const choice = found ? forVitest(found) : { all: 'there is no branch main to compare with' };
const given = process.argv.slice(2);
if ('only' in choice && !choice.only.length) console.log('test:changed: no test of vitest belongs to what changed.');
else {
  if ('all' in choice) console.log(`test:changed: all quick tests run, because ${choice.all}.`);
  else console.log(`test:changed: the tests that import one of ${choice.only.length} changed files.`);
  const args = 'all' in choice ? ['run', ...given] : ['related', '--run', '--passWithNoTests', ...choice.only, ...given];
  process.exitCode = spawnSync('npx', ['vitest', ...args], { stdio: 'inherit', env: { ...process.env, PUFFIN_TESTS: 'quick' } }).status ?? 1;
  console.log('test:changed: the slow files of tests/slow.ts are not in this. Name the ones that are about your change: npx vitest run tests/x');
}
