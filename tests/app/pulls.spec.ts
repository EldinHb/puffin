import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test } from './driver.ts';
import { group, openAll, openSettings, row, turnOn, watch } from './pull-lists.ts';

// The pull requests of all projects. GitHub is played here, and nothing is sent.

test('before agents work on them the list says what they would do, and after one click who has the ball', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await expect(view).toContainText('Nothing is approved or merged by itself');
  await expect(view).toContainText('11 of yours are open, 6 wait for your review');
  await expect(view.getByRole('button', { name: 'Pause pull requests' })).toHaveCount(0);
  await expect(view).toContainText('Turn it on, and agents start on these 5 now, two at a time.');
  // It is of use without agents too.
  await expect(row(garden, 'Read the forecast in parts')).toContainText('Asks for your review');

  await turnOn(garden);
  await expect(view).not.toContainText('Turn on');
  await expect(view.getByRole('region', { name: 'Pull requests' })).toBeFocused();
  await expect(row(garden, 'Read the forecast in parts')).toContainText('garden-planner 38 · of noor');
  await expect(group(garden, 'Waits for you').locator('.prrow').filter({ hasText: 'Read the forecast in parts' })).toContainText('The agent read it and has 2 comments');
  await expect(group(garden, 'Waits for you').locator('.prrow b')).toHaveText([/Sort the plants/, /Say thank you/, /Read the forecast/, /Another way/]);
  await expect(group(garden, 'An agent is at it').locator('.prrow').filter({ hasText: 'Water the beds at night' })).toContainText('Waits until an agent is free');
  await expect(group(garden, 'Waits for others').locator('.prrow').filter({ hasText: 'A colour for each bed' })).toContainText('Checks run now');
  const done = view.getByRole('button', { name: 'Done today, 1' });
  await expect(row(garden, 'Correct a word')).toHaveCount(0);
  await done.press('Enter');
  await expect(done).toBeFocused();
  await expect(row(garden, 'Correct a word')).toContainText('You reviewed it');

  await view.getByRole('button', { name: 'Yours', exact: true }).click();
  await expect(row(garden, 'Read the forecast in parts')).toHaveCount(0);
  await expect(row(garden, 'Sort the plants by thirst')).toContainText('Ready to merge');
  await view.getByRole('button', { name: 'Of others', exact: true }).click();
  await expect(row(garden, 'Sort the plants by thirst')).toHaveCount(0);
});

test('Pause holds at once and after a restart, from the list and from the palette', async ({ garden }) => {
  const { page, view } = garden;
  await openAll(garden);
  await turnOn(garden);
  const pause = view.getByRole('button', { name: 'Pause pull requests' });
  await pause.press('Enter');
  const goOn = view.getByRole('button', { name: 'Go on with pull requests' });
  await expect(goOn).toBeFocused();
  await expect(view.getByRole('status').filter({ hasText: 'Paused.' })).toContainText('Nothing goes out by itself, and no agent begins. One that is at work finishes first.');
  await expect(row(garden, 'Warn two days before')).toContainText('Works on 2 comments of noor, round 1 of 3, then waits');
  await expect(row(garden, 'Water the beds at night')).toContainText('Paused');
  await page.reload();
  await expect(goOn).toBeVisible();
  await garden.palette('Go on with pull requests');
  await expect(pause).toBeVisible();
  await garden.palette('Pause pull requests');
  await expect(goOn).toBeVisible();
});

test('without a connection, at the limit of GitHub and without a login it says so, and goes on by itself', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await turnOn(garden);
  const file = (name: string) => join(garden.home, name);
  writeFileSync(file('github-offline'), '');
  await expect(view).toContainText(/No connection. This is how it was at \d\d:\d\d. Puffin looks again by itself./);
  await expect(row(garden, 'Read the forecast in parts')).toBeVisible();
  rmSync(file('github-offline'));
  writeFileSync(file('github-limit'), '');
  await expect(view).toContainText(/GitHub takes no more questions until \d\d:\d\d. This is how it was at \d\d:\d\d. Nothing is lost/);
  rmSync(file('github-limit'));
  writeFileSync(file('github-signed-out'), '');
  await expect(view).toContainText('Nobody is signed in to GitHub. Run gh auth login in a terminal.');
  await expect(view).not.toContainText('This is how it was');
  await expect(view.getByRole('button', { name: 'Open a terminal' })).toBeVisible();
  rmSync(file('github-signed-out'));
  await expect(row(garden, 'Read the forecast in parts')).toBeVisible();

  // More than Puffin reads each time: what is older says so, and the list stays quick.
  await expect(row(garden, 'Read the forecast in parts')).not.toContainText('As of');
  writeFileSync(file('github-many'), '');
  await expect(row(garden, 'Plant tree 400')).toContainText(/As of \d\d:\d\d/);
  await expect(row(garden, 'Plant tree 9').first()).not.toContainText('As of');
});

