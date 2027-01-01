import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Issues and pull requests. GitHub is played here, and nothing is sent.

const side = (garden: Puffin) => garden.page.locator('#side');
const list = (garden: Puffin, name: string) => side(garden).getByRole('region', { name, exact: true });
const box = (garden: Puffin) => garden.view.getByRole('textbox', { name: 'Message' });
const fold = (garden: Puffin, name: string) => list(garden, name).getByRole('button', { name, exact: true });

async function openList(garden: Puffin, name: string) {
  const git = garden.page.locator('#rail').getByRole('button', { name: 'Git', exact: true });
  if ((await git.getAttribute('aria-expanded')) !== 'true') await git.click();
  if ((await fold(garden, name).getAttribute('aria-expanded')) !== 'true') await fold(garden, name).click();
}

const paste = (page: Page, text: string) =>
  page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    if (document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))) document.execCommand('insertText', false, text);
  }, text);

test('an issue is found, read, and given to an agent apart from the words of the user', async ({ garden }) => {
  const { page } = garden;
  await openList(garden, 'Issues');
  const issues = list(garden, 'Issues');
  await expect(issues.locator('.item')).toHaveCount(2);
  await issues.getByRole('searchbox', { name: 'Find an issue' }).fill('frost');
  await expect(issues.locator('.item')).toHaveCount(1);
  await issues.locator('.item').press('Enter');
  await expect(garden.tab('Issue 12')).toBeVisible();
  await expect(garden.view).toContainText('Issue 12 of noor');
  await expect(garden.view).toContainText('In garden/greenhouse');
  await expect(garden.view).toContainText('In Tokyo the warning is a day late.');

  await garden.view.getByRole('button', { name: 'Start a chat about this' }).click();
  await expect(box(garden)).toBeFocused();
  await expect(box(garden)).toHaveValue('Solve this issue.');
  await expect(garden.view.locator('.about')).toContainText('Issue 12: The frost warning shows the wrong day');

  // It is there after a restart, and goes along with the message.
  await page.reload();
  await expect(garden.view.locator('.about')).toContainText('Issue 12');
  await box(garden).press('Enter');
  const said = garden.view.locator('.msg.user');
  await expect(said.locator('.bubble')).toHaveText('Solve this issue.');
  await said.getByRole('button', { name: /^Issue 12: / }).click();
  await expect(garden.view).toContainText('In Tokyo the warning is a day late.');

  // The next chat is about nothing yet.
  await garden.newChat();
  await expect(garden.view.locator('.about')).toHaveCount(0);
});

test('a pasted link becomes the issue, and can be left out', async ({ garden }) => {
  const { page } = garden;
  await garden.newChat();
  await box(garden).fill('Fix ');
  await paste(page, 'https://example.com/garden/greenhouse/issues/9');
  await expect(garden.view.locator('.about')).toContainText('Issue 9: Show the lowest temperature');
  await expect(box(garden)).toHaveValue('Fix ');
  await garden.view.getByRole('button', { name: 'Leave out issue 9' }).click();
  await expect(garden.view.locator('.about')).toHaveCount(0);
  await expect(box(garden)).toBeFocused();
  // Any other text is only text.
  await paste(page, 'https://example.com/garden');
  await expect(box(garden)).toHaveValue('Fix https://example.com/garden');

  // And in the palette it opens.
  await page.keyboard.press('Meta+K');
  await page.getByRole('combobox').fill('https://example.com/garden/greenhouse/pull/41');
  await expect(page.getByRole('option').first()).toContainText('Use the time zone of the garden');
  await page.keyboard.press('Enter');
  await expect(garden.tab('Pull request 41')).toBeVisible(); // Its title is of someone else.
});

test('a pull request says how it stands', async ({ garden }) => {
  await openList(garden, 'Issues');
  await list(garden, 'Issues').locator('.item').first().click();
  await garden.openPull('Use the time zone');
  const drawn = (name: string) => garden.page.locator(name).first().getAttribute('d');
  expect(await drawn('.tab[aria-selected=true] .ic path')).not.toBe(await drawn('.tab[aria-selected=false] .ic path'));
  await expect(garden.view.locator('.facts')).toContainText('work-41 into main');
  await expect(garden.view.locator('.facts')).toContainText('Changes are asked');
  await expect(garden.view.getByRole('article', { name: 'Comment by noor' })).toContainText('Please add a test with a garden in Tokyo.');
});

