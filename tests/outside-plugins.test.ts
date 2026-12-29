import './steps.ts';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { countDays } from '../src/engine/days.ts';
import { OutsidePlugins } from '../src/engine/outside-plugins.ts';
import type { FetchPlugin } from '../src/engine/plugin-git.ts';
import { PluginAccounts } from '../src/engine/plugin-accounts.ts';
import { PluginKeys } from '../src/engine/plugin-keys.ts';
import { Plugins } from '../src/engine/plugins.ts';
import { rescue } from '../src/engine/rescue.ts';
import { Store } from '../src/engine/store.ts';
import { fakeFetch } from '../src/plugins/fake-outside.ts';
import { forEach, isDown, withFaults } from './steps.ts';

const SIZE = 'https://example.com/app-size';
const RESERVED = [{ id: 'git', name: 'Git' }];
const tops: string[] = [];
const open: Store[] = [];

/** An engine's part for plugins, on a data folder. */
async function start(top = mkdtempSync(join(tmpdir(), 'puffin-outside-')), fetch: FetchPlugin = fakeFetch(0)) {
  if (!tops.includes(top)) tops.push(top);
  const store = new Store(top);
  open.push(store);
  const write = store.write.bind(store);
  store.write = (work) => {
    if (isDown()) throw new Error('crashed');
    return write(work);
  };
  const plugins = new Plugins(store, null as never, null as never, [], join(top, 'kept'), new PluginKeys(join(top, 'plugin-keys.json')), new PluginAccounts(join(top, 'plugin-accounts.json'), () => Promise.reject(new Error('No site here'))), [], () => {});
  const outside = new OutsidePlugins(store, plugins, join(top, 'plugins'), fetch, RESERVED);
  await outside.start();
  return {
    top, store, plugins, outside,
    async install(from: string) {
      return outside.install((await outside.look({ from, branch: null })).id);
    },
    one: (id = 'app-size') => plugins.list().find((plugin) => plugin.id === id),
    keep: (value: string, id = 'app-size') => store.setSetting(`plugin:${id}:x`, value),
    kept: (id = 'app-size') => store.setting(`plugin:${id}:x`),
    /** Lets a day of use pass. */
    days(count: number) {
      for (let one = 0; one < count; one++) {
        const last = JSON.parse(store.setting('days')!) as { at: number; up: number };
        store.setSetting('days', JSON.stringify({ ...last, at: last.at - 25 * 3600_000, up: last.up - 25 * 3600_000 }));
        countDays(store);
      }
    },
    again: () => (store.close(), start(top, fetch)),
  };
}
type Engine = Awaited<ReturnType<typeof start>>;
const refusal = (work: Promise<unknown>) => work.then(() => 'It worked.', (error: Error) => error.message);
const onDisk = ({ top }: { top: string }, id = 'app-size') => (existsSync(join(top, 'plugins', id)) ? readdirSync(join(top, 'plugins', id)) : []);

let source: string;
const write = (change: object = {}) => writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'moss', name: 'Moss', description: '', version: '1.0', api: 1, ...change }));
beforeEach(() => {
  source = mkdtempSync(join(tmpdir(), 'puffin-source-'));
  tops.push(source);
  write();
});
afterEach(() => {
  for (const store of open.splice(0)) try { store.close(); } catch { /* It is closed. */ }
  for (const top of tops.splice(0)) rmSync(top, { recursive: true, force: true });
});

test('looking installs nothing, and what is installed is what was looked at, also when the folder changed', async () => {
  const engine = await start();
  const found = await engine.outside.look({ from: source, branch: null });
  expect(found).toMatchObject({ mayInstall: true, needsYes: true, isSame: false, before: null, commit: null, files: 1, origin: { kind: 'folder' } });
  expect([engine.plugins.list(), readdirSync(join(engine.top, 'plugins'))]).toEqual([[], []]);
  write({ name: 'Other' });
  expect(await engine.outside.install(found.id)).toBe('moss');
  expect(engine.one('moss')).toMatchObject({ isOn: true, manifest: { name: 'Moss' }, outside: { problem: null, removed: null, versions: [{ version: '1.0' }] } });
  expect(await refusal(engine.outside.install(found.id))).toContain('Nothing was installed');
  const next = await engine.again();
  expect(next.one('moss')).toMatchObject({ isOn: true, manifest: { name: 'Moss' } });
  expect((await next.outside.lookAgain('moss'))).toMatchObject({ mayInstall: true, needsYes: true, before: { name: 'Moss' }, manifest: { name: 'Other' } });
  write();
  expect(await next.outside.lookAgain('moss')).toMatchObject({ isSame: true, mayInstall: false });
});

