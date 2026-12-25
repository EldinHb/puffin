import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, statfsSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { eventually, firstOf, stop } from './engine-client.ts';
import { keptPlaceOf, otherKeptPlaces } from '../src/engine/kept.ts';
import { takeAway } from '../src/engine/plugins.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import { accept, begin, changesNothing, copiesRoot, git, home, inputs, project, result, setCopies, settled, startReal, write } from './worktree-client.ts';

// On a disk of its own, because only the room that is left on it tells whether a copy shares anything.

const MB = 1_000_000;
const before = process.env.TMPDIR;
let room: string;
const free = () => {
  const { bavail, bsize } = statfsSync(room);
  return bavail * bsize;
};
/** The disk is a moment late with it. */
async function freeNow(): Promise<number> {
  let last = -1;
  await eventually(() => {
    execFileSync('/bin/sync');
    const now = free();
    const isSame = now === last;
    last = now;
    expect(isSame).toBe(true);
  });
  return last;
}

describe.skipIf(platform() !== 'darwin')('a small disk', () => {
  beforeAll(() => {
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-disk-')));
    room = join(outside, 'at');
    mkdirSync(room);
    const image = join(outside, 'disk.dmg');
    execFileSync('/usr/bin/hdiutil', ['create', '-quiet', '-size', '400m', '-fs', 'APFS', '-volname', 'puffin-test', image]);
    execFileSync('/usr/bin/hdiutil', ['attach', '-quiet', '-nobrowse', '-mountpoint', room, image]);
    process.env.TMPDIR = room;
    return () => {
      process.env.TMPDIR = before;
      execFileSync('/usr/bin/hdiutil', ['detach', '-quiet', '-force', room]);
      rmSync(outside, { recursive: true });
    };
  }, 60_000);

  test('a copy shares its files, its history, the listed files and what Accept puts aside with the project', async () => {
    for (let index = 0; index < 4; index++) writeFileSync(join(project, `large${index}.bin`), randomBytes(20 * MB));
    git('add', '.');
    git('commit', '-qm', 'large');
    writeFileSync(join(project, '.env'), randomBytes(20 * MB)); // Ignored, and listed.
    mkdirSync(join(project, 'node_modules'));
    writeFileSync(join(project, 'node_modules/x.bin'), randomBytes(20 * MB));
    const all = [await freeNow()];
    const begun = await begin('echo 1 > n.txt', { copies: ['.env', 'node_modules'] });
    all.push(await freeNow());
    const { chatId } = await begun.client.ask('startChat', { projectId: begun.client.state.projects[0]!.id, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'cat large0.bin .env node_modules/x.bin | wc -c; echo x >> large1.bin; echo 2 > n.txt' });
    await settled(begun.client, chatId, 1);
    expect(begun.client.texts(chatId).at(-1)!.trim()).toBe(String(60 * MB));
    all.push(await freeNow());
    const used = all.slice(1).map((now, index) => Math.round((all[index]! - now) / MB));
    expect(used[0], `${used.join(' and ')} MB for a copy of 200 MB`).toBeLessThan(8);
    expect(used[1], 'one file of 20 MB changed, and is in git now').toBeLessThan(50);
    expect(firstOf(begun.client).copies).toEqual(['.env', 'node_modules']);
  });

  test('what Accept replaces in a project on another disk is kept at the top of that disk, for this user only', async () => {
    const other = mkdtempSync(join(before ?? '/tmp', 'puffin-data-')); // As if the data folder is on the usual disk.
    stop();
    setCopies((store) => new Worktrees(store, copiesRoot, join(other, 'kept')));
    await startReal();
    const begun = await begin('echo six >> a.txt');
    expect(await accept(begun)).toMatchObject({ ok: true });
    const { kept } = await begun.client.ask('listKept', {});
    const place = join(room, `.puffin-kept-${process.getuid!()}`);
    expect(kept).toMatchObject([{ kind: 'replaced', from: project, files: ['a.txt'], place: expect.stringContaining(`${place}/`) as unknown }]);
    expect(lstatSync(place).mode & 0o777).toBe(0o700);
    expect(otherKeptPlaces([project])).toContain(join(project, '.git/puffin-kept'));
    // Someone else's folder is not used for it.
    chmodSync(place, 0o755);
    expect(keptPlaceOf(join(other, 'kept'), project)).toBeNull();
    // What the user removes then goes where the list looks, also from a linked worktree. Without git there is no place.
    const linked = join(home, 'linked');
    git('worktree', 'add', '-q', linked);
    expect(await takeAway(linked, 'b.txt', 'Files', join(other, 'kept'))).toContain(`${join(project, '.git/puffin-kept')}/`);
    expect((await begun.client.ask('listKept', {})).kept).toContainEqual(expect.objectContaining({ kind: 'removed-file', from: join(linked, 'b.txt') }));
    write('x.txt', 'x', join(home, 'plain'));
    const said = (path: string) => takeAway(join(home, 'plain'), path, 'Files', join(other, 'kept')).then(() => null, (error: Error) => error.message);
    expect(await said('x.txt')).toBe('Puffin has no place on this disk to keep x.txt. Nothing was changed.');
    symlinkSync(project, join(home, 'plain/out'));
    expect(await said('out/a.txt')).toContain('leads out of this folder');
    rmSync(place, { recursive: true });
    rmSync(other, { recursive: true });
  });

  test('a disk that is full or nearly full is named, nothing changes, and with room again it works', async () => {
    const begun = await begin('i=1; while [ $i -le 200 ]; do head -c 8000 /dev/urandom > f$i.bin; i=$((i+1)); done; echo x >> a.txt');
    const full = async <T>(leave: number, work: () => Promise<T>) => {
      const file = openSync(join(home, 'filler'), 'w');
      for (const size of [1 << 20, 1 << 16, 1 << 12]) {
        const block = Buffer.alloc(size, 7);
        while (free() - size > leave) {
          try {
            writeSync(file, block);
          } catch {
            break;
          }
        }
      }
      closeSync(file);
      return work().finally(() => rmSync(join(home, 'filler')));
    };
    for (const leave of [0, 5.5 * MB, 6.5 * MB, 8 * MB]) {
      const answer = await full(leave, () => changesNothing(() => accept(begun)));
      expect(answer, `${leave} left`).toMatchObject({ ok: false, problem: { message: expect.stringMatching(/^The disk is full\./) as unknown, fix: expect.stringContaining('Make some room') as unknown } });
    }
    write('mine.txt', 'mine\n');
    expect(await accept(begun)).toMatchObject({ ok: true });
    expect([result(begun).state, inputs.length]).toEqual(['accepted', 1]);
  });
});
