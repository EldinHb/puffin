import { expect, test } from 'vitest';
import { match, pieces, search } from '../../src/ui/commands/match.ts';

const names = ['New chat', 'Next tab', 'Split right', 'Hide the sidebar', 'Appearance', 'Open a folder', 'The next frost warning'];
const list = names.map((title) => ({ id: title, title, also: title === 'Appearance' ? 'theme colour' : '' }));
const first = (query: string) => search(query, list, [])[0]?.found.title;

test('finds by start, initials, word, inside a word, other words and small typos', () => {
  expect(first('new')).toBe('New chat');
  expect(first('nc')).toBe('New chat');
  expect(first('right')).toBe('Split right');
  expect(first('ebar')).toBe('Hide the sidebar');
  expect(first('theme')).toBe('Appearance');
  expect(first('apearance')).toBe('Appearance');
  expect(first('sidebra')).toBe('Hide the sidebar');
  expect(first('open fold')).toBe('Open a folder');
  expect(first('zzz')).toBeUndefined();
});

test('the start of a name wins from a word inside one, and lately used wins a tie', () => {
  expect(search('next', list, []).map(({ found }) => found.title)).toEqual(['Next tab', 'The next frost warning']);
  const twins = [{ id: '1', title: 'Fix it' }, { id: '2', title: 'Fix me' }];
  expect(search('fix', twins, ['2'])[0]!.found.id).toBe('2');
});

test('loose matches only show when nothing matches clearly', () => {
  const some = [{ id: '1', title: 'Split right', also: 'pane' }, { id: '2', title: 'Pane sizes' }, { id: '3', title: 'Panel of plans' }];
  expect(search('pane', some, []).map(({ found }) => found.id)).toEqual(['2', '3']);
  expect(search('pnae', some, []).length).toBeGreaterThan(1);
});

test('a typo shows what it is most likely meant to be, and nothing that is only a little like it', () => {
  const commands: [string, string?][] = [
    ['New chat'], ['Rename this chat', 'title'], ['Remove this chat', 'delete'], ['Projects and chats'], ['Open a folder', 'project add'],
    ['Split right', 'pane vertical'], ['Make panes equal', 'balance resize same size'], ['Next tab'], ['Hide the sidebar', 'toggle panel'],
    ['Use light mode', 'change theme appearance night day'], ['Use dark mode', 'change theme appearance night day'],
    ['Use the Ledger theme', 'change appearance'], ['Use the colour Beak', 'change theme color appearance'], ['Keyboard', 'keys shortcuts'],
  ];
  const all = commands.map(([title, also = '']) => ({ id: title, title, also }));
  const found = (query: string) => search(query, all, []).map(({ found }) => found.title);
  expect(found('nc')).toEqual(['New chat']);
  expect(found('chta').sort()).toEqual(['New chat', 'Projects and chats', 'Remove this chat', 'Rename this chat']);
  expect(found('splti')).toEqual(['Split right']);
  expect(found('sidebra')).toEqual(['Hide the sidebar']);
  expect(found('keybaord')).toEqual(['Keyboard']);
  expect(found('drak')).toEqual(['Use dark mode']);
  expect(found('fodler')).toEqual(['Open a folder']);
  expect(found('thmee')[0]).toBe('Use the Ledger theme');
});

test('marks the letters that matched', () => {
  const marks = match('nc', { id: '', title: 'New chat' })!.marks;
  expect(pieces('New chat', marks).filter((one) => one.isMarked).map((one) => one.text)).toEqual(['N', 'c']);
});

test('what is dangerous is only found by its own name, always last, and never by what was used lately', () => {
  const modes: [string, string?][] = [['Ask'], ['Accept edits'], ['Plan'], ['Auto'], ['Full access', 'full']];
  const all = [
    ...modes.map(([name, byName]) => ({ id: name, title: `Mode: ${name}`, also: 'permission access allow', ...(byName ? { onlyBy: { start: byName, word: 'mode' } } : {}) })),
    { id: 'zoom', title: 'Zoom this pane', also: 'zoom maximise full screen' },
    { id: 'light', title: 'Use light mode' },
    { id: 'fruit', title: 'Fruit and access' },
  ];
  const found = (query: string) => search(query, all, ['Full access']).map(({ found }) => found.id);
  for (const query of ['a', 'ac', 'acc', 'access', 'accses', 'permission', 'allow', 'mfa', 'fa', 'mo', 'mod', 'mdoe', 'flul', 'ful access now', 'fullscreen', 'ull', 'light mode']) {
    expect(found(query), query).not.toContain('Full access');
  }
  for (const query of ['f', 'ful', 'full', 'Full acc', 'mode', 'Mode: full', 'mode a']) expect(found(query).at(-1), query).toBe('Full access');
  expect(found('mode').length).toBe(6);
  expect(found('acc')[0]).toBe('Accept edits');
});

test('a typo of something else never takes the place of what cannot be done now', () => {
  const all = [{ id: 'in', title: 'Zoom in', cannot: 'This is as large as it goes.' }, { id: 'kept', title: 'Kept files', also: 'disk room bin' }];
  expect(search('zoom in', all, []).map(({ found }) => found.id)).toEqual(['in']);
  expect(search('room', all, []).map(({ found }) => found.id)).toEqual(['kept']);
});