test('who opened it stands in the lists and on the page, also when it is in no list', async ({ garden }) => {
  await openList(garden, 'Issues');
  const row = (name: string, title: string) => list(garden, name).locator('.item').filter({ hasText: title });
  await expect(row('Issues', 'frost warning').locator('.t small')).toHaveText('By noor · bug');
  await row('Issues', 'frost warning').click();
  await expect(garden.view.getByText(/^Opened by noor · /)).toBeVisible();
  await garden.openPull('Water the beds');
  await expect(garden.view.getByRole('heading', { name: 'Your pull request 45' })).toBeVisible();
  await expect(garden.view.getByText(/^Opened by you · /)).toBeVisible();
  // Without the lists it is still there.
  await fold(garden, 'Issues').click();
  await garden.page.reload();
  await expect(garden.view.getByText(/^Opened by you · /)).toBeVisible();
});

const thread = (garden: Puffin, about: string) => garden.view.getByRole('group', { name: `Comments on ${about}` });

test('a comment and its replies are one thread, a solved one is a line that opens, and what is not there is said', async ({ garden }) => {
  await garden.openPull('Water the beds');
  const plan = thread(garden, 'src/water/plan.ts:2');
  await expect(plan.getByRole('article')).toHaveCount(3);
  await expect(plan.getByRole('article').first()).toHaveAccessibleName('Comment by noor');
  await expect(plan.getByRole('article', { name: 'Reply by you' })).toContainText('Is an hour before enough?');
  await expect(plan.getByRole('article', { name: 'Reply by kim' })).toContainText('An hour is fine');
  await expect(plan.getByText('src/water/plan.ts:2')).toHaveCount(1);
  const [first, reply] = await Promise.all([0, 1].map(async (at) => (await plan.getByRole('article').nth(at).boundingBox())!));
  expect(reply!.x).toBeGreaterThan(first!.x + 10);

  const solved = thread(garden, 'src/water/beds.ts:2');
  const line = solved.getByRole('button', { name: 'Solved, 4 comments, src/water/beds.ts:2' });
  await expect(line).toHaveAttribute('aria-expanded', 'false');
  await expect(solved.getByRole('article')).toHaveCount(0);
  await line.press('Enter');
  await expect(line).toBeFocused();
  await expect(solved.getByRole('article')).toHaveCount(4);
  await expect(solved.getByRole('article', { name: 'Reply by renovate (bot)' })).toBeVisible();

  await expect(thread(garden, 'src/water/pump.ts:2')).toContainText('12 comments of this thread are not shown. Open on GitHub');
  await expect(garden.view).toContainText('Older ones are not shown: 3 threads on code. Open on GitHub');
  // In the order of time, also the one that is not on code.
  expect(await garden.view.getByRole('article', { name: /^Comment by/ }).evaluateAll((all) => all.map((one) => one.querySelector('p:not(.dim)')!.textContent.slice(0, 9)))).toEqual(['Does this', 'The name ', 'Good idea', 'How long ']);
});

test('a new reply does not move what is being read', async ({ garden }) => {
  await garden.size(1100, 500);
  await garden.openPull('Read the forecast');
  await garden.openPull('Water the beds');
  await garden.view.getByRole('button', { name: /^Solved/ }).click();
  const read = garden.view.getByRole('article', { name: 'Reply by kim' }).last();
  await read.scrollIntoViewIfNeeded();
  await garden.settled();
  const top = async () => (await read.boundingBox())!.y;
  const before = await top();
  // It looks again when the user comes back to it.
  await garden.tab('Pull request 38').click();
  writeFileSync(join(garden.home, 'github-replied'), '');
  await garden.tab('Pull request 45').click();
  const late = garden.view.getByText('Can it wait until seven?');
  await expect(late).toHaveCount(1);
  await garden.settled();
  await expect(late).not.toBeInViewport(); // It came above.
  expect(Math.abs((await top()) - before)).toBeLessThan(2);
});

test('without a login one line says what to do, and git goes on', async ({ garden }) => {
  writeFileSync(join(garden.home, 'github-signed-out'), '');
  await garden.page.locator('#rail').getByRole('button', { name: 'Git', exact: true }).click();
  const why = list(garden, 'GitHub');
  await expect(why).toContainText('You are not signed in to GitHub. Run gh auth login in a terminal.');
  await expect(list(garden, 'Issues')).toHaveCount(0);
  writeFileSync(join(garden.home, 'github-no-gh'), '');
  await expect(why).toContainText('GitHub’s program gh is not on this computer. Install it, for example with brew install gh');
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, theme).toEqual([]);
  }
  // A project that is not on GitHub hears nothing about it.
  writeFileSync(join(garden.home, 'not-on-github'), '');
  await expect(why).toHaveCount(0);
  rmSync(join(garden.home, 'not-on-github'));
  rmSync(join(garden.home, 'github-no-gh'));
  await expect(why).toContainText('You are not signed in');
  await expect(side(garden)).toContainText('Your changes');
  await garden.newChat();
  await box(garden).fill('See ');
  await paste(garden.page, 'https://example.com/garden/greenhouse/issues/9');
  await expect(box(garden)).toHaveValue('See https://example.com/garden/greenhouse/issues/9');
  rmSync(join(garden.home, 'github-signed-out'));
  await expect(list(garden, 'Issues')).toBeVisible(); // By itself.
  await expect(why).toHaveCount(0);
});