test('a thread is answered and solved here, and what was not sent stays', async ({ garden }) => {
  const { page, view } = garden;
  await garden.openPull('Water the beds');
  const plan = view.getByRole('group', { name: 'Comments on src/water/plan.ts:2' });
  const box = plan.getByRole('textbox', { name: 'Reply as sam' });
  await box.fill('An hour before, then.');
  await page.reload();
  await expect(box).toHaveValue('An hour before, then.');
  writeFileSync(join(garden.home, 'github-offline'), '');
  await box.press('Meta+Enter');
  await expect(plan).toContainText('Puffin does not know yet whether this was sent. It looks again.');
  await expect(box).toHaveValue('An hour before, then.');
  rmSync(join(garden.home, 'github-offline'));
  await plan.getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(plan.getByRole('article', { name: 'Reply by you' }).last()).toContainText('An hour before, then.');
  await expect(box).toHaveValue('');
  await expect(plan).not.toContainText('Puffin does not know yet');

  await plan.getByRole('button', { name: 'Mark as solved' }).press('Enter');
  const again = plan.getByRole('button', { name: 'Open it again' });
  await expect(again).toBeFocused();
  await expect(plan.getByRole('article').first()).toBeVisible(); // Nothing that is being read folds away.
  await again.press('Enter');
  await expect(plan.getByRole('button', { name: 'Mark as solved' })).toBeFocused();
  // What is no thread on code takes no answer.
  await expect(view.locator('.said').filter({ hasText: 'the tomatoes will like it' }).getByRole('textbox')).toHaveCount(0);
  const byAgent = view.getByRole('group', { name: 'Comments on src/water/beds.ts:2' });
  await byAgent.getByRole('button', { name: /^Solved/ }).click();
  await expect(byAgent.getByRole('article', { name: 'Reply by you' })).toContainText('written by the agent');
});

const OLDER = 'Should the agent work on an older comment?';

test('what was there before agents were on is asked on its card in the Inbox, with who wrote it and their words', async ({ garden }) => {
  const { page, view } = garden;
  await openAll(garden);
  await turnOn(garden);
  await garden.palette('inbox');
  const one = garden.waiting.locator('.inrow').filter({ hasText: 'Faster plant names' });
  await one.click();
  const card = view.getByRole('region', { name: OLDER });
  await expect(card).toContainText('It was written before you turned agents on here.');
  await expect(card.locator('.sides > div')).toHaveText(['noorsrc/water/plan.ts“Can it also wait for the rain?”Open on GitHub']);
  await expect(card).toContainText('Nothing is pushed or answered before your yes.');
  for (const mode of ['dark', 'light']) {
    await garden.palette(`${mode} mode`);
    await garden.settled();
    expect((await weakText(page)).weak).toEqual([]);
    if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/older ${mode}.png` });
  }
  // A click that was meant for what stood there before is no answer.
  await garden.waiting.locator('.inrow').first().click();
  await one.click();
  await card.getByRole('button', { name: 'Let the agent work on it' }).evaluate((button: HTMLElement) => button.click());
  await garden.settled();
  await expect(one).toBeVisible();
  await garden.asked(card);
  await card.getByRole('button', { name: 'Leave it' }).click();
  await expect(one).toHaveCount(0);
  await garden.openPull('Faster plant names');
  await expect(view.getByText('Somebody asks for changes')).toHaveCount(1);
  await expect(card).toHaveCount(0);
});

test('one pull request has its own choice, and what was there before waits for a yes', async ({ garden }) => {
  const { page, view } = garden;
  await openAll(garden);
  await turnOn(garden);
  await garden.openPull('Faster plant names');
  const now = view.getByRole('region', { name: 'What the agent does here' });
  await expect(view.getByText('Somebody asks for changes')).toHaveCount(1); // The question stands beside that.
  await expect(view.getByRole('region', { name: OLDER })).toBeVisible();
  await now.getByRole('button', { name: 'On this pull request the agent works: Prepare, then ask me' }).press('Enter');
  await page.getByRole('menuitemradio', { name: 'Nothing' }).click();
  await expect(now).toContainText('No agent looks at this one.');
  await expect(now).toContainText('Chosen for this one apart');
  await now.getByRole('button', { name: /^On this pull request/ }).click();
  await page.getByRole('menuitemradio', { name: 'As in the project' }).click();
  await expect(now).not.toContainText('Chosen for this one apart');
});

test('in a project with agents on, a round goes from the comment to the answer, with a yes in between', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await turnOn(garden);
  await garden.openPull('Faster plant names');
  const now = view.getByRole('region', { name: 'What the agent does here' });
  const older = view.getByRole('region', { name: OLDER });
  await garden.asked(older);
  await older.getByRole('button', { name: 'Let the agent work on it' }).click();
  const card = view.getByRole('region', { name: 'The agent is done, and waits for your yes' });
  await expect(card).toContainText('Nothing is sent before your yes.', { timeout: 20_000 });
  await expect(view.getByRole('list', { name: 'What it needs before it can go in' })).toHaveCount(1);
  await garden.waits('The agent is done, and waits for your yes');
  await garden.openPull('Faster plant names');
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/pulls round ready.png` });
  await garden.asked(card);
  await card.getByRole('button', { name: 'Push and answer 1 comment' }).click();
  await expect(card).toHaveCount(0);
  await expect(view.getByText('Somebody asks for changes')).toHaveCount(1);
  await now.getByRole('button', { name: 'Open its chat' }).click();
  await expect(view.getByRole('button', { name: 'Round 1: Pushed and answered 1 comment' })).toBeVisible();
});