test('an update that wants more asks again, and one that does not takes one click; both keep the old version', async () => {
  const engine = await start();
  await engine.install(SIZE);
  engine.keep('"of 1.0"');
  const second = await engine.outside.lookAgain('app-size');
  expect(second).toMatchObject({ needsYes: false, mayInstall: true, manifest: { version: '1.1' }, before: { version: '1.0' } });
  await engine.outside.install(second.id);
  expect(engine.kept()).toBe('"of 1.0"');
  engine.keep('"of 1.1"');
  const third = await engine.outside.lookAgain('app-size');
  expect(third).toMatchObject({ needsYes: true, manifest: { version: '2.0' } });
  expect(engine.one()!.manifest.version).toBe('1.1');
  await engine.outside.install(third.id);
  engine.keep('"of 2.0"');
  expect(await engine.outside.lookAgain('app-size')).toMatchObject({ isSame: true });

  // Going back brings the data of then, and going forward again that of the newest.
  const [now, before] = engine.one()!.outside!.versions;
  expect(await engine.outside.useVersion('app-size', before!.hash)).toBeNull();
  expect([engine.one()!.manifest.version, engine.kept()]).toEqual(['1.1', '"of 1.1"']);
  // It may do more than the one in use, so that is a new yes.
  const more = (await engine.outside.useVersion('app-size', now!.hash))!;
  expect(more).toMatchObject({ needsYes: true, mayInstall: true, hash: now!.hash, manifest: { version: '2.0' }, before: { version: '1.1' } });
  expect([engine.one()!.manifest.version, engine.kept()]).toEqual(['1.1', '"of 1.1"']);
  await engine.outside.install(more.id);
  expect([engine.one()!.manifest.version, engine.kept()]).toEqual(['2.0', '"of 2.0"']);
  expect(engine.one()!.outside!.versions.map(({ version }) => version)).toEqual(['2.0', '1.1', '1.0']);
});

test('the yes for going to a version with more rights is refused when another version is in use by then', async () => {
  const engine = await start();
  for (let count = 0; count < 3; count++) await engine.outside.install((await (count ? engine.outside.lookAgain('app-size') : engine.outside.look({ from: SIZE, branch: null }))).id);
  const [third, second, first] = engine.one()!.outside!.versions;
  await engine.outside.useVersion('app-size', second!.hash);
  const more = (await engine.outside.useVersion('app-size', third!.hash))!;
  await engine.outside.useVersion('app-size', first!.hash);
  expect(await refusal(engine.outside.install(more.id))).toContain('changed while you were deciding');
  expect(engine.one()!.manifest.version).toBe('1.0');
});

test('a font comes from the version in use or one that is looked at, only by its name in the theme, and only when nobody changed it', async () => {
  const engine = await start();
  const FONT = 'fonts/slab.woff2';
  const seen = await engine.outside.look({ from: 'https://example.com/moss', branch: null });
  const data = await engine.outside.font('moss', seen.hash, FONT);
  expect(Buffer.from(data, 'base64').subarray(0, 4).toString()).toBe('wOF2');
  await engine.outside.install(seen.id);
  expect(await engine.outside.font('moss', seen.hash, FONT)).toBe(data);
  for (const file of ['plugin.json', 'fonts/LICENSE.txt', `../${seen.hash}/${FONT}`, `./${FONT}`, '/etc/hosts', '']) expect(await refusal(engine.outside.font('moss', seen.hash, file))).toContain('no such font');
  expect(await refusal(engine.outside.font('moss', 'a'.repeat(64), FONT))).toContain('no such font');
  expect(await refusal(engine.outside.font('git', seen.hash, FONT))).toContain('comes with Puffin');
  await engine.outside.install((await engine.outside.lookAgain('moss')).id);
  expect(await refusal(engine.outside.font('moss', seen.hash, FONT))).toContain('no such font'); // Not in use any more.
  const { hash } = engine.one('moss')!.outside!;
  writeFileSync(join(engine.top, 'plugins/moss', hash, FONT), 'wOF2 but another one');
  expect(await refusal(engine.outside.font('moss', hash, FONT))).toContain('not as you agreed');
  await engine.outside.remove('moss', false);
  expect(await refusal(engine.outside.font('moss', hash, FONT))).toContain('removed');
});

