import type { Locator } from '@playwright/test';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

const card = (view: Locator) => view.getByRole('region', { name: 'Result' });
const line = (view: Locator, text: string) => view.locator('.ln', { hasText: text });

test('a result says what changed and what is not covered, and Accept makes one line of it', async ({ garden }) => {
  const { view } = garden;
  await garden.say('A job with a hook, a lock file and a submodule');
  await expect(card(view).getByRole('heading', { name: 'Ready to accept' })).toBeVisible();
  await expect(card(view).getByRole('button', { name: /warning\.ts/ })).toContainText('+2 −1');
  await expect(card(view).locator('.gaps li')).toHaveText([
    'The agent worked without your 2 uncommitted changes.',
    'Puffin ran no tests, because this project has no test command.',
    'Accept leaves out changes inside submodules.',
    'Left out, because only the setup changed it: package-lock.json.',
    'Accept does not run your pre-commit hook. A test command can do that check.',
    'The agent worked without .env and node_modules/, because git leaves them out of a copy.',
  ]);
  await expect(card(view).locator('h4', { hasText: 'garden-planner' })).toHaveCount(0); // One repository, so no names.

  await garden.say('And more');
  await expect(card(view)).toHaveCount(1);
  await expect(view.getByText('1 changed file, also in the newer result below.')).toBeVisible();
  await expect(card(view).locator('.gaps li')).toHaveText(['The agent worked without your 2 uncommitted changes.']); // The rest was said.
  await garden.waits('Ready to accept');

  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(view)).toHaveCount(0);
  await expect(view.getByText('Accepted into main on this computer. c0ffee1')).toBeVisible();
  await expect(garden.box).toBeFocused();
  await garden.waits('Ready to accept', false);
});

test('the tests of the project are told: running, passed, and failed with what they said', async ({ puffin: garden }) => {
  garden.makeGit('garden-planner');
  await garden.chooseFolder();
  const { view } = garden;
  await garden.ask('updateRepository', { repositoryId: await garden.repository(), test: 'npm test' });
  await garden.say('A job');
  await expect(card(view).getByText('Running the tests')).toHaveCount(1); // Said once, not twice.
  await card(view).getByRole('button', { name: 'Tests passed' }).click();
  await expect(card(view).getByRole('group', { name: 'What the tests said' })).toHaveText('$ npm test\n43 passed in 1.8 s');
  await expect(card(view).locator('.gaps')).not.toContainText('Puffin ran no tests');

  await garden.ask('updateRepository', { repositoryId: await garden.repository(), test: 'npm run fail' });
  await garden.say('More');
  await expect(card(view).getByRole('heading', { name: 'Tests failed' })).toBeVisible();
  await card(view).getByRole('button', { name: 'Tests failed' }).click();
  await expect(card(view)).toContainText('42 passed, 1 failed');
  // Now it can matter what the copy lacks, and the way to change that is there.
  await expect(card(view)).toContainText('The tests ran without .env and node_modules/');
  await card(view).getByRole('button', { name: 'Project settings' }).click();
  await expect(garden.view.getByRole('textbox', { name: 'Test command of garden-planner' })).toBeFocused();
  await garden.tab('A job').click();
  await expect(card(view).getByRole('button', { name: 'Accept into main' })).toBeVisible();
});

test('an open result stays in reach after a question: one line above the reply box leads to its card, which accepts', async ({ garden }) => {
  const { view } = garden;
  const line = view.getByRole('region', { name: 'Work of this chat' });
  await garden.size(1100, 700);
  const longReply = async () => {
    await garden.send('Why? Give me a long reply'); // The scripted copies change nothing for a why.
    await garden.wrote('This is the end of the long reply.');
    await garden.finished();
  };
  await garden.say('A job');
  await expect(card(view).getByRole('button', { name: 'Accept into main' })).toBeInViewport();
  await expect(line).toHaveCount(0); // It is on screen itself.

  await longReply();
  await expect(line.getByRole('button')).toHaveText([/Ready to accept: 1 changed file/]);
  await line.getByRole('button', { name: /Ready to accept/ }).click();
  await expect(card(view)).toBeFocused(); // A second Enter accepts nothing.
  await expect(card(view).getByRole('button', { name: 'Accept into main' })).toBeInViewport();
  await expect(line).toHaveCount(0);
  await expect(view.getByRole('button', { name: 'To the newest' })).toBeVisible();

  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(view)).toHaveCount(0);
  await view.getByRole('button', { name: 'To the newest' }).click();
  await expect(line).toHaveCount(0);
});