test('one pull request gets an agent of its own, and one that cannot do it says why', async ({ garden }) => {
  const { page, view } = garden;
  await openAll(garden);
  await turnOn(garden);
  await garden.openPull('Faster plant names');
  const now = view.getByRole('region', { name: 'What the agent does here' });
  const chosen = now.getByRole('button', { name: /^Agent for this pull request/ });
  await expect(chosen).toHaveText('As in its chat');
  await chosen.press('Enter');
  const menu = page.getByRole('menu', { name: 'Agent for this pull request' });
  const antigravity = menu.getByRole('menuitemradio', { name: /^Fake Antigravity/ });
  await expect(antigravity).toBeDisabled();
  await expect(antigravity).toContainText('cannot work in the sandbox');
  await menu.getByRole('menuitemradio', { name: /^Fake Codex/ }).click();
  await expect(chosen).toHaveText('Fake Codex');
  await expect(now).toContainText('From its next round on');
  await expect(now.getByRole('button', { name: 'Model: Fake Codex Model' })).toBeVisible();
  await now.getByRole('button', { name: 'Effort: Medium' }).click();
  await page.getByRole('menuitemradio', { name: 'High', exact: true }).click();
  const effort = now.getByRole('button', { name: 'Effort: High' });
  await expect(effort).toBeVisible();
  // The choice of what it does stays, and goes on its own.
  await expect(now).not.toContainText('Chosen for this one apart');
  await page.reload();
  await expect(chosen).toHaveText('Fake Codex');
  await expect(effort).toBeVisible();
  await now.getByRole('button', { name: /^On this pull request/ }).click();
  await page.getByRole('menuitemradio', { name: 'Nothing' }).click();
  await expect(chosen).toHaveCount(0);
  await now.getByRole('button', { name: /^On this pull request/ }).click();
  await page.getByRole('menuitemradio', { name: 'As in the project' }).click();
  await chosen.click();
  await page.getByRole('menuitemradio', { name: 'As in its chat' }).click();
  await expect(chosen).toHaveText('As in its chat');
  await expect(effort).toHaveCount(0);
});

test('a round that is ready is changed and sent, or given back to the agent', async ({ garden }) => {
  const { view } = garden;
  await watch(garden, 'Close the windows when it rains');
  const card = view.getByRole('region', { name: 'The agent is done, and waits for your yes' });
  await expect(card).toContainText('Nothing is sent before your yes.');
  const answer = card.getByRole('textbox', { name: /^Answer to / }).first();
  const send = card.getByRole('button', { name: /^Push and answer/ });
  await answer.fill('');
  await garden.asked();
  await send.click();
  await expect(card).toContainText('An answer is empty.');
  await answer.fill('Done, in my own words.');
  const say = card.getByRole('textbox', { name: 'What should be different' });
  await say.fill('Shorter');
  await expect(card.getByRole('button', { name: 'Work on it again' })).toBeVisible();
  await say.fill('');
  await garden.asked();
  await send.click();
  await expect(view).toContainText('The agent is done, and waits for your yes. You answered this.');
  await view.getByRole('button', { name: 'Round 1: Pushed and answered 1 comment' }).press('Enter');
  await expect(view.getByRole('article', { name: 'Answer under your name' })).toContainText('Done, in my own words.');
});

