import { expect, test } from 'vitest';
import { mayFromAfar } from '../src/engine/remote/allowed.ts';
import { rangeIn } from '../src/engine/remote/pages.ts';
import { Pairing } from '../src/engine/remote/pairing.ts';
import { FolderName, requests, type Method } from '../src/protocol/index.ts';

// What decides, without an engine. The rest of what comes from afar is in remote.test.ts.

test('nobody can go on guessing', () => {
  const pairing = new Pairing(() => {});
  const codes = Array.from({ length: 31 }, () => {
    const { code } = pairing.start({});
    try {
      pairing.check('00000-00000');
    } catch (error) {
      return { code, said: (error as { problem: { code: string } }).problem.code };
    }
    throw new Error('It was right.');
  });
  expect(codes.slice(0, 30).every(({ said }) => said === 'wrong-code')).toBe(true);
  expect(codes[30]!.said).toBe('too-many');
  expect(new Set(codes.map(({ code }) => code)).size).toBe(31);
  pairing.end();
});

test.each([
  ['bytes=0-0', [0, 0]], ['bytes=5-', [5, 9]], ['bytes=5-99', [5, 9]], ['bytes=-3', [7, 9]], ['bytes=-99', [0, 9]],
  ['bytes=10-', 'none'], ['bytes=-0', 'none'], ['bytes=5-2', null], ['bytes=0-1,3-4', null], ['lines=1-2', null], ['bytes=-', null], [undefined, null],
])('of ten bytes, %s is %j', (header, range) => expect(rangeIn(header, 10)).toEqual(range));

test('only these are closed from afar as a whole', () => {
  const closed = (Object.keys(requests) as Method[]).filter((method) => !['callPlugin', 'watchPlugin'].includes(method) && !mayFromAfar(method, {}));
  expect(closed.sort()).toEqual([
    'answerPluginSignIn', 'beginPluginSignIn', 'bindPluginKey', 'cancelPluginSignIn', 'closedPluginAccounts', 'closedPluginKeys', 'leaveOutPlugins',
    'openPluginAccounts', 'openPluginKeys', 'panelClosed', 'pluginFailed', 'putPluginKey', 'serveBrowser', 'showPlugins', 'tellFar',
  ]);
});

test('a folder gets a plain name', () => {
  for (const name of ['garden', 'My project (2)', 'één', 'a.b']) expect([name, FolderName.safeParse(name).success]).toEqual([name, true]);
  for (const name of ['.git', '..', 'a/b', 'a:b', 'a\\b', 'a\nb', '\u202egnp', '', ' ']) expect([name, FolderName.safeParse(name).success]).toEqual([name, false]);
});