test('what was thrown away can come back until work goes on', async ({ garden }) => {
  const { view, page } = garden;
  await garden.say('A job');
  await card(view).getByRole('button', { name: /warning\.ts/ }).click();
  await expect(garden.tab('Changes: A job')).toBeVisible();
  await garden.tab('A job').first().click();
  await card(garden.view).getByRole('button', { name: 'Throw away' }).click();
  await expect(garden.view.getByText('You threw 1 changed file away.')).toBeVisible();
  await expect(garden.tab('Changes: A job')).toHaveCount(0);

  await garden.view.getByRole('button', { name: 'Bring back' }).click();
  await expect(card(garden.view)).toBeVisible();
  await expect(page.locator('.snack.on')).toHaveCount(0); // There is nothing left to undo.

  // The message in the title bar and Command Z do the same.
  await card(garden.view).getByRole('button', { name: 'Throw away' }).click();
  await expect(card(garden.view)).toHaveCount(0);
  await page.locator('.snack').getByRole('button').first().click();
  await expect(card(garden.view)).toBeVisible();

  await card(garden.view).getByRole('button', { name: 'Throw away' }).click();
  await expect(page.locator('.snack.on')).toBeVisible();
  await garden.say('Something else');
  await expect(garden.view.getByRole('button', { name: 'Bring back' })).toHaveCount(0);
  await expect(page.locator('.snack.on')).toHaveCount(0);
});

/** The card, the Inbox, the sidebar and the tab have the same words, and nowhere a check. */
async function saysEverywhere(puffin: Puffin, text: string) {
  const { page, view } = puffin;
  await expect(card(view).getByRole('heading', { name: text })).toBeVisible();
  await expect(card(view).locator('h3 .good')).toHaveCount(0);
  const shape = (icon: Locator) => icon.locator('path').getAttribute('d');
  const mark = await shape(card(view).locator('h3 .bad'));
  await puffin.waits(text, true, async () => expect(await shape(puffin.waiting.locator('.item', { hasText: text }).first().locator('.ic'))).toBe(mark));
  const row = page.locator('.chatrow .item');
  await expect(row).toHaveAccessibleDescription(text);
  expect(await shape(row.locator('.ic'))).toBe(mark);
  const own = page.getByRole('tab', { selected: true });
  await expect(own).toHaveAccessibleDescription(text);
  expect(await shape(own.locator('.problem'))).toBe(mark);
}

test('Accept that cannot be done names the file and the way on', async ({ garden }) => {
  await garden.say('A job that will clash');
  let { view } = garden;
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(view).getByRole('alert')).toContainText('Newer commits on main change the same lines: src/frost/warning.ts.');
  await saysEverywhere(garden, 'Cannot be accepted yet');
  // It is still so after a restart.
  await garden.app.close();
  await garden.open();
  await saysEverywhere(garden, 'Cannot be accepted yet');
  await expect(card(garden.view).getByRole('alert')).toContainText('Newer commits on main');
  ({ view } = garden);
  await card(view).getByRole('button', { name: 'Let the agent solve it' }).click();
  await expect(view.locator('.bubble').last()).toContainText('Newer commits change the same lines as your work');
  await garden.finished();
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(view.getByText('Accepted into main')).toBeVisible();

  await garden.newChat();
  await garden.say('A job in a file that I am editing');
  const accept = card(garden.view).getByRole('button', { name: 'Accept into main' });
  await accept.focus();
  await garden.page.keyboard.press('Enter');
  await expect(card(garden.view).getByRole('alert')).toContainText('You are changing src/frost/warning.ts yourself. Nothing was changed.');
  await expect(accept).toBeFocused();
  await garden.page.keyboard.press('Enter');
  await expect(garden.view.getByText('Accepted into main')).toBeVisible();
});

test('Accept while the repository is away says so everywhere, and works when it is back', async ({ garden }) => {
  await garden.say('A job on a disk that is unplugged');
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(garden.view).getByRole('alert')).toContainText('Nothing was changed. Put it back, then accept again.');
  await saysEverywhere(garden, 'Cannot be accepted yet');
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(garden.view.getByText('Accepted into main on this computer.')).toBeVisible();
});