test('an answer that is left out does not go, and with nothing left there is nothing to send', async ({ garden }) => {
  const { page, view } = garden;
  await watch(garden, 'Close the windows when it rains');
  const card = view.getByRole('region', { name: 'The agent is done, and waits for your yes' });
  const tick = card.getByRole('checkbox', { name: 'Send the answer to noor' });
  await garden.asked();
  await tick.press(' ');
  await expect(card.getByRole('textbox', { name: 'Answer to noor' })).toHaveCount(0);
  await page.reload();
  await expect(tick).not.toBeChecked();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/pulls answer left out.png` });
  await garden.asked();
  await card.getByRole('button', { name: 'Push', exact: true }).click();
  await expect(view).toContainText('The agent is done, and waits for your yes. You answered this.');
  await view.getByRole('button', { name: 'Round 1: Pushed', exact: true }).press('Enter');
  await expect(view).toContainText('src/frost/warning.ts');
  await expect(view.getByRole('article', { name: 'Answer under your name' })).toHaveCount(0);
});

test('when a first try came through, what was written after it stays, and goes as a new answer', async ({ garden }) => {
  const { page, view } = garden;
  await garden.openPull('Water the beds');
  const plan = view.getByRole('group', { name: 'Comments on src/water/plan.ts:2' });
  const box = plan.getByRole('textbox', { name: 'Reply as sam' });
  await box.fill('Better than my first try');
  await box.press('Meta+Enter');
  await expect(plan).toContainText('is on GitHub already, with the words of your first try');
  await expect(plan).not.toContainText('This was not sent. Try again.');
  await expect(plan.getByRole('article', { name: 'Reply by you' }).last()).toContainText('What I wrote first.');
  await expect(box).toHaveValue('Better than my first try');
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/pulls first try.png` });
  await plan.getByRole('button', { name: 'Send it as a new reply' }).press('Enter');
  await expect(plan.getByRole('article', { name: 'Reply by you' }).last()).toContainText('Better than my first try');
  await expect(plan).toContainText('What I wrote first.');
  await expect(box).toHaveValue('');
});

