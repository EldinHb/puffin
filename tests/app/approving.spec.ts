import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';
import { openAll, openSettings, row, turnOn } from './pull-lists.ts';

// What Puffin approves and merges in the name of the user. GitHub is played here, and nothing is sent.

const OURS = 'Sort the plants by thirst'; // 36, and ready.
const CLEAN = 'Say thank you in the footer'; // 39 of mila, and the agent found nothing.
const OTHERS = 'Read the forecast in parts'; // 38 of noor.
const file = (garden: Puffin, name: string) => join(garden.home, name);
const settings = ({ view }: Puffin) => view.getByRole('region', { name: 'Settings' });
const choice = (garden: Puffin, name: string) => settings(garden).getByRole('group', { name });
const shoot = async (garden: Puffin, name: string) => {
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/approving ${name}.png` });
};
const both = async (garden: Puffin, name: string) => {
  for (const mode of ['dark', 'light']) {
    await garden.palette(`${mode} mode`);
    await shoot(garden, `${name} ${mode}`);
  }
};

async function start(garden: Puffin) {
  await openAll(garden);
  await turnOn(garden);
  await expect(row(garden, OURS)).toContainText('Ready to merge');
}

async function yes(garden: Puffin, title: string, button: string) {
  const ask = garden.view.getByRole('region', { name: title });
  await garden.asked(ask);
  await ask.getByRole('button', { name: button }).click();
  await expect(ask).toHaveCount(0);
}

const approveByItself = async (garden: Puffin) => {
  await choice(garden, 'Approve what is safe').getByRole('button', { name: 'By itself' }).click();
  await yes(garden, 'Approve without asking?', 'Approve by itself');
};

/** The page with what was done. */
async function done(garden: Puffin) {
  await garden.palette('inbox');
  await garden.page.locator('#side').getByRole('region', { name: 'For your information' }).getByRole('button').first().click();
  return garden.view.getByRole('region', { name: 'What was done' });
}

const mergeAsk = async (garden: Puffin) => {
  await openSettings(garden);
  await choice(garden, 'Merge your own').getByRole('button', { name: 'Ask me when it is ready' }).click();
  await expect(choice(garden, 'Merge your own').getByRole('button', { name: 'Ask me when it is ready' })).toHaveAttribute('aria-pressed', 'true');
};
const card = ({ view }: Puffin) => view.getByRole('region', { name: 'Approval' });

test('approving by itself is off until a yes that says as whom, by which rules, how many and what the trial did', async ({ garden }) => {
  const { page, view } = garden;
  await start(garden);
  await openSettings(garden);
  const approve = choice(garden, 'Approve what is safe');
  await expect(approve.getByRole('button', { name: 'Try it out first' })).toHaveAttribute('aria-pressed', 'true');
  await expect(choice(garden, 'Merge your own').getByRole('button', { name: 'Ask me when it is ready' })).toHaveAttribute('aria-pressed', 'true');

  await approve.getByRole('button', { name: 'By itself' }).press('Enter');
  const ask = view.getByRole('region', { name: 'Approve without asking?' });
  await expect(ask).toBeFocused();
  await expect(ask).toContainText('In garden-planner, Puffin then approves pull requests as sam when all your rules hold. Each approval is for exactly the commit that was read.');
  await expect(ask.getByRole('listitem')).toHaveText(['Not more than 100 changed lines', 'Only documentation, texts and translations', /^Only of .*mila.* and tom$/, 'Not more than 10 in a day']);
  await expect(ask).toContainText('In the trial these rules would have approved 5 of 10. You approved 3 of those too, and did not agree with 1.');
  await expect(ask).toContainText('This starts with the 1 that is open now.');
  await expect(ask).toContainText('Not tried on the real GitHub yet, only on a played one.');
  await ask.scrollIntoViewIfNeeded();
  await both(garden, 'yes');
  // A second Enter, or a click that was meant for something else, is no yes.
  await approve.getByRole('button', { name: 'By itself' }).focus();
  await ask.getByRole('button', { name: 'Cancel' }).press('Escape');
  await approve.getByRole('button', { name: 'By itself' }).click();
  await ask.getByRole('button', { name: 'Approve by itself' }).evaluate((button: HTMLElement) => button.click());
  await expect(ask).toBeVisible();
  await expect(approve.getByRole('button', { name: 'Try it out first' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(approve.getByRole('button', { name: 'Try it out first' })).toBeFocused();
  await expect(view).toContainText('Nothing goes out as sam without asking');

  await approveByItself(garden);
  const without = view.getByRole('region', { name: 'Without asking' });
  await expect(without).toContainText('Approve pull requests of others that meet your rules, in garden-planner');
  await openAll(garden);
  await view.getByRole('button', { name: /^Done today/ }).click();
  await expect(row(garden, CLEAN)).toContainText(/Approved by Puffin, \d\d:\d\d/);

  const page_ = await done(garden);
  await expect(page_).toContainText('Approved 1 pull request');
  await expect(page_.getByRole('listitem')).toHaveText(/garden-planner 39.*By itself · 39c0ffe · 39 lines, only texts and translations\. All checks passed on this commit/);
  await both(garden, 'done');
  // Everything can be held from there too.
  await page_.getByRole('button', { name: 'Pause pull requests' }).press('Enter');
  await expect(page_.getByRole('button', { name: 'Go on with pull requests' })).toBeFocused();
  await openSettings(garden);
  await expect(without).toContainText('Pull requests are paused now, so none of this goes out.');
  await without.getByRole('button', { name: 'Go on with pull requests' }).click();
  await expect(without).not.toContainText('paused now');
});

test('while paused nothing is approved or merged by itself, and after "Go on" it is', async ({ garden }) => {
  await start(garden);
  await garden.view.getByRole('button', { name: 'Pause pull requests' }).click();
  await openSettings(garden);
  await approveByItself(garden);
  await choice(garden, 'Merge your own').getByRole('button', { name: 'Merge by itself' }).click();
  const ask = garden.view.getByRole('region', { name: 'Merge without asking?' });
  await expect(ask).toContainText('Puffin cannot know whether that person looked themselves or let an agent approve. A merge can start a release, and cannot be taken back from here.');
  await yes(garden, 'Merge without asking?', 'Merge by itself');
  await expect(garden.view.getByRole('region', { name: 'Without asking' })).toContainText('Merge your own pull requests, once they are approved and all checks passed, in garden-planner');
  await openAll(garden);
  await expect(row(garden, CLEAN)).toContainText('The agent read it and has no comments');
  await expect(row(garden, OURS)).toContainText('Ready to merge');
  await row(garden, CLEAN).click();
  await expect(garden.view).toContainText('By your rules Puffin approves this');
  await expect(garden.view).toContainText('Pull requests are paused, so it waits.');
  await openAll(garden);
  await garden.view.getByRole('button', { name: 'Go on with pull requests' }).click();
  await garden.view.getByRole('button', { name: /^Done today/ }).click();
  await expect(row(garden, OURS)).toContainText(/Merged by Puffin, \d\d:\d\d/);
  await expect(row(garden, CLEAN)).toContainText(/Approved by Puffin, \d\d:\d\d/);
  await expect(await done(garden)).toContainText('Merged 1 pull request');

  // Off and on again is the same yes, so it says what goes out.
  await openSettings(garden);
  const works = settings(garden).getByRole('switch', { name: 'Let agents work on pull requests' });
  await works.click();
  await expect(settings(garden)).toContainText('You said yes to this before, so it goes out again without asking: approve and merge.');
  await openAll(garden);
  await expect(garden.view).toContainText('You said yes to this before, so it goes out again without asking: approve and merge.');
  await expect(garden.view).not.toContainText('Nothing is approved or merged by itself');
});

test('who turns reviews on again is told that approving by itself goes on with them', async ({ garden }) => {
  const { view } = garden;
  await start(garden);
  await openSettings(garden);
  const reviews = choice(garden, 'Reviews of others');
  const again = 'You said yes to this before, so it goes out again without asking: approve.';
  await reviews.getByRole('button', { name: 'Nothing' }).click();
  await expect(choice(garden, 'Approve what is safe')).toHaveCount(0);
  await expect(view).not.toContainText('You said yes to this before');
  await reviews.getByRole('button', { name: 'When my review is asked' }).click();
  await approveByItself(garden);
  await expect(view).not.toContainText('You said yes to this before');
  await reviews.getByRole('button', { name: 'Nothing' }).click();
  await expect(view).toContainText(again);
  await expect(view).toContainText('Nothing goes out as sam without asking');
  await shoot(garden, 'reviews off');
  await reviews.getByRole('button', { name: 'All of them' }).click();
  await expect(view).not.toContainText(again);
  await expect(view.getByRole('region', { name: 'Without asking' })).toContainText('Approve pull requests of others that meet your rules');
});

test('from the page with the rules it is turned on and off, and another rule goes back to the trial', async ({ garden }) => {
  const { view } = garden;
  await start(garden);
  await openSettings(garden);
  await settings(garden).getByRole('button', { name: 'Rules and trial' }).click();
  const rules = view.getByRole('region', { name: 'What Puffin may approve' });
  const turn = rules.getByRole('button', { name: 'Approve these by itself from now on' });
  await expect(turn).toHaveClass('tonal'); // One was not agreed with.
  await turn.press('Enter');
  const ask = view.getByRole('region', { name: 'Approve without asking?' });
  await ask.getByRole('button', { name: 'Cancel' }).press('Escape');
  await expect(turn).toBeFocused();
  await turn.press('Enter');
  await yes(garden, 'Approve without asking?', 'Approve by itself');
  await expect(rules).toContainText('garden-planner · Puffin approves by itself now');
  await expect(rules.getByRole('button', { name: 'Back to the trial' })).toBeFocused();
  await expect(rules).toContainText('When you change one, Puffin goes back to the trial until you turn it on again.');
  await both(garden, 'rules');

  await rules.getByRole('button', { name: 'Styles', exact: true }).press('Space');
  const back = rules.getByRole('region', { name: 'Puffin stopped approving' });
  await expect(back).toContainText('You changed the rules, so Puffin approves nothing by itself here until you turn it on again.');
  await expect(rules).toContainText('garden-planner · a trial: Puffin approves nothing yet');
  await back.getByRole('button', { name: 'Stay with the trial' }).press('Enter');
  await expect(back).toHaveCount(0);
  await expect(rules).toBeFocused();
});

test('when somebody does not agree with an approval it stops, and says why in the Inbox and at the pull request', async ({ garden }) => {
  const { view } = garden;
  await start(garden);
  await openSettings(garden);
  await approveByItself(garden);
  writeFileSync(file(garden, 'github-disagrees'), '');
  await garden.palette('inbox');
  const one = garden.waiting.locator('.inrow').filter({ hasText: 'Puffin stopped approving' });
  await expect(one).toContainText(`“${CLEAN}”`);
  await one.click();
  await expect(view.locator('.card.ask')).toContainText('Puffin approved this, and ravi asked for changes. It approves nothing here until you look.');
  await both(garden, 'stopped');
  await garden.openPull(CLEAN);
  const note = view.getByRole('region', { name: 'Puffin stopped approving' });
  await expect(note).toContainText('ravi asked for changes');
  await expect(note.getByRole('button', { name: /^Look at pull request/ })).toHaveCount(0);
  await garden.palette('inbox');
  await one.click();
  await garden.asked();
  await view.getByRole('button', { name: 'Stay with the trial' }).click();
  await expect(one).toHaveCount(0);
  await openSettings(garden);
  await expect(choice(garden, 'Approve what is safe').getByRole('button', { name: 'Try it out first' })).toHaveAttribute('aria-pressed', 'true');
});

for (const [is, words] of [
  ['dismissed', 'Puffin approved this, and ravi took that approval back. It approves nothing here until you look.'],
  ['not-read', 'Puffin approved this, and so much came into the default branch after it that it is not sure whether it was taken back. It approves nothing here until you look.'],
] as const)
  test(`it stops approving and says why: ${is}`, async ({ garden }) => {
    const { view } = garden;
    await start(garden);
    await openSettings(garden);
    await approveByItself(garden);
    await expect(settings(garden)).toContainText('0 approvals went out in the last day, of at most 10.');
    writeFileSync(file(garden, 'github-disagrees'), is);
    const note = view.getByRole('region', { name: 'Puffin stopped approving' });
    await expect(note).toContainText(words);
    await shoot(garden, `stopped settings ${is}`);
    await garden.openPull(CLEAN);
    await expect(note).toContainText(words);
    await garden.palette('inbox');
    await garden.waiting.locator('.inrow').filter({ hasText: 'Puffin stopped approving' }).click();
    await expect(view.locator('.card.ask')).toContainText(words);
    await both(garden, `stopped ${is}`);
    expect((await weakText(garden.page)).weak).toEqual([]);
  });

test('what changed after an approval comes first of its kind', async ({ garden }) => {
  await start(garden);
  await openSettings(garden);
  await approveByItself(garden);
  writeFileSync(file(garden, 'github-newer'), '');
  await openAll(garden);
  await expect(row(garden, CLEAN)).toContainText('Changed after Puffin approved it');
  await expect(garden.view.getByRole('region', { name: 'Waits for you' }).locator('.prrow b').nth(1)).toContainText(CLEAN);
  await row(garden, CLEAN).click();
  await expect(garden.view.getByRole('button', { name: 'Review it again' })).toBeVisible();
});

test('merging one of your own is there whatever Puffin does by itself, also with agents off, and nothing is stronger', async ({ garden }) => {
  const { view } = garden;
  const chat = view.getByRole('button', { name: 'Start a chat about this' });
  await garden.openPull(OURS);
  await expect(card(garden).getByRole('button', { name: 'Merge 36 into main as one commit' })).toBeVisible();
  await expect(chat).toHaveClass('tonal');
  await start(garden);
  await openSettings(garden);
  await choice(garden, 'Merge your own').getByRole('button', { name: 'Say nothing' }).click();
  await garden.openPull(OURS);
  await expect(card(garden)).toBeVisible();
  // It stands above what the agent does, and above every other button.
  const top = async (one: Locator) => (await one.boundingBox())!.y;
  expect(await top(card(garden))).toBeLessThan(await top(view.getByRole('region', { name: 'What the agent does here' })));
  // While Puffin would do it by itself, one click is enough to be asked.
  await openAll(garden);
  await view.getByRole('button', { name: 'Pause pull requests' }).click();
  await openSettings(garden);
  await choice(garden, 'Merge your own').getByRole('button', { name: 'Merge by itself' }).click();
  await yes(garden, 'Merge without asking?', 'Merge by itself');
  await garden.openPull(OURS);
  await expect(card(garden)).toBeVisible();
  // One that GitHub does not allow yet says why, and its chat is the first thing to do.
  await garden.openPull('A colour for each bed');
  await expect(view).toContainText('It cannot be merged yetChecks run now.');
  await expect(view.getByText('Checks run now.')).toHaveCount(1);
  await expect(view.getByRole('button', { name: /^Merge/ })).toHaveCount(0);
  await expect(chat).toHaveClass('filled');
});

test('what only Puffin would wait for can be gone over, after a second question that names it', async ({ garden }) => {
  const { page, view } = garden;
  writeFileSync(file(garden, 'github-open-comment'), '');
  await garden.openPull(OURS);
  const before = view.getByRole('region', { name: 'Before you merge pull request 36' });
  await expect(before).toContainText('GitHub allows it. But:A comment is still open.');
  await expect(card(garden)).toHaveCount(0);
  const anyway = before.getByRole('button', { name: 'Merge anyway' });
  // It is approved, so merging comes first.
  await expect(anyway).toHaveClass('filled');
  await expect(view.getByRole('button', { name: 'Start a chat about this' })).toHaveClass('tonal');
  await both(garden, 'in the way');

  // The first click asks. The second of a double one, and an Enter, say no yes to what came.
  await garden.asked(before);
  await anyway.click();
  const merge = card(garden).getByRole('button', { name: 'Merge 36 into main anyway' });
  await merge.evaluate((button: HTMLElement) => button.click());
  await garden.settled();
  await expect(card(garden).getByRole('heading')).toHaveText('A comment is still open. Merge into main anyway?');
  await expect(card(garden)).not.toContainText('No comment is open');
  await expect(card(garden).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await both(garden, 'anyway');
  await garden.asked(card(garden));
  await card(garden).getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(anyway).toBeFocused();
  await expect(view.locator('.facts')).not.toContainText('Merged');

  // Something else is in the way by the time of the yes: nothing goes.
  await garden.asked(before);
  await anyway.click();
  await garden.asked(card(garden));
  await merge.evaluate((button: HTMLElement) => ((window as unknown as { merge: HTMLElement }).merge = button));
  writeFileSync(file(garden, 'github-protected'), '');
  await page.evaluate(() => (window as unknown as { merge: HTMLElement }).merge.click());
  await expect(view.getByRole('region', { name: 'Pull request 36 cannot be merged yet' })).toContainText('The rules of the repository do not allow it yet.');
  // Nothing merges it now. Merging by itself, once the rules allow it, stays on offer.
  await expect(view.getByRole('button', { name: /^Merge(?! by itself)/ })).toHaveCount(0);
  rmSync(file(garden, 'github-protected'));

  await garden.asked(before);
  await anyway.click();
  await garden.asked(card(garden));
  await merge.click();
  await expect(view.locator('.facts')).toContainText('Merged');
});

test('approving is the strongest button only where the agent found nothing', async ({ garden }) => {
  const { view } = garden;
  await garden.openPull(CLEAN);
  await view.getByRole('button', { name: 'Review it with Fake agent' }).click();
  await expect(view.locator('.proposal')).toBeVisible();
  await garden.palette('inbox');
  await garden.waiting.locator('.inrow').filter({ hasText: CLEAN }).click();
  await expect(view.getByRole('button', { name: 'Approve as sam' })).toHaveClass('filled');
  await expect(view.getByRole('button', { name: 'Look at it' })).toHaveClass('text');
  await both(garden, 'clean review');
});

test('a merge is asked with the look of approvals, names what it does, and takes one meant click', async ({ garden }) => {
  const { page, view } = garden;
  await start(garden);
  await mergeAsk(garden);
  await garden.palette('inbox');
  const one = garden.waiting.locator('.inrow').filter({ hasText: OURS });
  await one.press('Enter');
  await expect(card(garden)).toBeVisible();
  await page.keyboard.press('Enter'); // On the card this decides nothing.
  await expect(card(garden).getByRole('heading')).toHaveText('Merge pull request 36 into main?');
  await expect(card(garden)).toContainText(`“${OURS}”, commit 36c0ffe`);
  await expect(card(garden).getByRole('listitem')).toHaveText(['noor, who can write there, approved exactly this commit', 'All checks passed on this commit', 'No comment is open']);
  await expect(card(garden)).toContainText('It goes out as sam, as one commit, the way this repository does it. The branch stays. It cannot be taken back from here.');
  const merge = card(garden).getByRole('button', { name: 'Merge 36 into main as one commit' });
  await both(garden, 'merge');
  await expect(merge).toBeVisible();

  // A click that came too early was meant for what stood there before.
  await garden.waiting.locator('.inrow').first().click();
  await one.click();
  await merge.evaluate((button: HTMLElement) => button.click());
  await garden.settled();
  await expect(one).toBeVisible();

  await garden.asked();
  await merge.click();
  await expect(one).toHaveCount(0);
  const page_ = await done(garden);
  await expect(page_.getByRole('listitem')).toHaveText(/garden-planner 36.*After your yes · 36c0ffe · noor approved exactly this commit/);
  await openAll(garden);
  await view.getByRole('button', { name: /^Done today/ }).click();
  await row(garden, OURS).click();
  await expect(view.locator('.facts')).toContainText('Merged');
  await expect(card(garden)).toHaveCount(0);
});

test('when GitHub does not allow the merge any more nothing goes, the reason is there, and no way around it', async ({ garden }) => {
  const { view } = garden;
  await start(garden);
  await mergeAsk(garden);
  await garden.openPull(OURS);
  await garden.asked(card(garden));
  // Between what is shown and the click something changed.
  await card(garden).getByRole('button', { name: /^Merge 36/ }).evaluate((button: HTMLElement) => {
    (window as unknown as { merge: HTMLElement }).merge = button;
  });
  writeFileSync(file(garden, 'github-protected'), '');
  await garden.page.evaluate(() => (window as unknown as { merge: HTMLElement }).merge.click());
  const blocked = view.getByRole('region', { name: 'Pull request 36 cannot be merged yet' });
  await expect(blocked).toContainText('The rules of the repository do not allow it yet.');
  await expect(blocked).toContainText('Puffin does not go around the rules of a repository.');
  await expect(blocked.getByRole('button')).toHaveText(['Not this one']);
  await expect(view.locator('.facts')).not.toContainText('Merged');
  await expect(view.getByRole('region', { name: 'What the agent does here' }).getByRole('status')).toHaveCount(0);
  await both(garden, 'blocked');
  await garden.palette('inbox');
  await expect(garden.waiting.locator('.inrow').filter({ hasText: OURS })).toContainText('Cannot be merged yet');
  await garden.waiting.locator('.inrow').filter({ hasText: OURS }).click();
  await expect(blocked).toContainText('The rules of the repository do not allow it yet.');
  await expect(blocked.getByRole('button')).toHaveText(['Not this one']);
  await garden.openPull(OURS);
  rmSync(file(garden, 'github-protected'));
  await expect(card(garden)).toBeVisible();
});

test('the yes to a merge is for the commit, the branch and the way that are shown, and for nothing that came after', async ({ garden }) => {
  const { page, view } = garden;
  await start(garden);
  await mergeAsk(garden);
  await garden.openPull(OURS);
  const yes = card(garden).getByRole('button', { name: /^Merge/ });
  await garden.asked(card(garden));
  const steps: [change: object, card: string, button: string][] = [
    [{ commit: '37c0ffee' }, 'commit 37c0ffe', 'Merge 36 into main as one commit'],
    [{ base: 'release' }, 'Merge pull request 36 into release?', 'Merge 36 into release as one commit'],
    [{ way: 'rebase' }, 'commit by commit', 'Merge 36 into release commit by commit'],
  ];
  let now = {};
  for (const [change, says, button] of steps) {
    const old = await yes.elementHandle();
    // Who clicks at the moment that something else stands there meant what stood there before.
    await page.evaluate(() => {
      const saysNow = () => document.querySelector('.content[data-focus] .merging .yes')?.textContent !== 'Merging…' && document.querySelector('.content[data-focus] .merging')?.textContent;
      const before = saysNow();
      const watcher = new MutationObserver(() => {
        if (!saysNow() || saysNow() === before) return;
        watcher.disconnect();
        document.querySelector<HTMLElement>('.content[data-focus] .merging .yes')!.click();
        document.body.dataset.early = 'clicked';
      });
      watcher.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    now = { ...now, ...change };
    writeFileSync(file(garden, 'github-moved'), JSON.stringify(now));
    // It changed on GitHub, and the window does not know that yet.
    await old.evaluate((element) => (element as HTMLElement).click());
    await expect(view).toContainText('Look at it again, it changed.');
    await expect(card(garden)).toContainText(says);
    await expect(yes).toHaveText(button);
    await expect(page.locator('body')).toHaveAttribute('data-early', 'clicked');
    await garden.asked(card(garden));
    await expect(view.locator('.facts')).not.toContainText('Merged');
    await page.evaluate(() => delete document.body.dataset.early);
  }
  await yes.click();
  await expect(view.locator('.facts')).toContainText('Merged');
  await expect((await done(garden)).getByRole('listitem')).toHaveText(/garden-planner 36.*37c0ffe/);
});

test('"Not this one" makes it quiet, and it can be merged after all', async ({ garden }) => {
  const { view } = garden;
  await start(garden);
  await mergeAsk(garden);
  await garden.openPull(OURS);
  await garden.asked(card(garden));
  await card(garden).getByRole('button', { name: 'Not this one' }).press('Enter');
  await expect(view).toContainText('You left this one. It is quiet until something changes in it.');
  await expect(view.getByRole('region', { name: 'Pull request 36' })).toBeFocused();
  await garden.palette('inbox');
  await expect(garden.waiting.locator('.inrow').filter({ hasText: OURS })).toHaveCount(0);
  await garden.openPull(OURS);
  await view.getByRole('button', { name: 'Merge it after all' }).press('Enter');
  await expect(card(garden).getByRole('button', { name: 'Not this one' })).toHaveCount(0);
  await garden.asked(card(garden));
  await card(garden).getByRole('button', { name: /^Merge 36/ }).click();
  await expect(view.locator('.facts')).toContainText('Merged');
});

/** An agent reviewed 38, and its card is open in the Inbox. */
async function reviewed(garden: Puffin) {
  const { view } = garden;
  await garden.openPull(OTHERS);
  await view.getByRole('button', { name: 'Review it with Fake agent' }).click();
  await expect(view.getByRole('region', { name: 'Review to look at' })).toBeVisible();
}
const openReview = async (garden: Puffin) => {
  await garden.palette('inbox');
  await garden.waiting.locator('.inrow').filter({ hasText: OTHERS }).click();
  const review = garden.view.getByRole('region', { name: 'Review to look at' });
  await expect(review).toBeVisible();
  return review;
};

test('a review is approved on its card only with the whole change on it, for that commit, and after a meant click', async ({ garden }) => {
  const { page, view } = garden;
  await reviewed(garden);
  const review = view.getByRole('region', { name: 'Review to look at' });
  await expect(review.getByRole('button', { name: 'Look at it' })).toBeVisible();
  await expect(review.getByRole('button', { name: /^Approve/ })).toHaveCount(0); // In the chat it only leads to its tab.
  // The button comes after the card. Who clicks at that moment meant what stood there before.
  await page.evaluate(() => {
    const watcher = new MutationObserver(() => {
      const yes = [...document.querySelectorAll<HTMLElement>('.inbox .proposal button')].find((one) => one.textContent.startsWith('Approve as'));
      if (!yes) return;
      watcher.disconnect();
      yes.click();
      document.body.dataset.early = 'clicked';
    });
    watcher.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  writeFileSync(file(garden, 'github-not-whole'), 'later');
  await openReview(garden);
  await garden.asked(review);
  await expect(review.getByRole('button')).toHaveText(['What it looked at', 'Put away', 'Look at it']);
  rmSync(file(garden, 'github-not-whole'));
  await expect(page.locator('body')).toHaveAttribute('data-early', 'clicked');
  const change = review.getByRole('region', { name: 'The whole change' });
  await expect(change).toContainText('5 lines changed in 2 files');
  await expect(change.getByRole('heading')).toHaveText(['src/forecast.ts', 'docs/forecast.mdNew file']);
  await expect(change.locator('.ln.removed')).toHaveText([/14.*await Promise\.all\(parts\.map\(read\)\);/, /31.*if \(!parts\.length\) return \[\];/]);
  await expect(change.locator('.ln.added')).toHaveText([/14.*for \(const part of parts\) await read\(part\);/, /1.*# The forecast/, /2.*It reads one part after the other\./]);
  await expect(change).toContainText('No line end after this line');
  await expect(view).toContainText('Approve goes out as sam, for commit 38c0ffe only. This is the whole change, so you can judge it here. What the agent wrote does not go with it.');
  await garden.asked(review);
  await both(garden, 'whole change');
  await garden.size(1100, 700);
  await shoot(garden, 'whole change 1100');
  expect((await weakText(page)).weak).toEqual([]);
  expect(await change.evaluate((top: Element) => [top, ...top.querySelectorAll('*')].filter((one) => one.scrollWidth > one.clientWidth + 1 && one.clientWidth > 0).map((one) => one.className))).toEqual([]);
  await garden.size(1440, 900);
  await expect(review.getByRole('button')).toHaveText(['What it looked at', 'Put away', 'Look at it', 'Approve as sam']);
  // The agent has comments, so the way to those is the strongest button.
  await expect(review.getByRole('button', { name: 'Look at it' })).toHaveClass('filled');
  await expect(review.getByRole('button', { name: 'Approve as sam' })).toHaveClass('tonal');
  await garden.asked(review);
  await review.getByRole('button', { name: 'Approve as sam' }).click();
  await expect(garden.waiting.locator('.inrow').filter({ hasText: OTHERS })).toHaveCount(0);
  await garden.category('Projects and chats').click();
  await page.locator('[data-chat]').filter({ hasText: 'Review pull request 38' }).click();
  await expect(view).toContainText('You posted a review of pull request 38.'); // And no comment went with it.
});

test('when it changed meanwhile nothing is approved, and the card says so and waits', async ({ garden }) => {
  const { page, view } = garden;
  const refused = 'This changed while you looked, so nothing was approved. The agent looks again.';
  await reviewed(garden);
  writeFileSync(file(garden, 'github-changed'), '');
  const review = await openReview(garden);
  const approve = review.getByRole('button', { name: 'Approve as sam' });
  const waits = async () => {
    await expect(review.getByRole('alert')).toHaveText(new RegExp(refused));
    await expect(review.getByRole('button')).toHaveText(['What it looked at', 'Put away', 'Look at it']);
    // What was read is not what is there, so it is not shown as that.
    await expect(review.getByRole('region', { name: 'The whole change' })).toHaveCount(0);
    await expect(view).not.toContainText('so you can judge it here');
    await expect(garden.waiting.locator('.inrow').filter({ hasText: OTHERS })).toHaveCount(1);
  };
  await expect(approve).toBeVisible();
  await garden.asked(review);
  await approve.press('Enter');
  await waits();
  expect(await page.evaluate(() => document.activeElement?.closest('.inbox') !== null && document.activeElement?.tagName !== 'BUTTON')).toBe(true);
  await page.keyboard.press('Enter'); // A second one does nothing.
  await waits();
  await both(garden, 'changed');
  expect((await weakText(page)).weak).toEqual([]);
  await page.reload();
  await expect(view).toBeVisible();
  await openReview(garden);
  await waits();

  // Its tab does not approve it either, and comments can still go.
  await garden.asked(review);
  await review.getByRole('button', { name: 'Look at it' }).click();
  await expect(view.getByRole('alert')).toContainText(refused);
  await view.getByRole('group', { name: 'What the review says' }).getByRole('button', { name: 'Approve' }).click();
  await expect(view.getByRole('button', { name: /^Approve as sam/ })).toHaveAttribute('aria-disabled', 'true');
  await view.getByRole('group', { name: 'What the review says' }).getByRole('button', { name: 'Only comment' }).click();
  await expect(view.getByRole('button', { name: /^Post 2 comments as/ })).not.toHaveAttribute('aria-disabled', 'true');
});

test('without the whole change, or with words of the user in its tab, there is no Approve on the card', async ({ garden }) => {
  const { page, view } = garden;
  const again = async () => {
    await page.reload();
    await expect(view).toBeVisible(); // No key counts before that.
  };
  await reviewed(garden);
  for (const [not, says] of [['too-long', 'It is too long to show here.'], ['hidden', 'It has something that you would not see here'], ['moved', 'It changed after the agent read it.']] as const) {
    writeFileSync(file(garden, 'github-not-whole'), not);
    await again();
    const review = await openReview(garden);
    await expect(view).toContainText(`You cannot approve it on this card. ${says}`);
    await expect(review.getByRole('button')).toHaveText(['What it looked at', 'Put away', 'Look at it']);
    await expect(review.getByRole('region', { name: 'The whole change' })).toHaveCount(0);
  }
  await shoot(garden, 'not whole');
  rmSync(file(garden, 'github-not-whole'));
  await again();
  const review = await openReview(garden);
  await expect(review.getByRole('button', { name: 'Approve as sam' })).toBeVisible();
  await garden.asked(review);
  await review.getByRole('button', { name: 'Look at it' }).click();
  await view.getByRole('textbox', { name: 'What to say on src/forecast.ts:31' }).fill('An empty forecast fails without this.');
  await openReview(garden);
  await expect(view).toContainText('You began to change this review, so it goes out from its own tab.');
  await expect(review.getByRole('button')).toHaveText(['What it looked at', 'Put away', 'Look at it']);
});

test('all of it can be read and nothing is cut off: light, dark and Ledger, both sizes', async ({ garden }) => {
  test.setTimeout(120_000);
  const { page } = garden;
  await start(garden);
  await mergeAsk(garden);
  await garden.openPull(OURS);
  await openSettings(garden);
  await settings(garden).getByRole('button', { name: 'Rules and trial' }).click();
  await garden.view.getByRole('button', { name: 'Approve these by itself from now on' }).click();
  await garden.page.locator('#side').getByRole('button', { name: 'Pull requests' }).click();
  await choice(garden, 'Merge your own').getByRole('button', { name: 'Merge by itself' }).click();
  await garden.view.getByRole('region', { name: 'Merge without asking?' }).scrollIntoViewIfNeeded();
  const cut = () => page.evaluate(() => [...document.querySelectorAll('.content .scroll, .choice, .pullnow, .fullask, .approval, .approval button')].filter((one) => one.clientWidth && one.scrollWidth > one.clientWidth + 1).map((one) => one.className));
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
      await garden.size(width, height);
      await garden.eachTab(async (at) => {
        const name = `${theme} ${width} ${at}`;
        expect.soft((await weakText(page)).weak, name).toEqual([]);
        expect.soft(await cut(), name).toEqual([]);
        await shoot(garden, name);
      });
    }
  }
});