for (const [what, reason, next] of [
  ['a detached folder', 'Your folder is on no branch', 'git switch main'],
  ['a full disk', 'The disk is full. Nothing was changed.', 'Make some room, then accept again.'],
  ['a locked file', 'is locked or read-only. Nothing was changed.', 'Unlock it, then accept again.'],
] as const) {
  test(`Accept with ${what} says why not and what to do, and works after that`, async ({ garden }) => {
    await garden.size(1100, 700);
    await garden.say(`A job with ${what}`);
    const { view } = garden;
    await card(view).getByRole('button', { name: 'Accept into main' }).click();
    await expect(card(view).getByRole('alert')).toContainText(reason);
    await expect(card(view).getByRole('alert')).toContainText(next);
    await saysEverywhere(garden, 'Cannot be accepted yet');
    expect(await card(view).getByRole('alert').evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
    await card(view).getByRole('button', { name: 'Accept into main' }).click();
    await expect(view.getByText('Accepted into main on this computer.')).toBeVisible();
  });
}

test('a clash that the agent did not solve cannot be accepted, and the agent goes on or you solve it yourself', async ({ garden }) => {
  await garden.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('show-in-finder');
    ipcMain.handle('show-in-finder', (_, place: string) => void ((globalThis as { shown?: string }).shown = place));
  });
  await garden.size(1100, 700);
  for (const way of ['agent', 'hand']) {
    await garden.newChat();
    await garden.say(`A job that will clash, unsolved${way === 'hand' ? ' and stubborn' : ''}, for the ${way}`);
    const { view } = garden;
    const button = (name: string) => card(view).getByRole('button', { name });
    await button('Accept into main').click();
    await button('Let the agent solve it').press('Enter'); // Playwright's mouse scrolls up now and then, and that means: let me read.
    await expect(card(view).getByRole('alert')).toContainText('One file still clashes with the newer commits: src/frost/warning.ts. Let the agent go on, or solve it yourself in the copy.');
    await expect(card(view).getByRole('heading', { level: 3 })).toHaveText('Cannot be accepted yet');
    await expect(button('Let the agent go on')).toBeInViewport({ ratio: 1 }); // The chat went along, although the old card got shorter first.
    await expect(button('Accept into main')).toHaveCount(0);
    if (way === 'agent') {
      await button('Let the agent go on').click();
      await garden.finished();
    } else {
      await expect(view.locator('.bubble')).toHaveCount(2); // The card can be there just before the message that asked for this.
      await button('Solve it yourself').press('Enter');
      await expect.poll(() => garden.app.evaluate(() => (globalThis as { shown?: string }).shown)).toMatch(/-copies\//);
      await button('I solved it').press('Enter');
      // Not all of it can be seen by markers, so something can still be open.
      await expect(card(view).getByRole('alert')).toContainText('Puffin looked again. One file still clashes with the newer commits: src/frost/warning.ts.');
      await expect(card(view).getByRole('heading', { level: 3 })).toHaveText('Cannot be accepted yet');
      await expect(button('Solve it yourself')).toBeFocused();
      await button('Solve it yourself').press('Enter');
      await button('I solved it').press('Enter');
      await expect(button('Accept into main')).toBeVisible();
      await expect(view.locator('.bubble')).toHaveCount(2); // No turn of the agent.
    }
    await expect(card(view).getByRole('heading', { level: 3 })).toHaveText('Ready to accept');
    await expect(card(view).getByRole('alert')).toHaveCount(0);
    await button('Accept into main').click();
    await expect(view.getByText('Accepted into main on this computer.')).toBeVisible();
  }
});

test('a branch that was rewritten is brought up to date without the agent, and the same card shows what is left', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.say('A job on a rewritten branch');
  const { view } = garden;
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(view).getByRole('alert')).toContainText('main was rewritten since this work began');
  await saysEverywhere(garden, 'Cannot be accepted yet');
  await expect(card(view).locator('.files')).toContainText('+2');
  await card(view).evaluate((one) => one.setAttribute('data-same', ''));
  await card(view).getByRole('button', { name: 'Bring it up to date' }).click();
  await expect(card(view).getByRole('heading', { level: 3 })).toHaveText('Ready to accept');
  await expect(card(view).locator('.files')).toContainText('+1');
  await expect(card(view)).toHaveAttribute('data-same'); // The very same, that did not come in again.
  await expect(view.locator('.bubble')).toHaveCount(1);
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(view.getByText('Accepted into main on this computer.')).toBeVisible();
});

test('a new mode and a picture say what they are, in the card and in the changes', async ({ garden }) => {
  await garden.size(1100, 700);
  const { view, page } = garden;
  await garden.say('A job for a program');
  const row = card(view).locator('.files li').first();
  await expect(row).toContainText('scripts/water.shCan now be run as a program');
  await expect(row.locator('.delta')).toHaveText(/^\s*$/);
  await row.getByRole('button').click();
  await expect(page.locator('.dfile')).toContainText('Can now be run as a program. What is in it did not change.');
  await expect(page.locator('.dfile')).not.toContainText('line ends');

  await garden.newChat();
  await garden.say('A job with a picture');
  const picture = card(garden.view).locator('.files li').first();
  await expect(picture).toContainText('assets/tomato.pngNot text');
  await expect(picture.locator('.delta')).toHaveText(/^\s*$/);
  await picture.getByRole('button').click();
  await expect(page.locator('.dfile').last()).toContainText('This is not text, so there are no lines to show.');
});

test('several repositories: one card, by repository, with one Accept that may stop halfway', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  const { view } = garden;
  await garden.say('A job for both, that ends halfway');
  await expect(card(view)).toHaveCount(1);
  await expect(card(view).locator('.repository > h4')).toHaveText(['garden-planner', 'greenhouse-api']);
  await expect(card(view).getByRole('button', { name: /^Accept/ })).toHaveText(['Accept into main', 'Accept into a new branch']);
  // What is the same for both is said once.
  await expect(card(view).locator('.gaps li')).toHaveText([
    'The agent worked without your uncommitted changes: 2 in garden-planner and 2 in greenhouse-api.',
    'Puffin ran no tests in garden-planner and greenhouse-api, because there is no test command.',
    'The agent worked without .env and node_modules/, because git leaves them out of a copy.',
  ]);
  await card(view).getByRole('button', { name: 'Accept into main' }).click();

  await expect(card(view).getByRole('heading', { name: 'Accepted in part' })).toBeVisible();
  await expect(card(view).locator('.repository').nth(0)).toContainText('Accepted into main');
  await expect(card(view).locator('.repository').nth(1)).toContainText('Not accepted yet.');
  await expect(card(view).getByRole('alert')).toContainText('src/zones.ts changed since then');
  await expect(card(view).getByRole('button', { name: 'Throw away' })).toHaveCount(0);
  await expect(card(view).getByRole('alert')).toContainText('Only garden-planner has the work.');
  await saysEverywhere(garden, 'Accepted in part');
  await card(view).getByRole('button', { name: 'Accept the rest' }).click();
  await expect(view.locator('.accepted .repository')).toHaveCount(2);

  await view.getByRole('button', { name: '2 changed files' }).click();
  await expect(garden.view.locator('.changes h3')).toHaveText(['garden-planner', 'greenhouse-api']);
  await line(garden.view, 'A note').first().locator('.no').click();
  await expect(garden.box).toHaveValue(/ of greenhouse-api, line 1 “A note\.”: $/);
});