test('what waits in the list and has no card in a chat is in the Inbox, and opens there', async ({ garden }) => {
  const { page, view } = garden;
  await garden.palette('inbox');
  await expect(garden.waiting.locator('.inrow')).toHaveCount(0);
  await openAll(garden);
  await turnOn(garden);
  await garden.palette('inbox');
  const rows = garden.waiting.locator('.inrow');
  await expect(rows).toHaveText([/^“Sort the plants by thirst”Ready to merge/, /^“Faster plant names”Should the agent work on an older comment/, /^“Another way to count the leaves.*”Changed 3 times, so the agent waits for you/]);
  await rows.first().click();
  const offered = view.getByRole('button', { name: 'Merge pull request 36', exact: true });
  await garden.asked(offered); // A button that only just came takes no click yet.
  await offered.click();
  await expect(view.getByRole('region', { name: 'Approval' })).toContainText('Merge pull request 36 into main?');
  await expect(view.getByRole('heading', { name: 'Your pull request 36' })).toBeVisible();
  await expect(view.locator('.where-from .quoted')).toHaveText('“Sort the plants by thirst”');
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/pulls in the inbox.png` });
  await garden.asked();
  await view.getByRole('button', { name: 'Open the pull request' }).click();
  await expect(garden.tab('Pull request 36')).toHaveAttribute('aria-selected', 'true');
  // What the agent leaves alone waits for nobody.
  await garden.openPull('Faster plant names');
  await view.getByRole('button', { name: /^On this pull request/ }).press('Enter');
  await page.getByRole('menuitemradio', { name: 'Nothing' }).press('Enter');
  await garden.palette('inbox');
  await expect(rows).toHaveCount(2);
});

test('the point that is left shows both sides as quotations, in the chat, the Inbox and the pull request', async ({ garden }) => {
  const { view } = garden;
  await watch(garden, 'One pump for all beds');
  const card = view.getByRole('region', { name: 'noor and the agent do not agree' });
  await expect(card.locator('.sides > div').first()).toContainText('“I still think that each bed needs a pump of its own.”');
  await expect(card.locator('.sides > div').last()).toContainText('“One pump reaches all beds');
  await garden.waits('noor and the agent do not agree');
  await garden.openPull('One pump for all beds');
  await expect(card).toBeVisible();
  await garden.asked();
  await card.getByRole('button', { name: 'Keep it, and tell noor why' }).click();
  await expect(card).toHaveCount(0);
});

test('a check that fails without the change says so, and can be left', async ({ garden }) => {
  const { view } = garden;
  await watch(garden, 'Shorter names in the log');
  const card = view.getByRole('region', { name: 'A check fails without your change too' });
  await expect(card).toContainText('“integration”');
  await expect(card.getByRole('group', { name: 'What the check said' })).toContainText('the test garden did not answer');
  await garden.asked();
  await card.getByRole('button', { name: 'Leave it' }).click();
  await expect(view).toContainText('A check fails without your change too. You answered this.');
});

test('what goes out without asking is said first, and each needs one yes', async ({ garden }) => {
  const { page, view } = garden;
  await openSettings(garden);
  await expect(garden.tab('What is allowed')).toHaveAttribute('aria-selected', 'true');
  const settings = view.getByRole('region', { name: 'Settings' });
  await expect(settings).toContainText('Nothing goes out as sam without asking');
  await settings.getByRole('switch', { name: 'Let agents work on pull requests' }).click();
  const own = settings.getByRole('group', { name: 'Your own', exact: true });
  await expect(own.getByRole('button', { name: 'Prepare, then ask me' })).toHaveAttribute('aria-pressed', 'true');
  await own.getByRole('button', { name: 'By itself' }).press('Enter');
  const ask = settings.getByRole('region', { name: 'Let agents push and answer without asking?' });
  await expect(ask).toBeFocused();
  await expect(ask).toContainText('In garden-planner, agents then push');
  await expect(ask).toContainText('as sam');
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(own.getByRole('button', { name: 'Prepare, then ask me' })).toBeFocused();
  await own.getByRole('button', { name: 'By itself' }).click();
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Let them' }).click();
  await expect(settings).toContainText('What goes out as sam without asking');
  await expect(settings).toContainText('Push and answer on your own pull requests, in garden-planner');
  const last = settings.getByRole('textbox', { name: /^Last line/ });
  await last.fill('By a machine');
  await last.press('Enter');
  await page.reload();
  await expect(last).toHaveValue('By a machine');
  await expect(own.getByRole('button', { name: 'By itself' })).toHaveAttribute('aria-pressed', 'true');
  // It is of the plugin Git, so it goes with it.
  await garden.turnPlugin('Git');
  await expect(page.locator('#side').getByRole('button', { name: 'Pull requests' })).toHaveCount(0);
});

test('the trial says what the rules would have approved, and a changed rule counts for the past at once', async ({ garden }) => {
  const { page, view } = garden;
  await openSettings(garden);
  const settings = view.getByRole('region', { name: 'Settings' });
  await settings.getByRole('switch', { name: 'Let agents work on pull requests' }).click();
  const approve = settings.getByRole('group', { name: 'Approve what is safe' });
  await expect(approve.getByRole('button')).toHaveText(['Never', 'Try it out first', 'By itself']);
  await expect(approve.getByRole('button', { name: 'Try it out first' })).toHaveAttribute('aria-pressed', 'true');
  await expect(settings).toContainText(/Puffin approves nothing yet\. It would have approved \d+ of 10, and you did not agree with 1\./);
  await settings.getByRole('button', { name: 'Rules and trial' }).press('Enter');

  const tab = view.getByRole('region', { name: 'What Puffin may approve' });
  await expect(tab).toBeFocused();
  await expect(tab).toContainText('garden-planner · a trial: Puffin approves nothing yet');
  const count = (name: string) => tab.locator('.score > div').filter({ hasText: name }).locator('dd');
  await expect(count('you did not agree with')).toHaveText('1');
  const missed = tab.getByRole('region', { name: 'Pull request 26' });
  await expect(missed).toContainText('You asked for changes in pull request 26 of tom, and these rules would have approved it. It changes docs/setup/');
  await missed.getByRole('button', { name: 'Never approve this folder' }).press('Enter');
  await expect(missed).toHaveCount(0);
  await expect(tab).toBeFocused();
  await expect(count('you did not agree with')).toHaveText('0');
  await expect(tab.getByRole('textbox', { name: 'Never when it changes' })).toHaveValue('docs/setup/**');

  const would = tab.getByRole('region', { name: 'Would have been approved' });
  const came = tab.getByRole('region', { name: 'Would have come to you' });
  await expect(came.locator('.prrow').filter({ hasText: 'Say how to set up the database' })).toContainText('It changes something that you never want approved by itself. “docs/setup/database.md”');
  const colours = 'Test gardens without a sensor';
  await expect(came.locator('.prrow').filter({ hasText: colours })).toHaveCount(1);
  const tests = tab.getByRole('button', { name: 'Tests', exact: true });
  await tests.press('Space');
  await expect(tests).toHaveAttribute('aria-pressed', 'true');
  await expect(tests).toBeFocused();
  await expect(would.locator('.prrow').filter({ hasText: colours })).toContainText('You approved it too');

  // A number that cannot be goes back, and one that can counts after Enter.
  const lines = tab.getByRole('spinbutton', { name: /^Not more changed lines than/ });
  await lines.fill('0');
  await lines.press('Enter');
  await expect(lines).toHaveValue('100');
  await lines.fill('50');
  await lines.press('Enter');
  await expect(came.locator('.prrow').filter({ hasText: colours })).toContainText('It changes 86 lines, and your rules allow 50.');

  // Somebody taken out makes a list of the user's own, which can go again.
  await tab.getByRole('button', { name: 'Take mila out' }).click();
  await expect(tab).toContainText('Your own list.');
  await expect(came.locator('.prrow').filter({ hasText: 'Explain the colours' })).toContainText('It is of somebody who is not in your list. “mila”');
  await tab.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Again those whom you approved' }).click();
  await expect(tab.getByRole('button', { name: 'Take mila out' })).toBeVisible();

  await page.reload();
  await expect(lines).toHaveValue('50');
});

test('after a start no button sends before what it sends is in view', async ({ garden }) => {
  const { page, view } = garden;
  // Whenever such a card has its button without the change and the answer that it sends, this is kept, also over a start.
  await page.addInitScript(() => {
    new MutationObserver(() => {
      for (const card of document.querySelectorAll('.watchcard')) {
        const button = card.querySelector('button.filled');
        const shown = card.textContent + [...card.querySelectorAll('textarea')].map(({ value }) => value).join();
        if (button && !(shown.includes('Done, with a test for it.') && shown.includes('warning.ts'))) sessionStorage.setItem('blind', `${sessionStorage.getItem('blind') ?? ''}${button.textContent}. `);
      }
    }).observe(document, { childList: true, subtree: true });
  });
  for (const [title, name, button] of [
    ['Close the windows when it rains', 'The agent is done, and waits for your yes', 'Push and answer 1 comment'],
    ['Water with the new sensor', 'Look at this before it is sent', 'Send it as it is'],
  ] as const) {
    await watch(garden, title);
    const card = view.getByRole('region', { name });
    await expect(card).toBeVisible();
    // Its chat is in no tab, so after the start only the card of it is here.
    await page.getByRole('tab', { selected: true }).press('Delete');
    await garden.openPull(title);
    await page.reload();
    await expect(card.getByRole('button', { name: button })).toBeVisible();
    await expect(card).toContainText('warning.ts');
    await expect(card).toContainText('Tests passed');
    if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/pulls sends ${button}.png` });
    await garden.openPull('Sort the plants by thirst'); // Away from the card, for the next one.
  }
  await page.reload();
  await garden.waits('Look at this before it is sent');
  expect(await page.evaluate(() => sessionStorage.getItem('blind'))).toBeNull();
});