const card = (garden: Puffin) => garden.view.locator('.proposal');

const branchBox = (garden: Puffin) => garden.view.getByRole('textbox', { name: 'New branch' });
const selected = (garden: Puffin) => branchBox(garden).evaluate((box: HTMLInputElement) => box.value.slice(box.selectionStart!, box.selectionEnd!));

/** The first Accept of a chat goes into a new branch. */
async function startNewBranch(garden: Puffin, name?: string) {
  await expect(branchBox(garden)).toHaveValue(/./);
  if (name) await branchBox(garden).fill(name);
  await branchBox(garden).press('Enter');
}

async function acceptInNewBranch(garden: Puffin, name?: string) {
  await startNewBranch(garden, name);
  await expect(garden.view.locator('.accepted')).toContainText('Your own branch and files are as they were.');
}

test('a message that waits for the answers of a round says why, and Go on lets it go', async ({ garden }) => {
  const { view } = garden;
  await garden.say('A job that is held back');
  await acceptInNewBranch(garden, 'frost');
  await garden.ask('callPlugin', { pluginId: 'git', name: 'pausePulls', params: { isPaused: true } });
  await view.getByRole('button', { name: 'Make a pull request' }).click();
  await card(garden).getByRole('button', { name: 'Look at it' }).click();
  await view.getByRole('button', { name: 'Open pull request' }).click();
  await garden.tab('A job that is held back').click();
  await expect(view).toContainText('Round 1: Pushing and answering');
  await garden.send('Hello meanwhile');
  const waiting = view.getByRole('list', { name: 'Messages that wait' });
  await expect(waiting).toContainText('Waits until the answers of this round are on GitHub. Pull requests are paused.');
  await expect(waiting.getByRole('button', { name: 'Send now' })).toHaveCount(0);
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/pulls held message.png` });
  await waiting.getByRole('button', { name: 'Go on with all pull requests' }).press('Enter');
  await expect(waiting).toHaveCount(0);
  await expect(view.locator('.bubble').last()).toHaveText('Hello meanwhile');
});

test('work goes to a new branch and becomes a pull request, in the words of the user', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job for the frost warning');
  await acceptInNewBranch(garden, 'frost');
  await expect(garden.view.locator('.accepted')).toContainText('Accepted into the new branch frost');

  await garden.view.getByRole('button', { name: 'Make a pull request' }).click();
  await expect(card(garden)).toContainText('Use the time zone of the garden');
  await expect(card(garden)).toContainText('garden/greenhouse, frost into main');
  await expect(garden.view.getByRole('button', { name: 'Make a pull request' })).toHaveCount(0);
  await card(garden).getByRole('button', { name: 'Look at it' }).click();
  await expect(garden.view).toContainText('Nothing is sent yet. It goes to garden/greenhouse as sam.');
  const title = garden.view.getByRole('textbox', { name: 'Title' });
  await title.fill('');
  await garden.view.getByRole('button', { name: 'Open pull request' }).click();
  await expect(garden.view).toContainText('A pull request needs a title.');
  await title.fill('The day of the garden');
  await garden.view.getByRole('switch', { name: 'Open it as a draft, for garden/greenhouse' }).click();

  // What was written stays, also after a restart.
  await page.reload();
  await expect(garden.view.getByRole('textbox', { name: 'Title' })).toHaveValue('The day of the garden');
  await garden.view.getByRole('button', { name: 'Open pull request' }).press('Enter');
  const said = garden.view.getByText('The pull request is open');
  await expect(said).toBeVisible();
  expect((await said.boundingBox())!.height).toBeLessThan(32); // The sign stands in the line.
  await expect(garden.view.getByRole('button', { name: 'Pull request 50: The day of the garden' })).toBeVisible();
  await expect(garden.tab('Pull request 50')).toHaveAttribute('aria-selected', 'true');
  await expect(garden.tab('Pull request to open')).toHaveCount(0);
  await expect(garden.view.getByRole('region', { name: 'Pull request 50', exact: true })).toBeVisible();
  await page.reload();
  await expect(garden.tab('Pull request 50')).toBeVisible();
});

const main = (garden: Puffin) => garden.view.locator('.result .row.end .filled');
const shoot = async (garden: Puffin, name: string) => {
  if (!process.env.PUFFIN_SHOTS) return;
  await garden.settled();
  await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branch ${name}.png` });
};
const more = (garden: Puffin) => garden.view.getByRole('button', { name: 'Another way to accept' });
const choose = (garden: Puffin, name: RegExp) => garden.page.getByRole('menuitem', { name }).click();