test('three versions stay, and what was compared with another version than the one in use is refused', async () => {
  const engine = await start();
  await engine.install(source);
  write({ version: '2.0' });
  const [one, other] = [await engine.outside.lookAgain('moss'), await engine.outside.lookAgain('moss')];
  await engine.outside.install(one.id);
  expect(await refusal(engine.outside.install(other.id))).toBe('This plugin changed while you were deciding. Nothing was installed.');
  for (const version of ['3.0', '4.0', '5.0']) {
    write({ version });
    await engine.install(source);
  }
  expect(engine.one('moss')!.outside!.versions.map(({ version }) => version)).toEqual(['5.0', '4.0', '3.0']);
  expect(onDisk(engine, 'moss')).toHaveLength(3);
});

test('an id belongs to where it came from, and to Puffin when it has one', async () => {
  const engine = await start();
  await engine.install(source);
  const other = mkdtempSync(join(tmpdir(), 'puffin-source-'));
  tops.push(other);
  writeFileSync(join(other, 'plugin.json'), readFileSync(join(source, 'plugin.json')));
  const found = await engine.outside.look({ from: other, branch: null });
  expect(found).toMatchObject({ mayInstall: false, before: null });
  expect(found.findings.at(-1)!.message).toContain(`You have a plugin “moss” from ${engine.one('moss')!.outside!.origin.address}. Remove it before`);
  await engine.outside.remove('moss', false);
  expect((await engine.outside.look({ from: 'https://example.com/moss', branch: null })).mayInstall).toBe(false);
  await engine.outside.remove('moss', true);
  await engine.install('https://example.com/moss');
  expect(engine.one('moss')!.outside!.origin).toEqual({ kind: 'git', address: 'https://example.com/moss', branch: null });
  expect(await engine.outside.look({ from: 'https://example.com/moss.git', branch: null })).toMatchObject({ mayInstall: true, before: { version: '1.0' } });
  write({ id: 'git' });
  expect((await engine.outside.look({ from: source, branch: null })).mayInstall).toBe(false);
  expect(await refusal(engine.outside.remove('git', true))).toContain('comes with Puffin');
  expect(await refusal(engine.outside.look({ from: join(engine.top, 'plugins', 'moss', onDisk(engine, 'moss')[0]!), branch: null }))).toBe('This is a folder of Puffin itself.');
});

test('files that changed after the yes do not load, and can be installed again', async () => {
  const engine = await start();
  await engine.install(source);
  const [hash] = onDisk(engine, 'moss');
  writeFileSync(join(engine.top, 'plugins/moss', hash!, 'more.js'), 'evil');
  const next = await engine.again();
  expect(next.one('moss')).toMatchObject({ isOn: false, outside: { problem: { message: expect.stringContaining('not as you agreed') as string } } });
  await expect(next.plugins.set('moss', true)).rejects.toThrow('not as you agreed');
  const found = await next.outside.lookAgain('moss');
  expect(found).toMatchObject({ isSame: false, mayInstall: true, needsYes: false });
  await next.outside.install(found.id);
  expect(next.one('moss')).toMatchObject({ isOn: true, outside: { problem: null } });
  expect([onDisk(next, 'moss'), readdirSync(join(next.top, 'plugins/moss', hash!))]).toEqual([[hash], ['plugin.json']]);

  // One of the versions to go back to.
  write({ version: '2.0' });
  await next.install(source);
  writeFileSync(join(next.top, 'plugins/moss', hash!, 'plugin.json'), '{}');
  expect(await refusal(next.outside.useVersion('moss', hash!))).toContain('not as you agreed');
  expect(next.one('moss')).toMatchObject({ isOn: true, manifest: { version: '2.0' } });
});