test('"By itself" for one pull request needs a yes too, and the settings name it', async ({ garden }) => {
  const { page, view } = garden;
  await openAll(garden);
  await turnOn(garden);
  await garden.openPull('Faster plant names');
  const now = view.getByRole('region', { name: 'What the agent does here' });
  const chip = now.getByRole('button', { name: /^On this pull request/ });
  const byItself = async () => {
    await chip.press('Enter');
    await page.getByRole('menuitemradio', { name: 'By itself' }).press('Enter');
  };
  await byItself();
  const ask = now.getByRole('region', { name: 'Let agents push and answer on this one without asking?' });
  await expect(ask).toBeFocused();
  await expect(ask).toContainText('On pull request 43, an agent then pushes to its branch and answers comments as sam');
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(chip).toBeFocused();
  await expect(chip).toHaveText('Prepare, then ask me');
  await byItself();
  await expect(ask).toBeFocused();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/pulls one by itself.png` });
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Let them' }).click();
  await expect(chip).toHaveText('By itself');
  await openSettings(garden);
  const without = view.getByRole('region', { name: 'Without asking' });
  await expect(without).toContainText('What goes out as sam without asking');
  await expect(without).toContainText('Push and answer on pull request 43 in garden-planner, as you chose there');
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/pulls without asking.png` });
});