test('the first Accept goes into a new branch with the name of the agent, and what the user typed stays', async ({ garden }) => {
  const { page, view } = garden;
  await garden.say('A job. Call the branch fix/frost');
  await expect(view.getByText('These changes are in a copy. Your project only changes when you accept them.')).toHaveCount(1);
  await expect(branchBox(garden)).toHaveValue('fix/frost-2'); // There is a fix/frost already.
  await expect(main(garden)).toHaveText('Accept into a new branch');
  await expect(view.locator('.result').getByRole('button', { name: 'Accept into main' })).toBeVisible();
  await expect(view.getByRole('textbox', { name: 'Message' })).toBeFocused(); // The card takes no focus.
  await shoot(garden, 'first accept');
  expect((await weakText(page)).weak).toEqual([]);
  // A newer suggestion comes in place of the older one, and not of what the user typed.
  await garden.say('More. Call the branch feature');
  await expect(branchBox(garden)).toHaveValue('feature-2');
  await view.getByRole('button', { name: 'Throw away' }).focus();
  await page.keyboard.press('Shift+Tab');
  expect(await selected(garden)).toBe('feature-2');
  await page.keyboard.type('mine');
  await expect(branchBox(garden)).toHaveValue('mine');
  await garden.say('Again. Call the branch fix/other');
  await expect(branchBox(garden)).toHaveValue('mine');
  await page.reload();
  await expect(branchBox(garden)).toHaveValue('mine');
  await main(garden).click();
  await expect(view.locator('.accepted')).toContainText('Accepted into the new branch mine');
});

test('later work goes on in the branch of the chat, and another new one says whether it has those commits', async ({ garden }) => {
  const { page, view } = garden;
  await garden.say('A job for the frost warning');
  await acceptInNewBranch(garden, 'fix/one');
  await garden.say('More. Call the branch fix/two');
  await expect(main(garden)).toHaveText('Accept into fix/one');
  await expect(view.locator('.result').getByRole('button', { name: 'Accept into main' })).toHaveCount(0);
  await more(garden).click();
  await shoot(garden, 'menu');
  await choose(garden, /^Another new branch/);
  await expect(page.getByRole('menuitem')).toHaveText([/Separate, from main.*Without the commits of fix\/one/, /Builds on fix\/one/]);
  await shoot(garden, 'which');
  await choose(garden, /^Builds on fix\/one/);
  await expect(branchBox(garden)).toBeFocused();
  expect(await selected(garden)).toBe('fix/two');
  await expect(view.getByText('It has the commits of fix/one too.')).toBeVisible();
  await shoot(garden, 'builds on');
  await page.keyboard.press('Escape');
  await expect(more(garden)).toBeFocused();
  // Without those commits: first the result is shown there.
  await more(garden).click();
  await choose(garden, /^Another new branch/);
  await choose(garden, /^Separate, from main/);
  await expect(main(garden)).toHaveText('Accept into a new branch');
  await expect(branchBox(garden)).toHaveValue('fix/two');
  await expect(view.getByText('It has the commits of')).toHaveCount(0);
  await garden.asked(view.locator('.result'));
  await main(garden).click();
  await expect(view.locator('.accepted').last()).toContainText('Accepted into the new branch fix/two');
  // And back on the first one.
  await garden.say('And more');
  await expect(main(garden)).toHaveText('Accept into fix/two');
  await more(garden).click();
  await choose(garden, /^Put it on fix\/one/);
  await expect(main(garden)).toHaveText('Accept into fix/one');
  await garden.asked(view.locator('.result'));
  await main(garden).click();
  await expect(view.locator('.accepted').last()).toContainText('Accepted into fix/one');
});

test('work that needs the commits of its branch cannot be separate, and can go into a new branch on top', async ({ garden }) => {
  const { view } = garden;
  await garden.say('A job that builds on the first');
  await acceptInNewBranch(garden, 'fix/one');
  await garden.say('More. Call the branch fix/two');
  await more(garden).click();
  await choose(garden, /^Another new branch/);
  await choose(garden, /^Separate, from main/);
  await expect(view.getByText('This work needs the commits of fix/one, so it cannot be separate. Nothing changed.')).toBeVisible();
  await shoot(garden, 'needs');
  await expect(main(garden)).toHaveText('Build on fix/one');
  await garden.asked(view.locator('.result'));
  await main(garden).click();
  await expect(branchBox(garden)).toBeFocused(); // One click only asks for the name.
  await expect(main(garden)).toHaveText('Accept into a new branch');
  await garden.page.waitForTimeout(500);
  await expect(view.locator('.accepted')).toHaveCount(1);
  await main(garden).click();
  await expect(view.locator('.accepted').last()).toContainText('Accepted into the new branch fix/two');
});

