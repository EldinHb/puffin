import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';
import { watch } from './pull-lists.ts';

const foot = (garden: Puffin) => garden.view.getByRole('region', { name: 'Watching' });

test('before it watches, Puffin says what that means, and everything can be chosen by keyboard', async ({ garden }) => {
  const { page } = garden;
  await garden.openPull('Use the time zone of the garden');
  await garden.view.getByRole('button', { name: 'Watch', exact: true }).press('Enter');
  const form = garden.view.getByRole('form', { name: 'Watch this pull request' });
  await expect(form.getByRole('heading')).toBeFocused();
  // Being asked is what is chosen at first.
  const then = form.getByRole('group', { name: 'When the work is there' });
  await expect(then.getByRole('button', { name: 'Prepare, then ask me' })).toHaveAttribute('aria-pressed', 'true');
  await expect(form).toContainText('Nothing is pushed, answered or marked as solved before you say yes to it.');
  await expect(form).not.toContainText('without asking you');
  await then.getByRole('button', { name: 'By itself' }).press('Enter');
  await expect(form).toContainText('Puffin pushes and answers under your name without asking you.');
  await expect(form).toContainText('It never merges and never uses force');
  // Nothing that is there already is worked on without a tick.
  await expect(form.getByRole('checkbox')).not.toBeChecked();
  await form.getByRole('button', { name: /^Agent: / }).press('Enter');
  await expect(page.getByRole('menuitem', { name: /Antigravity/ }).or(page.getByRole('menuitemradio', { name: /Antigravity/ }))).toContainText('cannot work in the sandbox');
  await page.keyboard.press('Escape');
  await form.getByRole('button', { name: 'Stops after 5 rounds' }).press('Enter');
  await page.getByText('3 rounds', { exact: true }).click();
  await expect(form.getByRole('button', { name: 'Stops after 3 rounds' })).toBeVisible();
  await form.getByRole('textbox').press('Escape');
  await expect(garden.view.getByRole('button', { name: 'Watch', exact: true })).toBeFocused();
});

test('a round is told in one line that opens, comments of others do not look like the user, and nobody can write in the chat', async ({ garden }) => {
  await watch(garden, 'Use the time zone of the garden');
  await expect(foot(garden)).toContainText('You can read along, and not write here.');
  await expect(garden.view.getByRole('textbox')).toHaveCount(0);
  const comment = garden.view.getByRole('article', { name: 'Comment by noor' });
  await expect(comment).toContainText('Please add a test with a garden in Tokyo.');
  await expect(garden.view.locator('.msg.user .bubble')).toHaveText(['Watch pull request 41']); // What the user asked for with the button.
  const round = garden.view.getByRole('button', { name: 'Round 1: Pushed and answered 1 comment' });
  await round.press('Enter');
  await expect(garden.view).toContainText('Tests passed');
  await expect(garden.view).toContainText('Pushed c0ffee1 to work-41.');
  await expect(garden.view.getByRole('article', { name: 'Answer under your name' })).toContainText('Written by an AI agent, through Puffin.');
  await expect(garden.view).toContainText('Asked noor to look again.');
  await expect(garden.view.getByRole('button', { name: /^Rewind/ })).toHaveCount(0);
  // Merged meanwhile, so it ends by itself, and the user can go on in a chat of their own.
  await expect(foot(garden)).toContainText('does not watch this pull request any more');
  await foot(garden).getByRole('button', { name: 'Start a chat about this' }).click();
  await expect(garden.view.locator('.about')).toContainText('Pull request 41');
});

