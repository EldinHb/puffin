import { expect, test } from 'vitest';
import { eventually, naming, stop } from './engine-client.ts';
import { gitIn, project } from './worktree-client.ts';
import { github, repo, run, connected, pullItems, drafted, open, plugin, second, textsOf } from './github-client.ts';
import { wentOut } from './went-out.ts';

// Every request that opening two takes, and what can go wrong with it.
const STEPS = ['POST repos/garden/greenhouse/pulls', 'POST repos/garden/shed/pulls', 'OfBranch', 'Body', /PATCH/];
const hows = ['lost', 'away', 'the engine stops'] as const;
// What is made without Puffin hearing of it is the hard case, at every step. The first has every case, and each case
// happens at one other step too. With PUFFIN_EVERY_STEP=1 all of them everywhere.
const isTried = (step: string | RegExp, how: string) => !!process.env.PUFFIN_EVERY_STEP || how === 'lost' || step === STEPS[0] || (step === 'OfBranch' && how === 'away') || (step === STEPS[4] && how === 'the engine stops');

test.each(STEPS.flatMap((step) => hows.filter((how) => isTried(step, how)).map((how) => [step, how] as const)))('at %s, when it is "%s", trying again makes nothing twice', async (step, how) => {
  const { folder, shed } = second();
  const { client, chatId, item } = await drafted([project, folder]);
  const at = typeof step === 'string' ? new RegExp(step) : step;
  let now = client;
  if (how === 'the engine stops') {
    let hasStopped = false;
    github.after = (name) => {
      if (hasStopped || !at.test(name)) return;
      hasStopped = true;
      stop();
    };
    void open(client, item).catch(() => {});
    await eventually(() => expect(hasStopped).toBe(true));
    await run();
    now = await connected();
    await now.ask('loadChat', { chatId });
  } else {
    github.fail(at, how);
    await open(client, item);
  }
  const between = pullItems(now, chatId)[0]!;
  if (between.state === 'open') await open(now, between);
  expect(pullItems(now, chatId)[0]).toMatchObject({ state: 'done', problem: null });
  expect([repo.pulls.length, shed.pulls.length]).toEqual([1, 1]);
  for (const { body } of [...repo.pulls, ...shed.pulls]) expect(body.split('Belongs together with').length).toBe(2);
});

test('a pull request that was merged before Puffin heard of it is not opened or pushed again', async () => {
  const { client, chatId, item } = await drafted();
  github.fail(/POST/, 'lost');
  github.after = (name) => {
    if (name.startsWith('POST')) github.fail(/OfBranch/, 'away');
  };
  await open(client, item);
  expect(pullItems(client, chatId)[0]).toMatchObject({ state: 'open', problem: { code: 'github-unavailable' } });
  repo.pulls[0]!.state = 'MERGED';
  gitIn(repo.git, 'branch', '-D', 'warm');
  await open(client, item);
  expect(pullItems(client, chatId)[0]).toMatchObject({ state: 'done' });
  expect([repo.pulls.length, gitIn(repo.git, 'branch', '--list', 'warm')]).toEqual([1, '']);
});

test('a title that was changed after a first try that came is not lost without a word', async () => {
  const { client, chatId, item } = await drafted();
  github.fail(/POST/, 'lost');
  github.after = (name) => {
    if (name.startsWith('POST')) github.fail(/OfBranch/, 'away');
  };
  await open(client, item);
  expect(pullItems(client, chatId)[0]).toMatchObject({ state: 'open', problem: { code: 'github-unavailable' } });
  github.after = () => {};
  await client.call(plugin, 'openPulls', { ...naming(item), drafts: textsOf(item).map((one) => ({ ...one, title: 'Another title' })) });
  expect(pullItems(client, chatId)[0]).toMatchObject({ state: 'done', problem: { code: 'sent-otherwise' }, drafts: [{ title: 'Another title', opened: { number: repo.pulls[0]!.number } }] });
  expect(repo.pulls.map(({ title }) => title)).toEqual([item.drafts[0]!.title]);
  expect(await wentOut(client, 'Another title')).toEqual(['yes: push', 'yes: open']);
});