test('when the pull request of its branch is merged, the work goes on from main', async ({ garden }) => {
  await garden.say('A job with a merged pull');
  await acceptInNewBranch(garden, 'fix/one');
  await openPull(garden);
  await garden.say('More. Call the branch fix/two');
  // The message started a new branch by itself, before the agent got it.
  await shoot(garden, 'merged');
  await expect(main(garden)).toHaveText('Accept into a new branch');
  await expect(branchBox(garden)).toHaveValue('fix/two');
});

test('a name that another chat takes makes room for a free one, not under a click, and not when the user typed it', async ({ garden }) => {
  const { page, view } = garden;
  const chat = (name: string) => page.locator('#side [data-chat]').filter({ hasText: name });
  await garden.say('A job, the first. Call the branch fix/same');
  await expect(branchBox(garden)).toHaveValue('fix/same');
  await garden.newChat();
  await garden.say('A job, the typed one. Call the branch fix/same');
  await branchBox(garden).fill('');
  await branchBox(garden).fill('fix/same');
  await garden.newChat();
  await garden.say('A job, the last. Call the branch fix/same');
  await expect(branchBox(garden)).toHaveValue('fix/same');

  // It is accepted elsewhere while the first one is in view, and the click comes just when the name changes.
  await chat('the first').click();
  await expect(branchBox(garden)).toHaveValue('fix/same');
  await branchBox(garden).focus();
  const clicked = page.evaluate(
    () =>
      new Promise<void>((done) => {
        const box = document.querySelector<HTMLInputElement>('.content[data-focus] .branchform input')!;
        const look = () => {
          if (box.value === 'fix/same') return void requestAnimationFrame(look);
          box.form!.querySelector<HTMLButtonElement>('.mainway button')!.click();
          done();
        };
        look();
      }),
  );
  const other = page.locator('.content', { hasText: 'A job, the last' });
  await other.locator('.mainway button').first().evaluate((one: HTMLElement) => one.click()); // Its tab is behind this one.
  await expect(other.locator('.accepted')).toContainText('Accepted into the new branch fix/same');
  await clicked;
  await expect(branchBox(garden)).toHaveValue('fix/same-2');
  expect(await selected(garden)).toBe('fix/same-2'); // As when the user came in: typing replaces it.
  await garden.asked(view.locator('.result'));
  await expect(view.locator('.accepted')).toHaveCount(0);
  await shoot(garden, 'taken meanwhile');
  await main(garden).click();
  await expect(view.locator('.accepted')).toContainText('Accepted into the new branch fix/same-2');

  await chat('the typed one').click();
  await expect(branchBox(garden)).toHaveValue('fix/same');
});

test('a click that was meant for the button before does nothing when the main button changed', async ({ garden }) => {
  await garden.say('A job with a branch gone');
  await acceptInNewBranch(garden, 'fix/one');
  await garden.say('More. Call the branch fix/two');
  await expect(main(garden)).toHaveText('Choose a new branch');
  await main(garden).click();
  // The next button stands in the same place at once, and is pressed as soon as it works.
  const pressed = garden.page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const look = () => {
          const button = document.querySelector<HTMLElement>('.result .row.end .filled');
          if (button?.textContent !== 'Accept into a new branch' || button.hasAttribute('aria-disabled')) return;
          watcher.disconnect();
          let isHeard = false;
          button.addEventListener('click', () => (isHeard = true), { once: true });
          button.click();
          resolve(isHeard);
        };
        const watcher = new MutationObserver(look);
        watcher.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      }),
  );
  await choose(garden, /^Separate, from main/);
  expect(await pressed).toBe(false); // Pressed, and held back.
  await expect(main(garden)).toHaveText('Accept into a new branch');
  await garden.page.waitForTimeout(300);
  await expect(garden.view.locator('.accepted')).toHaveCount(1);
  // The same press counts once the user can have read it.
  await garden.asked(garden.view.locator('.result'));
  await main(garden).click();
  await expect(garden.view.locator('.accepted')).toHaveCount(2);
});

/** From the newest Accept. */
async function openPull(garden: Puffin) {
  const { page, view } = garden;
  await view.getByRole('button', { name: 'Make a pull request' }).click();
  await card(garden).getByRole('button', { name: 'Look at it' }).click();
  await view.getByRole('button', { name: 'Open pull request' }).press('Enter');
  await expect(view.getByText('The pull request is open')).toBeVisible();
  await page.locator('#side .item').first().click();
}