test('with agents off for the project a watch asks before each round goes out, and "Send nothing" leaves only that round', async ({ garden }) => {
  const { view } = garden;
  await watch(garden, 'Use the time zone of the garden', 'Prepare, then ask me');
  const card = view.getByRole('region', { name: 'The agent is done, and waits for your yes' });
  await expect(card).toContainText('Nothing goes out before you say yes.');
  await expect(view).not.toContainText('Pushed c0ffee1');
  await expect(foot(garden).getByRole('button', { name: 'Stop watching' })).toBeVisible(); // “Send nothing” does not end it.
  if (process.env.PUFFIN_SHOTS) {
    for (const mode of ['dark', 'light']) {
      await garden.palette(`${mode} mode`);
      await garden.settled();
      await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/watch asks first ${mode}.png` });
    }
  }
  await garden.openPull('Use the time zone of the garden');
  await expect(view.getByRole('region', { name: 'Watching' })).toContainText('Nothing goes out before you say yes.');
  await garden.asked(card);
  await card.getByRole('button', { name: 'Push and answer 1 comment' }).click();
  await expect(card).toHaveCount(0);
  await garden.palette('Watch pull request 41');
  await expect(view.getByRole('button', { name: 'Round 1: Pushed and answered 1 comment' })).toBeVisible();

  await watch(garden, 'Close the windows when it rains', 'Prepare, then ask me');
  await garden.asked(card);
  await card.getByRole('button', { name: 'Send nothing' }).click();
  await expect(card).toHaveCount(0);
  await expect(foot(garden)).toContainText('Puffin watches this pull request.');
  await expect(view.getByRole('button', { name: /Pushed/ })).toHaveCount(0);
});

test('who opens a watched chat with Enter is not on Stop, so a second Enter ends nothing', async ({ garden }) => {
  await watch(garden, 'Faster plant names');
  const stop = foot(garden).getByRole('button', { name: 'Stop watching' });
  await expect(stop).toBeVisible();
  await garden.palette('Watch pull request 43');
  await expect(foot(garden)).toBeFocused();
  await garden.page.keyboard.press('Enter');
  await garden.settled();
  await expect(stop).toBeVisible();
});

test('threads are the same in the form and in the chat of the watch', async ({ garden }) => {
  await garden.openPull('Water the beds at night');
  await garden.view.getByRole('button', { name: 'Watch', exact: true }).click();
  const old = garden.view.getByRole('group', { name: 'Of the comments that are there already, work on' });
  // One for each thread, with all that was said in it. A solved one is over.
  await expect(old.getByRole('checkbox')).toHaveCount(3);
  await expect(old.locator('label').first()).toContainText(/noor Does this wait.*you Not yet.*kim An hour is fine/s);
  await old.getByRole('checkbox').first().check();
  // What was chosen stays while another tab is in front.
  await garden.openPull('Read the soil data');
  await garden.tab('Pull request 45').click();
  await expect(old.getByRole('checkbox').first()).toBeChecked();
  await garden.view.getByRole('button', { name: 'Start watching' }).click();
  const thread = garden.view.getByRole('group', { name: 'Comments on src/water/plan.ts:2' });
  await expect(thread.getByRole('article')).toHaveCount(3);
  await expect(thread.getByRole('article', { name: 'Reply by you' })).toContainText('Is an hour before enough?');
  await expect(garden.view.getByRole('group', { name: 'Comments on src/water/pump.ts:2' })).toContainText('12 comments of this thread are not shown.');
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, theme).toEqual([]);
    if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/watch threads ${theme}.png` });
  }
});

test('when it stops it says why, and goes on with the words of the user', async ({ garden }) => {
  await watch(garden, 'Warn two days before');
  const card = garden.view.getByRole('region', { name: 'The agent does not agree with a comment' });
  await expect(card).toContainText('Remove the check for an empty forecast.');
  await expect(card).toContainText('Without the check a new garden shows an error');
  await garden.page.locator('#rail').getByRole('button', { name: /chats/i }).click();
  await garden.waits('The agent does not agree with a comment');
  // It stays after a restart, and so does the way to it from the pull request.
  await garden.page.reload();
  await card.getByRole('textbox', { name: 'What the agent should know' }).fill('Keep the check.');
  await garden.asked();
  await garden.page.keyboard.press('Enter');
  await expect(garden.view).toContainText('The agent does not agree with a comment. You answered this.');
  await expect(garden.view.getByRole('button', { name: /^Round 1: Pushed/ })).toBeVisible();
  await garden.waits('The agent does not agree with a comment', false);
});