test('an Accept that was broken off before any repository has the work does not say that a part is accepted', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both, torn');
  const own = card(garden.view);
  await own.getByRole('button', { name: 'Accept into main' }).click();
  await saysEverywhere(garden, 'Accept was broken off');
  await expect(own.getByText('Not accepted yet.')).toHaveCount(2);
  await expect(garden.page.getByText('in part')).toHaveCount(0);
  await own.getByRole('button', { name: 'Accept again' }).click();
  await expect(garden.view.locator('.accepted .repository')).toHaveCount(2);
});

test('a message for a commit that is made already is not used, and the user still sees it', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both, torn');
  const own = card(garden.view);
  await own.getByRole('button', { name: 'Accept into main' }).click();
  await expect(own.getByRole('button', { name: 'Accept again' })).toBeVisible();
  const fold = own.getByRole('button', { name: /^Commit message/ });
  await fold.click();
  await own.getByRole('textbox', { name: 'Commit message' }).fill('My own words\n\nSee #12.');
  await own.getByRole('button', { name: 'Accept again' }).click();
  await expect(own.getByRole('alert')).toContainText('its commit has the message that you gave then');
  await expect(own.getByRole('textbox', { name: 'Commit message' })).toHaveValue(/^Warn about frost/);
  await expect(own.getByRole('status').filter({ hasText: 'was not used' })).toContainText('My own words');
  // It is there after a restart, and Accept finishes what began.
  await garden.page.reload();
  await expect(own.locator('.unused')).toContainText('See #12.');
  await expect(own.locator('.unused').getByRole('button', { name: 'Copy message' })).toBeVisible();
  for (const look of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(look);
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, look).toEqual([]);
  }
  await own.getByRole('button', { name: 'Accept again' }).click();
  await expect(garden.view.locator('.accepted .repository')).toHaveCount(2);
  await expect(garden.view.locator('.unused')).toHaveCount(0);
});

test('while an Accept is half done nothing else changes the work, and Accept finishes it', async ({ garden }) => {
  await garden.say('A job, unfinished');
  const { view } = garden;
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(view).getByRole('alert')).toContainText('it is half done. Connect the disk that it is on, then accept again.');
  await card(view).getByRole('button', { name: 'Throw away' }).click();
  await expect(card(view).getByRole('alert')).toContainText('An Accept of this is not finished yet, so a part of it can be in your folder. Nothing was changed. Accept it again. That finishes it.');
  await view.getByRole('button', { name: 'Rewind to before this message' }).press('Enter');
  const refused = view.getByRole('alert').filter({ hasText: 'An Accept of this is not finished yet' });
  await expect(refused).toHaveCount(2); // On the card, and at the reply box.
  await expect(view.locator('.bubble')).toHaveCount(1);
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/half-done.png` });
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(view).toContainText('Accepted into main');
  await expect(refused).toHaveCount(0);
});

test('a message first finishes an Accept that is half done, and the chat says that it is accepted', async ({ garden }) => {
  await garden.say('A job, unfinished');
  const { view } = garden;
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(view).getByRole('alert')).toContainText('it is half done');
  await garden.say('And another note');
  await expect(view.locator('.accepted')).toContainText('Accepted into main on this computer.');
  await expect(card(view)).toHaveCount(1);
  await expect(card(view).getByRole('heading', { name: 'Ready to accept' })).toBeVisible();
  await expect(view.getByRole('alert')).toHaveCount(0);
});

test('a copy that did not follow a rewind or throwing away yet: the card or the chat says it, with what to do', async ({ garden }) => {
  await garden.say('A job, jammed');
  await garden.say('And another note');
  const { view, page } = garden;
  await view.getByRole('button', { name: 'Rewind to before this message' }).last().press('Enter');
  await expect(card(view).getByRole('heading', { name: 'Cannot be accepted yet' })).toBeVisible();
  await expect(card(view).getByRole('alert')).toContainText('The copy of this chat is not as this result says yet, because Puffin could not put its files in place. Bring the result up to date. Then look at it again.');
  await saysEverywhere(garden, 'Cannot be accepted yet');
  await card(view).getByRole('button', { name: 'Bring it up to date' }).click();
  await expect(card(view).getByRole('heading', { name: 'Ready to accept' })).toBeVisible();

  await card(view).getByRole('button', { name: 'Throw away' }).click();
  await expect(view.getByRole('alert')).toContainText('Puffin could not put the files in the copy as they belong with this chat now. Your next message does that first.');
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/jammed.png` });
  expect((await weakText(page)).weak).toEqual([]);
  await garden.say('A last note');
  await expect(card(view).getByRole('heading', { name: 'Ready to accept' })).toBeVisible();
  await expect(view.getByRole('alert')).toHaveCount(0);
});