for (const isRefused of [false, true]) {
  test(`what is accepted into the branch of a pull request is pushed there after a yes${isRefused ? ', and a refusal stays on the card' : ''}`, async ({ garden }) => {
    const { page, view } = garden;
    await garden.say('A job');
    // The played repository goes by the title. In a message, this word lets the agent ask something.
    await page.locator('#side .item').first().press('F2');
    await page.getByRole('textbox', { name: 'Title of this chat' }).fill(`A job to push${isRefused ? ', push refused' : ''}`);
    await page.keyboard.press('Enter');
    await acceptInNewBranch(garden, 'fix/one');
    await openPull(garden);
    await garden.say('More');
    await expect(view.getByText('fix/one belongs to pull request 50.')).toBeVisible();
    await main(garden).click();
    const push = view.getByRole('button', { name: 'Push it to pull request 50' });
    await expect(view.getByText('Nothing is on GitHub yet: pull request 50 does not have this.')).toBeVisible();
    await shoot(garden, 'to push');
    await push.click();
    const asked = page.getByRole('dialog', { name: 'Push 1 commit to pull request 50?' });
    await expect(asked.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(asked.getByRole('listitem')).toHaveCount(1);
    await shoot(garden, 'push asks');
    await page.keyboard.press('Escape');
    await expect(asked).toHaveCount(0);
    await push.click();
    await asked.getByRole('button', { name: 'Push', exact: true }).click();
    if (isRefused) {
      await expect(view.getByText('Somebody pushed to pull request 50 since. Nothing was sent.')).toBeVisible();
      await expect(push).toHaveCount(0);
      await expect(view.getByText('Nothing is on GitHub yet')).toHaveCount(0); // The branch went apart, and why it was refused is still there.
      await expect(view.getByText('Somebody pushed to pull request 50 since.')).toBeVisible();
    } else await expect(view.getByText('Pushed to pull request 50.', { exact: true })).toBeVisible();
  });
}

test('a pull request that was open already keeps what the user wrote since', async ({ garden }) => {
  const { page, view } = garden;
  await garden.say('A job for the frost warning');
  await acceptInNewBranch(garden, 'frost');
  await view.getByRole('button', { name: 'Make a pull request' }).click();
  await card(garden).getByRole('button', { name: 'Look at it' }).click();
  await view.getByRole('textbox', { name: 'Title' }).fill('Not as in my first try');
  await view.getByRole('button', { name: 'Open pull request' }).click();
  await expect(view).toContainText('It was open already, with the words of your first try.');
  const mine = view.getByRole('region', { name: 'What you wrote for garden/greenhouse' });
  await expect(mine.getByRole('textbox', { name: 'Title' })).toHaveValue('Not as in my first try');
  await page.reload();
  await expect(mine.getByRole('textbox', { name: 'Title' })).toHaveValue('Not as in my first try');
  await view.getByRole('button', { name: 'Throw this away' }).click();
  await expect(mine).toHaveCount(0);
});

test('of two pull requests the one that did not work can be tried again, and the rest put away', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both, halfway');
  await startNewBranch(garden, 'frost');
  // The rest goes to the same branch.
  await garden.view.getByRole('button', { name: 'Accept the rest' }).click();
  await expect(garden.view.locator('.accepted').getByText('Accepted into the new branch frost')).toHaveCount(2);
  await garden.view.getByRole('button', { name: 'Make a pull request' }).click();
  await expect(card(garden)).toContainText('2 pull requests to open');
  await card(garden).getByRole('button', { name: 'Look at it' }).click();
  await garden.view.getByRole('button', { name: 'Open 2 pull requests' }).click();
  await expect(garden.view).toContainText('The one for garden/greenhouse-api is not open yet.');
  await expect(garden.view.getByRole('button', { name: /^Pull request 50/ })).toBeVisible();
  // The one that is open has its own card already in the chat, above what is left to open.
  await garden.tab('A job for both, halfway').click();
  await expect(garden.view.locator('.pullcard')).toHaveCount(1);
  await expect(garden.view.getByRole('region', { name: 'Pull request to open' })).not.toContainText('This one is open');
  await garden.view.getByRole('button', { name: 'Put away' }).click();
  await expect(garden.view.locator('.pullcard')).toHaveCount(1);
  await expect(garden.view).toContainText('You put the rest away. The work is still on frost.');
});

