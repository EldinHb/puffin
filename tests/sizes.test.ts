import { expect, test } from 'vitest';
import { fileSize, LARGEST_FILE, LARGEST_PASTED, requests, sizeAbove } from '../src/protocol/index.ts';

test('a size counts as the Finder does', () => {
  expect([0, 1, 900, 24_600, 999_600, 1_900_000_000, 80_000_000_000].map(fileSize)).toEqual(['0 bytes', '1 byte', '900 bytes', '25 kB', '1 MB', '1.9 GB', '80 GB']);
});

test('no file that is accepted shows a size above the limit, and no refused one shows the limit itself', () => {
  expect([LARGEST_FILE - 1, LARGEST_FILE, LARGEST_PASTED].map(fileSize)).toEqual(['500 MB', '500 MB', '20 MB']);
  expect([LARGEST_FILE + 1, 520_000_000].map(sizeAbove)).toEqual(['501 MB', '520 MB']);
});

test('what is pasted fits as text up to the limit, and not beyond', () => {
  const fits = (bytes: number) => requests.addFile.params.safeParse({ file: { name: 'a', data: Buffer.alloc(bytes).toString('base64') } }).success;
  expect([LARGEST_PASTED, LARGEST_PASTED + 3].map(fits)).toEqual([true, false]);
});