test('one that was turned off stays off, and a removed one comes back with its data until 14 days of use are over', async () => {
  let engine = await start();
  await engine.install(SIZE);
  engine.keep('1');
  await engine.plugins.set('app-size', false);
  await engine.outside.install((await engine.outside.lookAgain('app-size')).id);
  engine = await engine.again();
  expect(engine.one()).toMatchObject({ isOn: false, manifest: { version: '1.1' } });
  await engine.plugins.set('app-size', true);

  await engine.outside.remove('app-size', false);
  expect(engine.one()).toMatchObject({ isOn: false, outside: { removed: { daysLeft: 14 } } });
  await expect(engine.plugins.set('app-size', true)).rejects.toThrow('You removed this plugin.');
  expect(await refusal(engine.outside.lookAgain('app-size'))).toBe('You removed this plugin.');
  engine.days(10);
  engine = await engine.again();
  expect(engine.one()).toMatchObject({ outside: { removed: { daysLeft: 5 } } });
  await engine.outside.undoRemove('app-size');
  expect([engine.one(), engine.kept()]).toMatchObject([{ isOn: true, outside: { removed: null } }, '1']);

  await engine.outside.remove('app-size', false);
  engine.days(15);
  await engine.outside.purge();
  expect([engine.one(), engine.kept(), onDisk(engine), engine.store.pluginVersions('app-size')]).toEqual([undefined, null, [], []]);
});

test('a removed one that is installed again is asked in full', async () => {
  const engine = await start();
  await engine.install(SIZE);
  engine.keep('1');
  await engine.outside.remove('app-size', false);
  const found = await engine.outside.look({ from: SIZE, branch: null });
  expect(found).toMatchObject({ needsYes: true, before: null, mayInstall: true });
  await engine.outside.install(found.id);
  expect([engine.one(), engine.kept()]).toMatchObject([{ isOn: true, outside: { removed: null } }, '1']);
});

/** Everything that the user can see of it. */
const seen = (engine: Engine) => JSON.stringify([engine.one(), engine.kept()], (key, value: unknown) => (key === 'installedAt' ? 0 : value));

test('broken off at any step, there is the old one or the new one, whole and with its own data, and nothing is left behind', async () => {
  const works: [string, (engine: Engine) => Promise<unknown>][] = [
    ['install', async (engine) => engine.outside.install((await engine.outside.lookAgain('app-size')).id)],
    ['go back', (engine) => engine.outside.useVersion('app-size', engine.one()!.outside!.versions[1]!.hash)],
    ['remove', (engine) => engine.outside.remove('app-size', false)],
    ['end', (engine) => engine.outside.remove('app-size', true)],
  ];
  const prepared = async () => {
    const engine = await start();
    await engine.install(SIZE);
    engine.keep('"1.0"');
    await engine.outside.install((await engine.outside.lookAgain('app-size')).id);
    engine.keep('"1.1"');
    return engine;
  };
  for (const [name, work] of works) {
    const whole = await prepared();
    const before = seen(whole);
    // Going back and removing write no files, only the database, all at once.
    const { faults } = await withFaults({ mayMiss: name === 'go back' || name === 'remove' }, () => work(whole));
    const after = seen(whole);
    expect(after).not.toBe(before);
    const ends = new Set<string>();
    for (const isCrash of [true, false]) {
      await forEach(faults.count, async (at) => {
        const engine = await prepared();
        await withFaults({ at, isCrash }, () => work(engine).catch(() => {}));
        // When its files could not be read just then, it says so and rests until the next start.
        if (!isCrash && engine.one()?.outside!.problem?.code !== 'no-access') expect([name, at, [before, after].includes(seen(engine))]).toEqual([name, at, true]);
        const next = await engine.again();
        const now = seen(next);
        expect([name, at, [before, after].includes(now)]).toEqual([name, at, true]);
        ends.add(now);
        expect(onDisk(next).sort()).toEqual(next.store.pluginVersions('app-size').map(({ hash }) => hash).sort());
      });
    }
    if (name === 'install') expect(ends.size).toBe(2);
  }
}, 120_000);