test('a pull request has one review at a time: its tab shows it, and a newer commit can have a new one', async ({ garden }) => {
  const { page, view } = garden;
  const title = 'Read the forecast in parts';
  const start = view.getByRole('button', { name: 'Review it with Fake agent' });
  const there = view.getByRole('group', { name: 'Its review' });
  const look = there.getByRole('button', { name: 'Look at the review' });
  await garden.openPull(title);
  await start.dblclick();
  await expect(card(garden)).toContainText('The agent has 2 comments');
  await garden.openPull(title);
  await expect(there).toContainText('A review of it waits for you, with 2 comments');
  await expect(start).toHaveCount(0);
  const shoot = async (name: string) => {
    for (const mode of ['dark', 'light']) {
      await garden.palette(`${mode} mode`);
      await garden.settled();
      expect.soft((await weakText(page)).weak, `${name} ${mode}`).toEqual([]);
      if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/one review ${name} ${mode}.png` });
    }
  };
  await shoot('waits');
  await look.press('Enter');
  await expect(garden.tab('Review to look at')).toHaveAttribute('aria-selected', 'true');
  await garden.tab('Review to look at').press('Delete');

  writeFileSync(join(garden.home, 'github-newer'), '');
  await garden.openPull(title);
  await expect(there).toContainText('There is something newer in the pull request since then. You can start a new review, which takes the place of this one.');
  await shoot('earlier');
  await start.click();
  await expect(card(garden)).toContainText('The agent has 2 comments');
  await garden.openPull(title);
  await expect(there).not.toContainText('something newer');
  await garden.palette('inbox');
  await expect(garden.waiting.locator('.inrow')).toHaveCount(1);
  await garden.openPull(title);
  await look.click();
  await view.getByRole('button', { name: 'Put away' }).click();
  await garden.openPull(title);
  await expect(there).toHaveCount(0);
  await expect(start).toBeVisible();
});

test('a review says what the agent found, and after posting it the next one is there', async ({ garden }) => {
  test.setTimeout(60_000);
  const { page, view } = garden;
  for (const [title, says] of [['Say thank you in the footer', 'The agent has no comments'], ['Read the forecast in parts', 'The agent has 2 comments']] as const) {
    await garden.openPull(title);
    await view.getByRole('button', { name: 'Review it with Fake agent' }).click();
    await expect(card(garden)).toContainText(says);
  }
  await expect(card(garden)).toContainText('“Read the forecast in parts”');
  // What it went by is for the user only, and says first when the pull request changes the rules of the project.
  const looked = card(garden).getByRole('region', { name: 'What the agent looked at' });
  await expect(looked).toContainText('This pull request changes the rules of the project itself. The agent was told to go by those on main, so look at these yourself:“CLAUDE.md”');
  await expect(looked).toContainText('The agent had the whole repository at 38c0ffe, not only the change. It read 3 other files.');
  await expect(looked).not.toContainText('src/frost.ts');
  await looked.getByRole('button', { name: 'What it looked at' }).press('Enter');
  await expect(looked.getByRole('button', { name: 'Show less' })).toBeFocused();
  await expect(looked.getByRole('listitem')).toHaveText(['“CLAUDE.md”', '“src/frost.ts”', '“src/plan.ts”', '“tests/forecast.test.ts”', '“AGENTS.md”', '“.claude/rules/tests.md”']);
  await expect(looked).toContainText('Only you see this. None of it is posted.');
  for (const mode of ['dark', 'light']) {
    await garden.palette(`${mode} mode`);
    await looked.scrollIntoViewIfNeeded();
    await garden.settled();
    expect((await weakText(page)).weak).toEqual([]);
    if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/looked ${mode}.png` });
  }
  await expect(card(garden)).toContainText('Two things before this can go in.');
  await expect(card(garden)).toContainText('src/forecast.ts:14');
  await expect(card(garden)).toContainText('Together would be faster.');
  await garden.palette('inbox');
  await expect(garden.waiting.locator('.inrow')).toHaveText([/^“Say thank you in the footer”No comments/, /^“Read the forecast in parts”2 comments/]);
  await garden.waiting.locator('.inrow').last().click();
  await expect(view.getByRole('heading', { name: 'Pull request 38 of noor' })).toBeVisible();
  await expect(view.locator('.where-from .quoted')).toHaveText('“Read the forecast in parts”');
  await garden.asked(card(garden));
  await card(garden).getByRole('button', { name: 'Look at it' }).press('Enter');

  await expect(view.locator('.facts')).toContainText(/work-38 into main.*Your review is asked.*Checks passed.*Commit 38c0ffe/);
  await expect(view.locator('.facts')).toContainText(/\+38.*in 3 files/);
  await expect(view.getByRole('button', { name: 'Look at the changes on GitHub' })).toBeVisible();
  await expect(view).toContainText('It goes to garden/greenhouse as sam.');
  const send = (name: string) => view.getByRole('button', { name, exact: true });
  await expect(send('Post 2 comments as sam')).toBeVisible();
  await view.getByRole('checkbox', { name: 'Post the comment on src/forecast.ts:14' }).press(' ');
  await view.getByRole('textbox', { name: 'What to say on src/forecast.ts:31' }).fill('An empty forecast fails without this.');
  await view.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(send('Approve as sam, with 1 comment')).toBeVisible();
  await view.getByRole('button', { name: 'Ask for changes', exact: true }).click();
  await send('Ask for changes as sam, with 1 comment').press('Enter');

  // The tab is gone, and the focus is on the card of the next one, not on a button.
  await expect(garden.tab('Review to look at')).toHaveCount(0);
  await expect(garden.tab('Inbox')).toHaveAttribute('aria-selected', 'true');
  await expect(garden.waiting.locator('.inrow')).toHaveCount(1);
  await expect(card(garden)).toContainText('The agent has no comments');
  await expect(view.getByRole('region', { name: 'What waits for you' })).toBeFocused();
  await garden.asked(card(garden));
  await card(garden).getByRole('button', { name: 'Look at it' }).press('Enter');
  await view.getByRole('button', { name: 'Put away' }).press('Enter');
  await expect(garden.tab('Review to look at')).toHaveCount(0);
  await expect(view).toContainText('Nothing waits for you');
  await page.locator('#rail').getByRole('button', { name: 'Chats' }).click();
  await page.locator('[data-chat]').filter({ hasText: 'Review pull request 38' }).last().click();
  await expect(page.locator('.chat').last()).toContainText('review');
});

