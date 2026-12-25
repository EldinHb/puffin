import { expect, test } from 'vitest';
import { FakeBrowser } from '../src/app/browser/fake.ts';
import type { BrowserEvent } from '../src/protocol/index.ts';

test('the played browser shows every state that a page can have, each by a word in its address', async () => {
  const told: BrowserEvent[] = [];
  const fake = new FakeBrowser((event) => told.push(event));
  const open = async (word: string) => {
    const { page } = await fake.ask('open', { projectId: 'p', chatId: 'c', address: `localhost:3000/${word}` });
    await new Promise((resolve) => setTimeout(resolve, 200));
    return (await fake.ask('pages', {})).pages.find(({ id }) => id === page.id)!;
  };
  expect(await open('garden')).toMatchObject({ address: 'http://localhost:3000/garden', title: 'garden at localhost:3000', reach: 'computer', isLoading: false, isSignedIn: false });
  expect(await open('slow')).toMatchObject({ isLoading: true });
  expect(await open('alert')).toMatchObject({ dialog: { kind: 'alert' } });
  const asks = await open('confirm');
  await fake.ask('answer', { pageId: asks.id, isYes: true });
  expect(told.at(-1)).toMatchObject({ type: 'page', page: { dialog: null, title: 'You said yes' } });
  expect(await open('leave')).toMatchObject({ dialog: { kind: 'leave' } });
  expect(await open('offline')).toMatchObject({ problem: { message: 'Nothing listens on localhost:3000.' } });
  expect(await open('crash')).toMatchObject({ problem: { message: 'This page crashed.' } });
  expect(await open('download')).toMatchObject({ refused: { allow: null } });
  const near = await open('private');
  await fake.ask('allow', { pageId: near.id, refusedId: near.refused!.id });
  expect(told.at(-1)).toMatchObject({ page: { address: 'http://localhost:3000/', canGoBack: true, refused: null } });
  expect(await open('certificate')).toMatchObject({ refused: { allow: 'Trust it until Puffin quits' } });
  const first = await open('new-tab');
  expect(told).toContainEqual(expect.objectContaining({ type: 'opened', from: first.id }));
  const signed = await open('sign-in');
  expect(signed.isSignedIn).toBe(true);
  await fake.ask('forget', { projectId: 'p' });
  expect(told.at(-1)).toMatchObject({ page: { isSignedIn: false } });
  expect((await fake.ask('still', { pageId: signed.id })).picture).toMatch(/^data:image\/svg/);
  for (const [word, component] of [['garden', 'ShareButton'], ['plain', null]] as const) {
    const { id } = await open(word);
    await fake.ask('point', { pageId: id, isOn: true });
    expect(told.at(-1)).toMatchObject({ page: { isPointing: true } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(told.slice(-2)).toMatchObject([{ page: { isPointing: false } }, { type: 'pointed', pageId: id, pointed: { component, source: null }, written: component && { file: '/src/plants.ts', line: 12 } }]);
  }
  fake.close();
});
