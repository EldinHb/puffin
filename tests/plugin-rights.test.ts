import { expect, test } from 'vitest';
import { addsOf, Manifest, rightsOf, wantsMore } from '../src/protocol/index.ts';
import { checkPlugin } from '../src/engine/plugin-folder.ts';

const about = { id: 'size', name: 'App size', description: '', version: '1.0', api: 1 };
const manifest = (permissions: unknown[], change: object = {}) => Manifest.parse({ ...about, permissions, ...change });
const files = (...paths: string[]) => ({ right: 'files:read', paths });
const net = (...hosts: string[]) => ({ right: 'network', hosts });
const wrong = (permissions: unknown[]) =>
  checkPlugin({ files: new Map([['plugin.json', Buffer.from(JSON.stringify({ ...about, permissions }))]]), fault: null }, []).findings.map(({ where, message }) => `${where}: ${message}`).join('\n');
const lines = (now: unknown[], before: unknown[] | null) =>
  rightsOf(manifest(now), before && manifest(before)).map(({ id, isNew, isMarked, items }) => `${id}${isNew ? ' NEW' : ''}${isMarked ? ' MARKED' : ''}: ${items.map((one) => one.text + (one.isNew ? ' NEW' : '')).join(', ')}`);

test('a right says exactly which files, sites or commands, and nothing wider can be written', () => {
  expect(wrong([files('dist/stats.json', 'docs/**', 'src/*.ts'), net('api.example.com'), { right: 'commands', commands: ['npm run size'] }, 'git:read', 'notify'])).toBe('');
  for (const path of ['/etc/passwd', '../x', 'a/../../x', './x', 'a//b', '', '~/x', 'a\\b', '.git/config', 'a/.GIT/hooks', 'a**', 'a\nb', 'a\u202eb', ' a']) expect([path, wrong([files(path)])]).toEqual([path, expect.stringContaining('plugin.json: permissions.0.paths.0: This has to be a path in the project')]);
  for (const host of ['*', '*.example.com', 'localhost', '127.0.0.1', '10.0.0.1', '[::1]', 'example.com:8080', 'https://example.com', 'example.com/x', 'Example.com', 'user@example.com', 'router.local', 'x.internal', 'a..b.com', '-a.com', 'exаmple.com', 'example.com.', '0x7f.1'])
    expect([host, wrong([net(host)])]).toEqual([host, expect.stringContaining('plugin.json: permissions.0.hosts.0: This has to be the exact name of a public site')]);
  expect(wrong([{ right: 'commands', commands: ['npm run size\nrm -rf x'] }])).toContain('a command on one line');
  expect(wrong(['files:read', 'network'])).toBe('plugin.json: permissions.0: “files:read” has to say which: { "right": "files:read", "paths": [ … ] }.\nplugin.json: permissions.1: “network” has to say which: { "right": "network", "hosts": [ … ] }.');
  for (const one of ['terminal', 'approve', { right: 'git:read' }, { right: 'network' }, 7]) expect(wrong([one])).toContain('plugin.json: permissions.0');
});

test('reading together with a site is a line of its own, marked and first', () => {
  expect(lines(['git:read', net('a.example.com'), files('**')], null)).toEqual([
    'sends MARKED: files of your project to a.example.com, your commits and changes to a.example.com',
    'network: a.example.com',
    'files:read: every file, but none that often hold keys',
    'git:read: ',
  ]);
  expect(lines([net('a.example.com'), 'chats:status', 'notify'], null).join()).not.toContain('sends');
  for (const right of ['chats:read', 'github:read', { right: 'commands', commands: ['npm test'] }]) expect(lines([right, net('a.example.com')], null)[0]).toMatch(/^sends MARKED/);
  expect(lines([files('.env', 'docs/x.md')], null)).toEqual(['files:read MARKED: .env, which often holds keys, docs/x.md']);
});

test('an update asks again for every site, path, command, right or thing in the app that was not agreed, and for nothing else', () => {
  const had = [files('a.json'), net('a.example.com')];
  const before = manifest(had);
  const asks = (now: unknown[], change?: object) => wantsMore(manifest(now, change), before);
  expect(asks(had)).toBe(false);
  expect(asks([files('a.json')], { version: '9.0', description: 'Other words' })).toBe(false);
  expect(asks([net('a.example.com'), files('a.json'), files('a.json')])).toBe(false);
  for (const more of [files('b.json'), files('**'), net('b.example.com'), 'git:read', { right: 'files:write', paths: ['a.json'] }, { right: 'commands', commands: ['ls'] }]) expect([more, asks([...had, more])]).toEqual([more, true]);
  for (const change of [{ name: 'Other' }, { hasSettings: true }, { settings: [{ id: 's', name: 'S', type: 'switch', default: false }] }, { layout: {} }, { replaces: [{ screen: 'git', panel: 'x.html' }] }, { blocks: [{ kinds: ['mermaid'], opens: 't' }] }, { theme: { seed: '#112233' } }, { tabs: [{ id: 't', name: 'T', icon: 'x' }] }, { commands: [{ id: 't', name: 'T', icon: 'x' }] }, { code: 'main.js' }, { slots: [{ id: 's', where: 'reply' }] }]) expect([change, asks(had, change)]).toEqual([change, true]);
  expect(wantsMore(before, null)).toBe(true);
  // A new site also makes the sending new, for all that is read.
  expect(lines([files('a.json'), net('a.example.com', 'b.example.com')], had)[0]).toBe('sends NEW MARKED: files of your project to a.example.com, files of your project to b.example.com NEW');
  expect(addsOf(manifest([], { name: 'Other' }), before)).toEqual([{ kind: 'name', text: 'Its name in Puffin is “Other”', isNew: true }]);
});
