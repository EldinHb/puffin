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

test('marks the letters that matched', () => {
  const marks = match('nc', { id: '', title: 'New chat' })!.marks;
  expect(pieces('New chat', marks).filter((one) => one.isMarked).map((one) => one.text)).toEqual(['N', 'c']);
});