test('what others write comes in while it is read, and what is typed stays when the thread is solved', async ({ garden }) => {
  const { page, view } = garden;
  await garden.openPull('Water the beds');
  const plan = view.getByRole('group', { name: 'Comments on src/water/plan.ts:2' });
  const box = plan.getByRole('textbox', { name: 'Reply as sam' });
  await box.fill('Half a thought');
  writeFileSync(join(garden.home, 'github-replied'), '');
  await expect(view.getByText('Can it wait until seven?')).toBeVisible();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('Half a thought');
  await plan.getByRole('button', { name: 'Mark as solved' }).click();
  await expect(plan.getByRole('button', { name: 'Open it again' })).toBeVisible();
  await expect(box).toHaveValue('Half a thought');
  await page.reload();
  await expect(box).toHaveValue('Half a thought');
});

test('a new reply that is clicked twice goes once, also when its answer got lost', async ({ garden }) => {
  const { view } = garden;
  await garden.openPull('Water the beds');
  const plan = view.getByRole('group', { name: 'Comments on src/water/plan.ts:2' });
  const box = plan.getByRole('textbox', { name: 'Reply as sam' });
  await box.fill('Better than my first try, with a lost answer');
  await box.press('Meta+Enter');
  await plan.getByRole('button', { name: 'Send it as a new reply' }).evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect(plan).toContainText('Puffin does not know yet whether this was sent.');
  await plan.getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(box).toHaveValue('');
  await expect(plan.getByRole('article', { name: 'Reply by you' }).filter({ hasText: 'with a lost answer' })).toHaveCount(1);
});

