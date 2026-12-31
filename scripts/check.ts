// `npm run check`: the three type checks and the lint, side by side. All of them run, also after one failed.
import { spawn } from 'node:child_process';

const tsc = (name: string) => ['tsc', '-p', `tsconfig.${name}.json`, '--incremental', '--tsBuildInfoFile', `node_modules/.cache/tsc/${name}.tsbuildinfo`];
// The lint keeps no cache: its rules read types of other files, and a cache would not see that those changed.
const steps = [tsc('node'), tsc('ui'), tsc('tests'), ['eslint', '.']];
// The lint holds the types of the whole project. On a computer with little memory, as at GitHub, Node stops at 2 GB by itself, and that is not enough.
const NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=4096`.trim();

const codes = await Promise.all(steps.map((args) => new Promise<number>((done) => {
  const child = spawn('npx', args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS, FORCE_COLOR: process.stdout.isTTY ? '1' : '0' } });
  let said = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (said += text));
  child.stderr.setEncoding('utf8').on('data', (text: string) => (said += text));
  child.on('close', (code) => {
    if (code !== 0) console.log(`\n✗ ${args.join(' ')}\n${said}`);
    else console.log(`✓ ${args.slice(0, 3).join(' ')}`);
    done(code ?? 1);
  });
})));
process.exitCode = codes.some((code) => code !== 0) ? 1 : 0;
