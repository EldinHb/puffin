import { expect, test } from 'vitest';
import { splitModels } from '../../src/ui/chat/models.ts';
import { placeOf } from '../../src/ui/lib/places.ts';

const split = (names: string[]) => {
  const { current, older } = splitModels(names.map((name) => ({ id: name, name, efforts: [], defaultEffortId: null, hasPrice: true, withoutModes: [] })));
  return { current: current.map(({ name }) => name), older: older.map(({ name }) => name) };
};

test('the newest of each family is current, in any order, and a name without a number too', () => {
  const names = ['Default (recommended)', 'Opus 5.6', 'Fable 5.2', 'Haiku 5.5', 'Opus 5.5', 'Opus 5', 'Haiku 4.5', 'Mythos 5.1', 'Mythos 5.2'];
  expect(split(names)).toEqual({
    current: ['Default (recommended)', 'Opus 5.6', 'Fable 5.2', 'Haiku 5.5', 'Mythos 5.2'],
    older: ['Opus 5.5', 'Opus 5', 'Haiku 4.5', 'Mythos 5.1'],
  });
  expect(split(['Sonnet 5.10', 'Sonnet 5.9', 'Sonnet 5.9 (1M context)']).current).toEqual(['Sonnet 5.10', 'Sonnet 5.9 (1M context)']);
});

test('folders with the same name show the shortest path that tells them apart', () => {
  const all = ['/a/work/app', '/a/home/app', '/b/home/app', '/b/other'].map((folder) => ({ id: folder, folder, name: folder.split('/').at(-1)! }));
  expect(all.map((one) => placeOf(one, all))).toEqual(['work', 'a/home', 'b/home', null]);
});
