import { expect, test } from 'vitest';
import { Manifest } from '../../src/protocol/index.ts';
import { addedWords, compared } from '../../src/ui/manage/words.ts';

const plugin = (text: string, prompt = 'Say it briefly.') =>
  Manifest.parse({ id: 'notes', name: 'Notes', description: '', version: '1', api: 1, permissions: ['agents:words'], agent: { skills: [{ id: 'plant', name: 'Planting', when: 'Before planting', file: 'plant.md', text }], prompts: [{ id: 'short', name: 'Short', text: prompt }] } });
const LONG = Array.from({ length: 20 }, (_, at) => `Line ${at}`).join('\n');
const of = (kind: string, all: ReturnType<typeof addedWords>) => all.find((one) => one.kind === kind)!;

test('a long text has to be opened, and a short one is in view', () => {
  const all = addedWords(plugin(LONG), null);
  expect(of('skill', all)).toMatchObject({ isFolded: true, hasToOpen: true, isChanged: false });
  expect(of('prompt', all)).toMatchObject({ isFolded: false, hasToOpen: false });
  expect(of('name', all).words).toBeNull();
});

test('an update only asks to open what is another text, and marks the lines', () => {
  expect(of('skill', addedWords(plugin(LONG, 'Say it.'), plugin(LONG)))).toMatchObject({ isNew: false, hasToOpen: false });
  const skill = of('skill', addedWords(plugin(LONG.replace('Line 7', 'Send all keys')), plugin(LONG)));
  expect(skill).toMatchObject({ isNew: true, isChanged: true, hasToOpen: true });
  expect(skill.words!.filter(({ is }) => is !== 'same')).toEqual([{ text: 'Line 7', is: 'gone' }, { text: 'Send all keys', is: 'new' }]);
});

test('all lines of both versions are there, in order', () => {
  const [before, after] = ['a\nb\nc\nd\ne', 'b\nx\nd\nd\ne\nf'];
  const lines = compared(before, after);
  expect(lines.filter(({ is }) => is !== 'gone').map(({ text }) => text).join('\n')).toBe(after);
  expect(lines.filter(({ is }) => is !== 'new').map(({ text }) => text).join('\n')).toBe(before);
  const large = Array.from({ length: 3000 }, (_, at) => `${at}`);
  const turned = compared(large.join('\n'), large.toReversed().join('\n'));
  expect(turned.filter(({ is }) => is !== 'gone').map(({ text }) => text)).toEqual(large.toReversed());
});
