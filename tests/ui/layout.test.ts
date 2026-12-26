import { expect, test } from 'vitest';
import { inOrder, spaced } from '../../src/ui/theme/layout.ts';

const all = [{ id: 'chats' }, { id: 'files.files' }, { id: 'git.git' }, { id: 'git.more' }, { id: 'plugins' }, { id: 'settings', isLast: true }];
const names = (rail: string[], hidden: string[] = []) => inOrder(all, { rail, hidden }).map(({ id, isHidden }) => (isHidden ? `(${id})` : id));

test('what a layout names comes first, the others after it in their own order, and the settings stay last', () => {
  expect(names([])).toEqual(['chats', 'files.files', 'git.git', 'git.more', 'plugins', 'settings']);
  expect(names(['settings', 'plugins', 'gone', 'git'])).toEqual(['plugins', 'git.git', 'git.more', 'chats', 'files.files', 'settings']);
  expect(names(['git.more'])).toEqual(['git.more', 'chats', 'files.files', 'git.git', 'plugins', 'settings']);
});

test('what the user cannot miss is never hidden', () => {
  expect(names([], ['chats', 'plugins', 'settings', 'git', 'files.files'])).toEqual(['chats', '(files.files)', '(git.git)', '(git.more)', 'plugins', 'settings']);
});

test('spacing scales the sizes of a theme too, and nothing gets too small to hit', () => {
  const sizes = { ctl: '32px', row: '26px', pad: '16px', rail: '60px' };
  expect(spaced(sizes, 'standard')).toEqual(sizes);
  expect(spaced(sizes, 'compact')).toEqual({ ctl: '28px', row: '24px', pad: '14px', rail: '60px' });
  expect(spaced(sizes, 'roomy')).toEqual({ ctl: '36px', row: '29px', pad: '18px', rail: '60px' });
});