test('who makes a project more careful is asked about the pull requests with a choice of their own', async ({ garden }) => {
  const { page, view } = garden;
  await openAll(garden);
  await turnOn(garden);
  await garden.openPull('Faster plant names');
  await view.getByRole('region', { name: 'What the agent does here' }).getByRole('button', { name: /^On this pull request/ }).press('Enter');
  await page.getByRole('menuitemradio', { name: 'By itself' }).press('Enter');
  const yes = async (name: string, button: string) => {
    const ask = view.getByRole('region', { name });
    await garden.asked(ask);
    await ask.getByRole('button', { name: button }).click();
    await expect(ask).toHaveCount(0);
  };
  await yes('Let agents push and answer on this one without asking?', 'Let them');
  await openSettings(garden);
  const own = view.getByRole('group', { name: 'Your own', exact: true });
  const without = view.getByRole('region', { name: 'Without asking' });
  const back = view.getByRole('region', { name: 'Change this to “Prepare, then ask me”?' });
  const byItself = async () => {
    await own.getByRole('button', { name: 'By itself' }).click();
    await yes('Let agents push and answer without asking?', 'Let them');
  };
  await byItself();
  await own.getByRole('button', { name: 'Prepare, then ask me' }).click();
  await expect(back).toContainText('Pull request 43 has “By itself” as its own choice.');
  const tick = back.getByRole('checkbox', { name: 'Change pull request 43 too' });
  await expect(tick).toBeChecked();
  await garden.asked(back);
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/approving take back.png` });
  await tick.uncheck();
  await back.getByRole('button', { name: 'Change it' }).click();
  await expect(own.getByRole('button', { name: 'Prepare, then ask me' })).toBeFocused();
  await expect(without).toContainText('Push and answer on pull request 43 in garden-planner, as you chose there');
  await byItself();
  await own.getByRole('button', { name: 'Prepare, then ask me' }).click();
  await garden.asked(back);
  await back.getByRole('button', { name: 'Change it' }).click();
  await expect(without).toContainText('Nothing goes out as sam without asking');
});

test('settings say that a project is not on GitHub, and do not show another one for it', async ({ garden }) => {
  const { page, view } = garden;
  await garden.answerFolderDialog('recipe-box');
  await garden.palette('open a folder');
  await openSettings(garden);
  const here = view.getByRole('region', { name: 'In recipe-box' });
  await expect(here).toContainText('This project is not on GitHub');
  await here.getByRole('button', { name: 'Project: recipe-box' }).press('Enter');
  await page.getByRole('menuitemradio', { name: 'garden-planner' }).press('Enter');
  await expect(view.getByRole('switch', { name: 'Let agents work on pull requests' })).toBeVisible();
});

test('of the rules a quick second click counts, and what is typed stays', async ({ garden }) => {
  const { page, view } = garden;
  await openSettings(garden);
  await view.getByRole('switch', { name: 'Let agents work on pull requests' }).click();
  await view.getByRole('button', { name: 'Rules and trial' }).click();
  const tab = view.getByRole('region', { name: 'What Puffin may approve' });
  const kind = (name: string) => tab.getByRole('button', { name, exact: true });
  const paths = tab.getByRole('textbox', { name: 'Never when it changes' });
  await paths.fill('billing/**, mig');
  await page.evaluate(() => {
    for (const name of ['Tests', 'Styles', 'Code', 'Code']) [...document.querySelectorAll<HTMLElement>('.rules .chip')].find(({ textContent }) => textContent === name)!.click();
    [...document.querySelectorAll<HTMLElement>('.rules button')].find(({ textContent }) => textContent.startsWith('Never approve this'))!.click();
  });
  await expect(tab.getByRole('region', { name: 'Pull request 26' })).toHaveCount(0);
  await expect(kind('Tests')).toHaveAttribute('aria-pressed', 'true');
  await expect(kind('Styles')).toHaveAttribute('aria-pressed', 'true');
  await expect(kind('Code')).toHaveAttribute('aria-pressed', 'false');
  await expect(paths).toHaveValue('docs/setup/**, billing/**, mig'); // Both the folder and what was typed.
});

test('what looks like a key goes only when the user means it', async ({ garden }) => {
  const { view } = garden;
  await garden.openPull('Water the beds');
  const plan = view.getByRole('group', { name: 'Comments on src/water/plan.ts:2' });
  await plan.getByRole('textbox', { name: 'Reply as sam' }).fill('Use password = "correct-horse-battery" there.');
  await plan.getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(plan).toContainText('There is something that looks like a key or a password in it. Nothing was sent.');
  await expect(plan).not.toContainText('Try again');
  await plan.getByRole('button', { name: 'Send it as it is' }).press('Enter');
  await expect(plan.getByRole('article', { name: 'Reply by you' }).last()).toContainText('correct-horse-battery');
});

test('all of it can be read, and nothing is cut off: light, dark and Ledger, both sizes', async ({ garden }) => {
  test.setTimeout(120_000);
  const { page } = garden;
  const shots = process.env.PUFFIN_SHOTS;
  await openAll(garden);
  if (shots) await page.screenshot({ path: `${shots}/pulls first time.png` });
  await turnOn(garden);
  await garden.openPull('Faster plant names');
  await garden.openPull('Read the forecast in parts');
  await openSettings(garden);
  await garden.view.getByRole('button', { name: 'Rules and trial' }).click();
  await garden.page.locator('#side').getByRole('button', { name: 'Pull requests' }).click();
  await garden.view.getByRole('button', { name: 'By itself' }).first().click();
  const cut = () => page.evaluate(() => [...document.querySelectorAll('#side .scroll, .content .scroll, .prrow, .choice, .pullnow, .sides, .score')].filter((one) => one.clientWidth && one.scrollWidth > one.clientWidth + 1).map((one) => one.className));
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
      await garden.size(width, height);
      await garden.eachTab(async (at) => {
        const name = `${theme} ${width} ${at}`;
        expect.soft((await weakText(page)).weak, name).toEqual([]);
        expect.soft(await cut(), name).toEqual([]);
        if (shots) await page.screenshot({ path: `${shots}/pulls ${name}.png` });
      });
    }
  }
});

test('what the agent has comments on is never said to be approved by the rules, and what is clean is', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await turnOn(garden);
  const now = view.getByRole('region', { name: 'What the agent does here' });
  await garden.openPull('Say thank you in the footer');
  await expect(now).toContainText('The agent read it and has no comments.');
  await expect(now).toContainText('By your rules Puffin would have approved this');
  await garden.openPull('Read the forecast in parts');
  await expect(now).toContainText('The agent read it and has 2 comments.');
  await expect(now).not.toContainText('would have approved');
});
