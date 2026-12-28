import { expect, test } from 'vitest';
import { takeOut } from '../../src/ui/plugins/git/take-out.ts';

const ADDRESS = 'https://example.com/garden/greenhouse/issues/9';

/** `@` is the address, and `|` the cursor. */
function after(shown: string, near?: number) {
  const given = shown.replaceAll('@', ADDRESS);
  const at = given.indexOf('|');
  const text = given.replace('|', '');
  const { text: left, selection } = takeOut(text, ADDRESS, near ?? text.indexOf(ADDRESS), [at, at]);
  expect(selection[0]).toBe(selection[1]);
  return `${left.slice(0, selection[0])}|${left.slice(selection[0])}`;
}

test.each([
  ['Fix @|', 'Fix |'],
  ['@|', '|'],
  ['Fix @| today', 'Fix | today'],
  ['Fix @|now', 'Fix |now'],
  ['One\n@|\nTwo', 'One\n|\nTwo'],
])('without typing on, “%s” is as it was before the paste', (shown, then) => {
  expect(after(shown)).toBe(then);
});

test.each([
  ['Fix @ today please|', 'Fix today please|'],
  ['Fix @ today| please', 'Fix today| please'],
  ['Fix| @ please', 'Fix| please'],
  ['Fix it|@ please', 'Fix it| please'],
  ['@ is wrong|', 'is wrong|'],
  ['Fix@today|', 'Fix today|'],
  ['See (@), please|', 'See (), please|'],
  ['Fix @ |', 'Fix |'],
])('who typed on keeps the words apart and the place: “%s”', (shown, then) => {
  expect(after(shown)).toBe(then);
});

test('of two the same, the one that was pasted goes, and what is selected stays selected', () => {
  expect(after('@ and @ too|', ADDRESS.length + 5)).toBe(`${ADDRESS} and too|`);
  expect(takeOut(`Fix ${ADDRESS} today`, ADDRESS, 4, [ADDRESS.length + 5, ADDRESS.length + 10])).toEqual({ text: 'Fix today', selection: [4, 9] });
  expect(takeOut('Fix today', ADDRESS, 4, [2, 2])).toEqual({ text: 'Fix today', selection: [2, 2] });
});