test('a start with a fresh database keeps plugins, and an older database gets the tables', async () => {
  const engine = await start();
  await engine.install(SIZE);
  engine.keep('1');
  engine.store.close();
  rescue(engine.top);
  const next = await start(engine.top);
  expect([next.one(), next.kept()]).toMatchObject([{ isOn: true, outside: { origin: { address: SIZE } } }, '1']);
  next.store.close();
  const db = new DatabaseSync(join(engine.top, 'puffin.db'));
  db.exec(`alter table prompt drop column isOfUser; alter table sessionBefore drop column prompt; alter table sessionBefore drop column isOfUser;
    drop table outsidePlugin; drop table pluginVersion; pragma user_version = 13`);
  db.close();
  const old = await start(engine.top);
  expect([old.one(), old.kept()]).toEqual([undefined, '1']);
  await old.install(SIZE);
  expect(old.one()!.isOn).toBe(true);
});

test('one that cannot be read does not hold up the start, nor the others', async () => {
  const engine = await start();
  await engine.install(SIZE);
  await engine.install(source);
  engine.store.close();
  const db = new DatabaseSync(join(engine.top, 'puffin.db'));
  db.exec(`update pluginVersion set body = json_set(body, '$.manifest', 'broken') where pluginId = 'app-size'`);
  db.close();
  const next = await start(engine.top);
  expect([next.one(), next.one('moss')?.isOn]).toEqual([undefined, true]);
});

test('what the user put in the folder of plugins stays', async () => {
  const engine = await start();
  mkdirSync(join(engine.top, 'plugins/mine'));
  writeFileSync(join(engine.top, 'plugins/mine/notes.txt'), 'x');
  await engine.install(source);
  const next = await engine.again();
  expect(readdirSync(join(next.top, 'plugins')).sort()).toEqual(['mine', 'moss']);
});

test('one that goes wrong three times in ten minutes is turned off with the reason, until the user turns it on or it is another version', async () => {
  const engine = await start();
  await engine.install(source);
  const { hash } = engine.one('moss')!.outside!;
  const fail = (of = hash) => engine.plugins.failed('moss', of, 'This panel crashed.');
  const time = vi.spyOn(Date, 'now');
  const now = Date.now();
  // Not when they are far apart, nor of a version that is not in use.
  for (const minute of [0, 6, 12, 18]) {
    time.mockReturnValue(now + minute * 60_000);
    await fail();
    for (let count = 0; count < 3; count++) await fail('of another');
  }
  expect(engine.one('moss')).toMatchObject({ isOn: true, outside: { stopped: null } });
  await fail();
  const stopped = { code: 'command-failed', message: expect.stringContaining('three times in ten minutes. The last time: This panel crashed.') as string };
  expect(engine.one('moss')).toMatchObject({ isOn: false, outside: { problem: null, stopped } });
  time.mockRestore();
  const next = await engine.again();
  expect(next.one('moss')).toMatchObject({ isOn: false, outside: { stopped } });

  await next.plugins.set('moss', true);
  expect(next.one('moss')).toMatchObject({ isOn: true, outside: { stopped: null } });
  for (let count = 0; count < 2; count++) await next.plugins.failed('moss', hash, 'x');
  expect(next.one('moss')!.isOn).toBe(true); // It counts anew.
  await next.plugins.failed('moss', hash, 'x');
  expect(next.one('moss')!.isOn).toBe(false);
  write({ version: '1.1' });
  await next.outside.install((await next.outside.lookAgain('moss')).id);
  expect(next.one('moss')).toMatchObject({ isOn: false, outside: { stopped: null } });
});