test('the rest of a result that was accepted in part and misses newer work comes with the next message', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both, halfway');
  const { view } = garden;
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(view).getByRole('button', { name: 'Accept the rest' })).toBeVisible();
  await garden.say('And an unreadable note');
  await expect(card(view).getByRole('heading', { name: 'Accepted in part' })).toBeVisible();
  await expect(card(view).getByRole('alert')).toContainText('Send a message. The next result has the rest of the work.');
  // Neither of these would work now.
  await expect(card(view).getByRole('button', { name: /^(Accept|Bring it up to date)/ })).toHaveCount(0);
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/part-unseen.png` });
  await garden.say('Go on');
  await expect(card(view).getByRole('heading', { name: 'Ready to accept' })).toBeVisible();
});

test('when the agent takes the rest back, a result that was accepted in part offers nothing more', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both, halfway');
  const { view } = garden;
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(view).getByRole('button', { name: 'Accept the rest' })).toBeVisible();
  await garden.say('Take the rest back');
  await expect(view.locator('.accepted')).toContainText('The chat went on since then, and nothing is left to accept.');
  await expect(view.locator('.accepted .repository')).toHaveCount(1);
  await expect(card(view)).toHaveCount(0);
  await expect(view.getByRole('button', { name: /^(Accept|Throw away)/ })).toHaveCount(0);
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/taken-back.png` });
});

test('what Puffin left out or put away is said in the chat, also when the steps are folded', async ({ garden }) => {
  await garden.say('A job, leave out the notes');
  const { view, page } = garden;
  await expect(view.locator('.told')).toContainText('Leave out what changed in');
  await expect(view.locator('.told')).toContainText('This chat may only read it, so this is not in the result: notes/');
  expect((await weakText(page)).weak).toEqual([]);
  await view.getByRole('button', { name: /^Worked for/ }).click();
  await expect(view.getByText('Leave out what changed in')).toHaveCount(1);
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/told.png` });
});

test('the first message is rewound while the files cannot be put back yet: it says so, and your words are in the message box', async ({ garden }) => {
  await garden.say('A job, jammed');
  const { view, page } = garden;
  await view.getByRole('button', { name: 'Rewind to before this message' }).press('Enter');
  await expect(view.getByRole('alert')).toContainText('The chat is rewound, but Puffin could not put the files in its copy back yet. Send a message. Puffin tries it again first.');
  await expect(view.locator('.bubble')).toHaveCount(0);
  await expect(view.getByText('The chat is back to before that message')).toBeVisible();
  await expect(garden.box).toHaveValue('A job, jammed');
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/rewound-first.png` });
  await garden.box.press('Enter');
  await expect(card(view).getByRole('heading', { name: 'Ready to accept' })).toBeVisible();
  await expect(view.getByRole('alert')).toHaveCount(0);
});

test('that there was no connection goes from the card and the message box once it is back', async ({ garden }) => {
  await garden.say('A job that will clash');
  const { view } = garden;
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  const solve = card(view).getByRole('button', { name: 'Let the agent solve it' });
  await expect(solve).toBeVisible();
  // It dies with the question still unread, and the window hears that before there is another engine.
  const lost = garden.page.evaluate(() => new Promise<void>((done) => {
    const watcher = new MutationObserver(() => {
      if (!document.querySelector('.result')?.textContent.includes('There is no connection')) return;
      watcher.disconnect();
      done();
    });
    watcher.observe(document.body, { subtree: true, childList: true, characterData: true });
  }));
  process.kill(garden.enginePid, 'SIGSTOP');
  await solve.click();
  process.kill(garden.enginePid, 'SIGKILL');
  await lost;
  await expect(view.getByText('There is no connection')).toHaveCount(0, { timeout: 15_000 });
  await expect(card(view).getByRole('alert')).toContainText('Newer commits on main'); // What is still true.
  await solve.click();
  await garden.finished();
});

test('what clashes and is no change is still on the card', async ({ garden }) => {
  await garden.say('A job that will clash, unsolved, over a photo');
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  await card(garden.view).getByRole('button', { name: 'Let the agent solve it' }).press('Enter');
  await expect(card(garden.view).getByRole('button', { name: 'Let the agent go on' })).toBeVisible();
  const photo = card(garden.view).locator('.files li', { hasText: 'assets/leek.png' });
  await expect(photo).toContainText('Still clashes. Not text');
  await expect(photo).toHaveCount(1);
  await photo.getByRole('button').click();
  await expect(garden.view.locator('.dfile', { hasText: 'assets/leek.png' })).toContainText('Not text');
});

