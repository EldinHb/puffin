// `npm run test:whole`: every test of vitest, also the slow ones that `npm test` leaves out.
import { spawnSync } from 'node:child_process';
import { ofTheUser } from './whole.ts';

const args = ofTheUser(process.argv.slice(2), 'Run the files about your change: npx vitest run tests/x.test.ts');
process.exitCode = spawnSync('npx', ['vitest', 'run', ...args], { stdio: 'inherit', env: { ...process.env, PUFFIN_TESTS: 'whole' } }).status ?? 1;