test('who went on to something else while a review is sent stays there', async ({ garden }) => {
  const { view } = garden;
  await garden.openPull('Read the forecast in parts');
  await view.getByRole('button', { name: 'Review it with Fake agent' }).click();
  await card(garden).getByRole('button', { name: 'Look at it' }).click();
  await expect(view.getByRole('button', { name: 'Post 2 comments as sam' })).toBeVisible();
  // Both in one go, so that the answer can only come after it.
  await garden.page.evaluate(() => {
    [...document.querySelectorAll('button')].find(({ textContent }) => textContent === 'Post 2 comments as sam')!.click();
    [...document.querySelectorAll('[role=tab]')].find(({ textContent }) => textContent.includes('Pull requests'))!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
  });
  await expect(garden.tab('Review to look at')).toHaveCount(0);
  await expect(garden.tab('Pull requests')).toHaveAttribute('aria-selected', 'true');
  await expect(garden.tab('Inbox')).toHaveCount(0);
});

test('all of it can be read, and nothing is cut off: light, dark and Ledger, both sizes, and at 200%', async ({ garden }) => {
  test.setTimeout(60_000);
  const { page } = garden;
  const shots = process.env.PUFFIN_SHOTS;
  await openList(garden, 'Issues');
  await list(garden, 'Issues').locator('.item').first().click();
  await garden.view.getByRole('button', { name: 'Start a chat about this' }).click();
  await expect(garden.view.locator('.about')).toBeVisible();
  await garden.openPull('Water the beds');
  await garden.view.getByRole('button', { name: /^Solved/ }).click();
  await expect(garden.view.getByRole('article').first()).toBeVisible();
  const cut = () => page.evaluate(() => [...document.querySelectorAll('#side .scroll, .content[data-focus] .scroll, .composer, .about')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className));
  const look = async (name: string) => {
    // The list of all lies between them. With the arrows, because at 200% the pointer of Playwright is not where it thinks.
    for (const [tab, key] of [['New chat', 'ArrowLeft'], ['Pull request 45', 'ArrowRight']] as const) {
      await page.getByRole('tab', { selected: true }).press(key);
      await expect(garden.tab('Pull requests')).toHaveAttribute('aria-selected', 'true');
      await garden.tab('Pull requests').press(key);
      await expect(garden.tab(tab)).toHaveAttribute('aria-selected', 'true');
      await garden.settled();
      expect.soft((await weakText(page)).weak, name).toEqual([]);
      expect.soft(await cut(), name).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/${name} ${tab}.png` });
    }
  };
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
      await garden.size(width, height);
      await look(`${theme} ${width}`);
    }
  }
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(700);
  await look('200%');
});

test('what is to be sent can be read, and nothing is cut off: light, dark and Ledger, both sizes, and at 200%', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  const shots = process.env.PUFFIN_SHOTS;
  await garden.say('A job for the frost warning');
  await acceptInNewBranch(garden);
  await garden.view.getByRole('button', { name: 'Make a pull request' }).click();
  await card(garden).getByRole('button', { name: 'Look at it' }).click();
  await garden.openPull('Read the forecast in parts');
  await garden.view.getByRole('button', { name: 'Review it with Fake agent' }).click();
  await card(garden).getByRole('button', { name: 'Look at it' }).click();
  await expect(garden.tab('Review to look at')).toBeVisible();
  await page.locator('#rail').getByRole('button', { name: 'Git' }).click(); // Closed, for the room.
  const cut = () => page.evaluate(() => [...document.querySelectorAll('.content .scroll, .proposal, .promptform')].filter((one) => one.clientWidth && one.scrollWidth > one.clientWidth + 1).map((one) => one.className));
  const look = (name: string) =>
    garden.eachTab(async (at) => {
      expect.soft((await weakText(page)).weak, name).toEqual([]);
      expect.soft(await cut(), name).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/send ${name} ${at}.png` });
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