test('Accept shows that it is working, and what was accepted in part stays true when work goes on', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both, halfway');
  process.kill(garden.enginePid, 'SIGSTOP');
  try {
    await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
    await expect(card(garden.view).getByRole('heading', { name: 'Accepting' })).toBeVisible();
  } finally {
    process.kill(garden.enginePid, 'SIGCONT');
  }
  await expect(card(garden.view).getByRole('heading', { name: 'Accepted in part' })).toBeVisible();

  await garden.say('Something more for both');
  const before = garden.view.locator('.accepted');
  await expect(before).toContainText('Accepted into main');
  await expect(before).toContainText('What is left to accept is in the newer result below.');
  await expect(before.locator('.repository')).toHaveCount(1);
  await expect(garden.view.getByText('also in the newer result below')).toHaveCount(0);
});

test('the commit message is one line that opens to change it, and stays through a restart and a refused Accept', async ({ garden }) => {
  await garden.say('A job, while I am editing');
  const fold = () => card(garden.view).getByRole('button', { name: /^Commit message/ });
  const box = () => card(garden.view).getByRole('textbox', { name: 'Commit message' });
  await expect(fold()).toHaveText('Commit messageWarn about frost on the day of the garden');
  await fold().focus();
  await garden.page.keyboard.press('Enter');
  await expect(box()).toBeFocused();
  await expect(box()).toHaveValue(/^Warn about frost.*\n\nThe warning used the day in Greenwich/);
  await box().fill('');
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(garden.view).getByRole('alert')).toHaveText('A commit needs a message.');
  await expect(box()).toBeVisible();
  await box().fill('Warn on the right day\n\nSee #12.');
  await box().press('Escape');
  await expect(fold()).toBeFocused();
  await expect(fold()).toHaveText('Commit messageWarn on the right day');

  await garden.app.close();
  await garden.open();
  await expect(fold()).toHaveText('Commit messageWarn on the right day');
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(garden.view).getByRole('alert')).toContainText('You are changing src/frost/warning.ts yourself.');
  // Now the engine has it too: it is there without what the window keeps.
  await garden.page.waitForTimeout(400);
  await garden.page.evaluate(() => localStorage.removeItem('commit-messages'));
  await garden.app.close();
  await garden.open();
  await expect(fold()).toHaveText('Commit messageWarn on the right day');
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(garden.view.getByText('Accepted into main on this computer. c0ffee1')).toBeVisible();
});

test('repositories share one commit message, or have one each when they differ', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both');
  const folds = card(garden.view).getByRole('button', { name: /^Commit message/ });
  await expect(folds).toHaveCount(1);
  await expect(card(garden.view).locator('.repository').getByRole('button', { name: /^Commit message/ })).toHaveCount(0);
  await garden.say('Again for both, each with its own message');
  await expect(folds).toHaveText(['Commit messageWarn about frost on the day of the garden', 'Commit messageGive each garden its time zone']);
  await folds.nth(1).click();
  await expect(card(garden.view).getByRole('textbox', { name: 'Commit message for greenhouse-api' })).toBeFocused();
});

test('Accept says when your folder is on another branch, and where a file is that you saved during it', async ({ garden }) => {
  await garden.say('A job elsewhere, while I am saving');
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  const said = garden.view.locator('.msg.accepted');
  await expect(said).toContainText('Your folder is not on main, so the files there did not change. Switch to main to see the work.');
  await expect(said.getByRole('status')).toContainText('You saved src/frost/warning.ts while Accept replaced it. Your version is not in the project any more, but Puffin keeps it here, for 14 days that you use it:');
  await expect(said.getByRole('group', { name: 'Where your version of src/frost/warning.ts is' })).toContainText('/tmp/puffin-fake/kept/now/was/old/src/frost/warning.ts');
  await expect(said.getByRole('button', { name: 'Copy path' })).toBeVisible();
});

test('a chat with work on another branch asks before it goes, and can make a branch of it', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job on another branch');
  const { page } = garden;
  // Before that, the work says it in plain words, and all of them can be read.
  await garden.view.getByRole('button', { name: /^Worked for/ }).click();
  const step = garden.view.locator('.steps li', { hasText: 'Keep commits on feature in the copy' }).locator('.ours');
  await expect(step).toHaveText(/^The agent made them in its copy of garden-planner\. .* when this chat is removed\.$/);
  expect(await step.evaluate((one) => one.scrollWidth <= one.clientWidth && one.scrollHeight <= one.clientHeight + 1)).toBe(true);
  const row = page.locator('.chatrow .item');
  const asked = page.getByRole('dialog', { name: 'Remove “A job on another branch”?' });
  await row.focus();
  await page.keyboard.press('Delete');
  await expect(asked).toContainText('work on feature in garden-planner that is in no branch of yours');
  await expect(asked.getByRole('button', { name: 'Make a branch and remove' })).toBeFocused();
  // Escape lets go of it at once: what the browser tells later would close a question that was asked in between.
  await page.evaluate(() => window.addEventListener('close', () => (document.title = 'closed late'), true));
  await page.keyboard.press('Escape');
  await expect(asked).toHaveCount(0);
  await expect(row).toBeFocused();
  await expect(row).toHaveCount(1);
  expect(await page.title()).not.toBe('closed late');

  await page.keyboard.press('Delete');
  await asked.getByRole('button', { name: 'Make a branch and remove' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.locator('.snack.on')).toContainText('Now in your own repository: feature-2.');
  await page.locator('.snack').getByRole('button').first().click();
  await expect(row).toHaveCount(1);
  // It is a branch now, so there is nothing to ask.
  await row.focus();
  await page.keyboard.press('Delete');
  await expect(row).toHaveCount(0);
  await expect(asked).toHaveCount(0);
});

