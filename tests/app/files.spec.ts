import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bridge } from '../../src/protocol/index.ts';
import { expect, test, type Puffin } from './driver.ts';

const FIXTURES = join(import.meta.dirname, '..', 'fixtures');

const stillsOf = (puffin: Puffin, video: string) => puffin.page.evaluate((path) => (window as unknown as { puffin: Bridge }).puffin.stillsOf(path), video);

for (const [name, hasSound] of [['clip.mp4', true], ['clip.mov', false], ['clip.webm', false]] as const) {
  test(`pictures from ${name}`, async ({ puffin }) => {
    const { file, video } = await puffin.ask('addFile', { file: { from: join(FIXTURES, name) } });
    const stills = await stillsOf(puffin, video!);
    expect(stills).toMatchObject({ hasSound });
    expect(stills.seconds).toBeCloseTo(3, 0);
    expect(stills.pictures.map(({ at }) => at)).toEqual([0, 0.6, 1.2, 1.7, 2.3, 2.9]);
    // Each is another picture of the clip, in its own size.
    expect(new Set(stills.pictures.map(({ picture }) => picture)).size).toBe(6);
    const size = await puffin.page.evaluate(async (address) => {
      const image = new Image();
      image.src = address;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, stills.pictures[3]!.picture);
    expect(size).toEqual([320, 180]);
    expect((await puffin.ask('addStills', { fileId: file.id, stills })).file).toMatchObject({ kind: 'video', stills: 6, hasSound });
    expect((await puffin.ask('loadFile', { fileId: file.id, isLarge: true })).stills).toHaveLength(6);
  });
}

test('a video that is broken, or not one of a message, gives no pictures', async ({ puffin }) => {
  const none = { seconds: null, hasSound: null, pictures: [] };
  const broken = join(puffin.home, 'broken.mp4');
  mkdirSync(puffin.home, { recursive: true });
  writeFileSync(broken, Buffer.from('\0\0\0\x20ftypisom and nothing more', 'latin1'));
  const { video } = await puffin.ask('addFile', { file: { from: broken } });
  expect(await stillsOf(puffin, video!)).toEqual(none);
  expect(await stillsOf(puffin, join(FIXTURES, 'clip.mp4'))).toEqual(none);
  // And one after it works again.
  const good = await puffin.ask('addFile', { file: { from: join(FIXTURES, 'clip.mp4') } });
  expect((await stillsOf(puffin, good.video!)).pictures).toHaveLength(6);
});
