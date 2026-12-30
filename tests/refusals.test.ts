import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Refusals } from '../src/engine/refusals.ts';
import type { Store } from '../src/engine/store.ts';
import { marked } from '../src/platform/mac/sandbox.ts';
import { eventually } from './engine-client.ts';

const store = { addProcess: () => {}, removeProcess: () => {}, write: (work: () => void) => work() } as unknown as Store;
/** What still reads the log for this mark. */
const readers = (mark: string) => execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter((line) => line.includes(mark)).map((line) => Number.parseInt(line, 10));

describe.skipIf(platform() !== 'darwin')('what the sandbox refused', () => {
  let folder: string;
  beforeEach(() => void (folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-refusals-')))));
  afterEach(() => rmSync(folder, { recursive: true }));

  test('is known from the system, and the reader is gone after it', async () => {
    const refusals = new Refusals(store, folder);
    await refusals.ready();
    expect(readers(refusals.mark).length).toBeGreaterThan(0);
    writeFileSync(join(folder, 'x'), '');
    const profile = `(version 1)(allow default)(deny file-read* (literal "${folder}/x") ${marked(refusals.mark)})(deny network-outbound ${marked(refusals.mark)})`;
    execFileSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', '-c', `cat ${folder}/x; nc -z -w 1 127.0.0.1 5432; true`], { stdio: 'ignore' });
    const all = await refusals.all();
    expect([all!.places.has(`${folder}/x`), [...all!.ports]]).toEqual([true, [5432]]);
    await refusals.end();
    expect(readers(refusals.mark)).toEqual([]);
  });

  test('is not known when the reader ended too early', async () => {
    const refusals = new Refusals(store, folder);
    await refusals.ready();
    expect(await refusals.all()).not.toBeNull();
    for (const pid of readers(refusals.mark)) process.kill(pid, 'SIGKILL');
    expect(await refusals.all()).toBeNull();
    await refusals.end();
  });

  test('has no reader any more when the engine is killed', async () => {
    const script = `import { Refusals } from ${JSON.stringify(join(import.meta.dirname, '../src/engine/refusals.ts'))};
const one = new Refusals({ addProcess() {}, removeProcess() {}, write: (work) => work() }, ${JSON.stringify(folder)}); await one.ready(); console.log(one.mark); setInterval(() => {}, 1000);`;
    const engine = spawn(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
    const mark = await new Promise<string>((resolve) => engine.stdout.setEncoding('utf8').once('data', (text: string) => resolve(text.trim())));
    expect(mark).toMatch(/^puffin-/);
    expect(readers(mark).length).toBeGreaterThan(0);
    engine.kill('SIGKILL');
    await eventually(() => expect(readers(mark)).toEqual([]));
  });
});