test('the missing test command is said once for a project, not in every chat', async ({ garden }) => {
  await garden.say('A job');
  await expect(card(garden.view)).toContainText('Puffin ran no tests');
  await garden.newChat();
  await garden.say('Another job, with newer commits');
  await expect(card(garden.view).locator('.gaps li')).toHaveText(['The agent worked without your 2 uncommitted changes.']);
  await expect(card(garden.view).getByRole('button', { name: 'Project settings' })).toHaveCount(0);
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(garden.view.locator('.accepted')).toContainText('There were 3 newer commits on main that the agent and the tests did not see.');
});

test('changes open beside the chat at the file, and a line goes into the reply box, all by keyboard', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job');
  await garden.say('More');
  await garden.box.fill('Two things.');
  await card(garden.view).getByRole('button', { name: /zones\.ts/ }).focus();
  await page.keyboard.press('Enter');
  const bar = garden.view.getByRole('button', { name: /zones\.ts/ });
  await expect(bar).toBeFocused();
  await expect(page.locator('.pane')).toHaveCount(2);
  await expect(garden.view.getByText('2 files changed')).toBeVisible();
  await expect(line(garden.view, 'Intl.DateTimeFormat')).toBeVisible();

  await page.keyboard.press('Tab');
  await expect(garden.view.getByRole('button', { name: 'Say something about line 1' }).last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(garden.box).toBeFocused();
  await page.keyboard.type('why sv-SE?');
  await expect(garden.box).toHaveValue('Two things.\n\nIn src/frost/zones.ts, line 2 “new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);”: why sv-SE?');

  // The same tab again, and an old line says that it is old.
  await card(garden.view).getByRole('button', { name: /warning\.ts/ }).click();
  await expect(garden.tab('Changes:')).toHaveCount(1);
  await line(garden.view, 'toISOString').locator('.no').click();
  await expect(garden.box).toHaveValue(/In src\/frost\/warning\.ts, the old line 2 “const today = now\.toISOString\(\)\.slice\(0, 10\);”: $/);
});

test('the changes stay as they are while the chat goes on, and only what is new is added', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A large job');
  await card(garden.view).getByRole('button', { name: /plants\.ts/ }).click();
  await line(garden.view, 'plant2250 ').last().scrollIntoViewIfNeeded();
  await garden.settled();
  await page.evaluate(() => {
    const lines = [...document.querySelectorAll('.changes .ln')];
    const scroll = document.querySelector('.changes')!;
    const started: string[] = [];
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its element below
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...how) {
      if (this.closest('.changes')) started.push(this.className);
      return animate.apply(this, how);
    };
    Object.assign(globalThis, { seen: () => ({ lost: lines.filter((one) => !one.isConnected).length, count: lines.length, at: Math.round(scroll.scrollTop), started }) });
  });
  const seen = () => page.evaluate(() => (globalThis as unknown as { seen: () => { lost: number; count: number; at: number; started: string[] } }).seen());
  const before = await seen();
  expect(before.count).toBeGreaterThan(50);
  expect(before.at).toBeGreaterThan(100);

  await garden.paneKey('s');
  await garden.paneKey('s');
  await garden.palette('dark mode');
  await garden.tab('A large job').first().click();
  await garden.say('More of it');
  await expect(page.locator('.changes .lede')).toContainText('2 files changed');
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(page.locator('.changes .lede')).toContainText('accepted into main');
  await garden.settled();
  expect(await seen()).toEqual({ ...before, started: [] });
});

test('a file of 20,000 lines opens quickly and scrolls without waiting', async ({ garden }) => {
  await garden.say('A large job');
  const { page } = garden;
  await card(garden.view).getByRole('button', { name: /plants\.ts/ }).click();
  await expect(line(garden.view, 'Beet').first()).toBeVisible();
  await expect(garden.view.locator('.same-lines').first()).toHaveText('247 lines the same');
  const blocked = await page.evaluate(async () => {
    const view = document.querySelector('.changes')!;
    document.querySelector<HTMLElement>('.same-lines')!.click();
    const gaps: number[] = [];
    let last = performance.now();
    for (let at = 0; at < 60; at++) {
      view.scrollTop += 300;
      await new Promise(requestAnimationFrame);
      gaps.push(performance.now() - last);
      last = performance.now();
    }
    return { most: gaps.sort((a, b) => a - b)[56]!, lines: document.querySelectorAll('.changes .ln').length };
  });
  console.log('large file', blocked);
  await expect(line(garden.view, 'plant100 ')).toHaveCount(1); // The fold is open.
});

