import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { sayItGoesOn } from '../src/app/first-quit.ts';

test('it is said at the first quit while other devices can come, and never again', () => {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-quit-'));
  const said: string[] = [];
  const quit = (isRemoteOn: boolean) => sayItGoesOn(folder, isRemoteOn, (title) => said.push(title));
  quit(false);
  expect(said).toEqual([]);
  quit(true);
  quit(true);
  expect(said).toEqual(['Puffin goes on in the background']);
  rmSync(folder, { recursive: true, force: true });
});