test('when nobody is signed in to the agent, the card says that, and Go on is all it asks', async ({ garden }) => {
  writeFileSync(join(garden.home, 'signed-out'), '');
  await watch(garden, 'Use the time zone of the garden');
  const card = garden.view.getByRole('region', { name: 'Nobody is signed in to the agent' });
  await expect(card).toContainText('Sign in in a terminal. Then choose Go on. Nothing was pushed or answered.', { timeout: 20_000 });
  await expect(card.getByRole('textbox')).toHaveCount(0);
  await expect(garden.view).not.toContainText('Continue'); // That button is not here.
  if (process.env.PUFFIN_SHOTS) {
    for (const mode of ['dark', 'light']) {
      await garden.palette(`${mode} mode`);
      await garden.settled();
      await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/watch signed out ${mode}.png` });
    }
  }
  rmSync(join(garden.home, 'signed-out'));
  await garden.asked();
  await card.getByRole('button', { name: 'Go on' }).press('Enter');
  await expect(garden.view.getByRole('button', { name: 'Round 2: Pushed and answered 1 comment' })).toBeVisible({ timeout: 20_000 });
});

test('a comment of a stranger waits for the user, who can leave it', async ({ garden }) => {
  await watch(garden, 'Faster plant names');
  const card = garden.view.getByRole('region', { name: 'A comment from outside the team waits for your yes' });
  await expect(card.getByRole('button', { name: 'Work on comments of visitor' })).toBeVisible();
  await expect(card.getByRole('textbox')).toHaveCount(0);
  await garden.asked();
  await card.getByRole('button', { name: 'Do nothing with it' }).click();
  await expect(card).toHaveCount(0);
  await expect(foot(garden)).toContainText('Puffin watches this pull request.');
  await foot(garden).getByRole('button', { name: 'Stop watching' }).press('Enter');
  await expect(foot(garden)).toContainText('does not watch this pull request any more');
});

test('stopped from below, its question goes away too', async ({ garden }) => {
  await watch(garden, 'Faster plant names');
  await expect(garden.view.locator('.watchcard')).toBeVisible();
  await foot(garden).getByRole('button', { name: 'Stop watching' }).click();
  await expect(garden.view.locator('.watchcard')).toHaveCount(0);
  await expect(garden.view).toContainText('A comment from outside the team waits for your yes. You answered this.');
});

test('what the tests asked for is opened only when the user ticks it', async ({ garden }) => {
  await watch(garden, 'Read the soil data');
  const card = garden.view.getByRole('region', { name: 'The tests fail, and the agent could not solve it' });
  await expect(card).toContainText('The tests say that they need localhost:5432. Puffin cannot tell whether that is so.');
  await expect(card).toContainText('It can end up in the pull request.');
  for (const box of await card.getByRole('checkbox').all()) await expect(box).not.toBeChecked();
  await expect(card.getByRole('button', { name: 'Go on', exact: true })).toBeVisible();
  await garden.asked();
  await card.getByRole('checkbox', { name: '/data/soil.csv' }).press(' ');
  await garden.asked();
  await card.getByRole('button', { name: 'Open it and go on' }).click();
  await expect(foot(garden)).toContainText('You opened /data/soil.csv for it.');
  await expect(foot(garden)).not.toContainText('localhost');
});

test('all of watching can be read, and nothing is cut off: light, dark and Ledger, both sizes, and at 200%', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  const shots = process.env.PUFFIN_SHOTS;
  await watch(garden, 'Use the time zone of the garden');
  await garden.view.getByRole('button', { name: /^Round 1: Pushed/ }).click();
  await watch(garden, 'Warn two days before');
  await expect(garden.view.locator('.watchcard')).toBeVisible();
  await watch(garden, 'Read the soil data');
  await expect(garden.view.locator('.watchcard')).toBeVisible();
  await garden.openPull('Faster plant names');
  await garden.view.getByRole('button', { name: 'Watch', exact: true }).click();
  await page.locator('#rail').getByRole('button', { name: 'Git' }).click(); // Closed, for the room.
  const cut = () => page.evaluate(() => [...document.querySelectorAll('.content .scroll, .watchcard, .promptform, .watchfoot')].filter((one) => one.clientWidth && one.scrollWidth > one.clientWidth + 1).map((one) => one.className));
  const look = (name: string) =>
    garden.eachTab(async (at) => {
      expect.soft((await weakText(page)).weak, name).toEqual([]);
      expect.soft(await cut(), name).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/watch ${name} ${at}.png` });
    });
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
      await garden.size(width, height);
      await look(`${theme} ${width}`);
    }
  }
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(800);
  await look('200%');
});