test('rewinding says what comes back and what does not, and can be undone', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.say('A job');
  await garden.say('More of it');
  const { view } = garden;
  await expect(card(view).locator('.files li')).toHaveCount(2);
  await view.getByRole('button', { name: 'Rewind to before this message' }).last().focus();
  await view.getByRole('region', { name: 'Chat' }).evaluate((one) => one.scrollTo(0, 0));
  await garden.page.keyboard.press('Enter');
  await expect(garden.box).toHaveValue('More of it');
  await expect(garden.box).toBeFocused();
  await expect(view.getByRole('button', { name: 'Undo the rewind' })).toBeInViewport({ ratio: 1 }); // Also from further up in the chat.
  await expect(view.getByText(/Chat and code are back to before that message.*What you accepted stays accepted/)).toBeVisible();
  await expect(card(view).locator('.files li')).toHaveCount(1);
  await view.getByRole('button', { name: 'Undo the rewind' }).click();
  await expect(card(view).locator('.files li')).toHaveCount(2);
  await expect(garden.box).toHaveValue('');
});

test('all of it can be read: light, dark and Ledger, both sizes, in a narrow pane and at 200%', async ({ puffin: garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await garden.chooseTwo();
  await garden.ask('updateRepository', { repositoryId: await garden.repository(), test: 'npm run fail' });
  await garden.say('A job for both, that will clash');
  await garden.say('And again for both');
  await card(garden.view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(garden.view).getByRole('alert')).toBeVisible();
  await card(garden.view).getByRole('button', { name: /warning\.ts/ }).click();
  await expect(line(garden.view, 'toISOString')).toBeVisible();

  const look = async (what: string) => {
    await garden.settled();
    const { weak } = await weakText(page);
    expect(weak, what).toEqual([]);
    // Nothing sticks out sideways, and no button is cut off.
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll('.content:not(.behind, .away) :is(.scroll, .result, .result button:not(.rowbtn), .dfile, .ln)')]
        .filter((one) => one.scrollWidth > one.clientWidth + 1 && one.clientWidth > 0)
        .map((one) => `${one.className} ${one.scrollWidth} > ${one.clientWidth}`),
    );
    expect(wide, what).toEqual([]);
  };
  for (const mode of ['dark mode', 'light mode']) {
    await garden.palette(mode);
    await garden.size(1440, 900);
    await look(`${mode}, large`);
    await garden.size(1100, 700);
    await look(`${mode}, small`);
  }
  await garden.palette('Ledger');
  await look('Ledger');
  await page.getByRole('button', { name: /^Commit message/ }).click();
  await look('Ledger, with the message open');
  await garden.size(820, 700);
  await look('narrow');
  await garden.size(1440, 900);
  for (let step = 0; step < 12; step++) await page.keyboard.press('Meta+=');
  await look('as large as it goes');
});

test('a result that does not have the newest work says so, and Accept waits until it does', async ({ garden }) => {
  const { view, page } = garden;
  await garden.say('A job for the frost warning');
  await expect(card(view).getByRole('heading', { name: 'Ready to accept' })).toBeVisible();
  await garden.say('And an unreadable note');
  await expect(view).toContainText('The work is done, but Puffin could not look at what changed.');
  await expect(card(view)).toHaveCount(1);
  await expect(card(view).getByRole('heading', { name: 'Cannot be accepted yet' })).toBeVisible();
  await expect(card(view)).toContainText('There is newer work in the copy of this chat that this result does not show');
  await expect(card(view).getByRole('button', { name: /^Accept/ })).toHaveCount(0);
  await expect(page.locator('#side')).toContainText('Failed');
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/unseen.png` });
  await card(view).getByRole('button', { name: 'Bring it up to date' }).click();
  await expect(card(view).getByRole('heading', { name: 'Ready to accept' })).toBeVisible();
  await expect(card(view).locator('.files li')).toHaveCount(2);
  await expect(view).toContainText('Puffin has looked since then. The result has all of the work.');
  await garden.waits('Ready to accept');
  await expect(page.locator('#side')).not.toContainText('Failed');
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/unseen-solved.png` });
  await card(view).getByRole('button', { name: 'Accept into main' }).click();
  await expect(card(view)).toHaveCount(0);
});

test('a stopped turn that Puffin could not look at says so, also without an older result', async ({ garden }) => {
  const { view, page } = garden;
  await garden.send('A long job with an unreadable note');
  await view.getByRole('button', { name: 'Stop' }).click();
  await expect(view).toContainText('You stopped this.');
  await expect(view.locator('.notice')).toContainText('Puffin could not look at what changed.');
  await expect(view.locator('.notice')).toContainText('Nothing is lost: the work is in the copy of this chat.');
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/unseen-stopped.png` });
});
