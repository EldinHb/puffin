import { expect, test } from 'vitest';
import { FakeBrowser } from '../src/app/browser/fake.ts';
import type { BrowserEvent, BrowserJob, Did, May } from '../src/protocol/index.ts';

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
  expect(await open('passkey')).toMatchObject({ refused: { text: 'Passkeys do not work in this browser. Choose another way to sign in, or open localhost:3000 in your own browser.', allow: 'Open in your own browser' } });
  const near = await open('private');
  await fake.ask('allow', { pageId: near.id, refusedId: near.refused!.id });
  expect(told.at(-1)).toMatchObject({ page: { address: 'http://localhost:3000/', canGoBack: true, refused: null } });
  expect(await open('certificate')).toMatchObject({ refused: { allow: 'Trust it until Puffin quits' } });
  const both = await open('private-download');
  expect(both).toMatchObject({ refused: { allow: 'Open it' }, alsoRefused: [{ allow: null }] });
  await fake.ask('dismiss', { pageId: both.id });
  expect(told.at(-1)).toMatchObject({ page: { refused: { id: both.alsoRefused[0]!.id }, alsoRefused: [] } });
  const first = await open('new-tab');
  expect(told).toContainEqual(expect.objectContaining({ type: 'opened', from: first.id }));
  const focused = await open('focus');
  expect(told.at(-1)).toEqual({ type: 'focused', pageId: focused.id });
  const taken = { key: 'k', shift: false, control: false, option: false, command: true };
  await fake.ask('keys', { taken: [taken] });
  const pressed = await open('key');
  expect(told.slice(-2)).toEqual([{ type: 'focused', pageId: pressed.id }, { type: 'key', pageId: pressed.id, code: '', ...taken }]);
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

test('it plays the agent of a chat too: what it asks, what it sees, and a user who takes the page over', async () => {
  const told: BrowserEvent[] = [];
  const fake = new FakeBrowser((event) => told.push(event));
  const none: May = { look: [], act: [], others: 'none', debug: [], script: [], isInSandbox: false };
  const all: May = { ...none, others: 'act' };
  const work = (job: BrowserJob, may = all, round = '1') => new Promise<Did>((resolve) => fake.work({ type: 'job', id: 'j', projectId: 'p', chatId: 'c', round, job, may }, (_, did) => resolve(did)));
  const agent = async () => (await fake.ask('pages', {})).pages[0]!.agent;

  expect(await work({ do: 'read', from: 0 })).toMatchObject({ type: 'failed' });
  const open = (word: string): BrowserJob => ({ do: 'open', address: `localhost:3000/${word}` });
  expect(await work(open('garden'), none)).toMatchObject({ type: 'wants', wanted: { what: 'look', site: 'localhost:3000', reach: 'computer' } });
  expect(told).toEqual([]);
  expect(await work(open('garden'))).toMatchObject({ type: 'done', page: expect.stringContaining('[1] button "Share garden"') as string, small: expect.stringMatching(/^data:image/) as string });
  expect(told).toContainEqual(expect.objectContaining({ type: 'opened', from: null }));
  expect(await agent()).toBe('uses');
  expect(await work({ do: 'click', number: 1 })).toMatchObject({ type: 'done', about: 'button “Share garden”' });
  // How the page works is only for an own server, whatever else it may.
  const script: BrowserJob = { do: 'script', code: '1 + 1', seconds: 5 };
  expect(await work(script)).toMatchObject({ type: 'wants', wanted: { what: 'script', site: 'localhost:3000' } });
  const own: May = { ...all, debug: ['localhost:3000'], script: ['localhost:3000'] };
  expect(await work(script, own)).toMatchObject({ type: 'done', page: '"Garden"' });
  expect(await work({ do: 'requests', number: null, filter: '' }, own)).toMatchObject({ type: 'done', page: expect.stringContaining('[1] GET http://localhost:3000/') as string });
  // Where somebody signed in, a yes for the rest is not enough.
  expect(await work(open('sign-in'))).toMatchObject({ type: 'wants', wanted: { isSignedIn: true } });

  await work(open('take'));
  expect(await work({ do: 'click', number: 1 })).toMatchObject({ type: 'taken' });
  expect(await agent()).toBe('taken');
  expect(await work({ do: 'read', from: 0 })).toMatchObject({ type: 'taken' });
  const { id: pageId } = (await fake.ask('pages', {})).pages[0]!;
  await fake.ask('giveBack', { pageId });
  expect(await agent()).toBe('uses');
  await fake.ask('takeOver', { pageId });
  expect(await agent()).toBe('taken');
  await fake.ask('giveBack', { pageId });
  expect(await work({ do: 'read', from: 0 })).toMatchObject({ type: 'done' });
  fake.work({ type: 'over', chatId: 'c' }, () => {});
  expect(await agent()).toBeNull();
  fake.close();
});

test('a page of before a restart comes back once, for everybody who had it', async () => {
  const fake = new FakeBrowser(() => {});
  const again = async () => (await fake.ask('open', { projectId: 'p', chatId: null, address: 'localhost:3000/garden', instead: 'old' })).page.id;
  const id = await again();
  expect(await again()).toBe(id);
  await fake.ask('close', { pageId: id });
  expect(await again()).not.toBe(id);
});
