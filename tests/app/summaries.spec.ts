import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';
import { does, isInFront, last, listen, shown } from './notifications.ts';

// "For your information" and the summaries. What was done has the time of here, and the engine's clock can go ahead of it.

const clock = join(tmpdir(), `puffin-summaries-${process.pid}`);
const forward = (minutes: number) => writeFileSync(clock, String(minutes * 60_000));
test.beforeAll(() => void (process.env.PUFFIN_FAKE_CLOCK = clock));
test.beforeEach(() => forward(0));
test.afterAll(() => {
  delete process.env.PUFFIN_FAKE_CLOCK;
  rmSync(clock, { force: true });
});

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const information = ({ page }: Puffin) => page.locator('#side').getByRole('region', { name: 'For your information' });
const page = ({ view }: Puffin) => view.getByRole('region', { name: 'What was done' });
const shoot = async (garden: Puffin, name: string) => {
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/${name}.png` });
};

/** A push that the user allowed, and a scheduled run that went on without them. */
async function work(garden: Puffin) {
  await garden.newChat();
  await garden.send('push');
  await garden.asked();
  await garden.view.getByRole('button', { name: 'Allow', exact: true }).click();
  await garden.finished();
  await run(garden);
}

async function run(garden: Puffin) {
  await garden.palette('new schedule');
  await expect(garden.view.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused();
  await garden.page.keyboard.type('Packages');
  await garden.view.getByRole('textbox', { name: 'What to do' }).fill('Hello');
  await garden.view.getByRole('button', { name: 'Save', exact: true }).click();
  await garden.view.getByRole('button', { name: 'Run now', exact: true }).click();
  await garden.finished();
}

test('what was done is a row in the list and a page with what others can see apart, all by keyboard', async ({ garden }) => {
  await garden.inFront(); // Or what was answered waits here too.
  await garden.palette('inbox');
  await expect(garden.view.getByText('Nothing waits for you')).toBeVisible();
  await expect(garden.view.getByText('Questions of agents, approvals and finished work come here')).toBeVisible();
  await expect(information(garden)).toHaveCount(0); // No empty heading.
  await shoot(garden, 'done-first-day-light');

  await work(garden);
  await garden.palette('inbox');
  await expect(garden.view.getByText(/agents did 1 thing without you\. The next summary comes /)).toBeVisible();
  await shoot(garden, 'done-empty-light');
  const row = information(garden).getByRole('button', { name: /2 things were done/ });
  await expect(row).toBeVisible();
  await garden.view.getByRole('button', { name: 'See what was done' }).press('Enter');
  await expect(page(garden)).toBeFocused();
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(page(garden)).toContainText('nothing waits for you');

  const others = page(garden).getByRole('region', { name: 'Others can see this' });
  const own = page(garden).getByRole('region', { name: 'Only you can see this' });
  await expect(others.getByRole('button', { name: /^Pushed once|^Ran 1 command/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(others).toContainText('A script or a tool of an MCP server can also send something.');
  const runs = own.getByRole('button', { name: '1 scheduled run went well' });
  await expect(runs).toHaveAttribute('aria-expanded', 'false');
  await runs.press('Enter');
  await expect(own).toContainText(/It changed \d files? in the folder\./);
  await shoot(garden, 'done-page-light');
  for (const theme of ['light mode', 'ledger', 'puffin theme', 'dark mode']) {
    await garden.palette(theme);
    await expect.poll(async () => (await weakText(garden.page)).weak).toEqual([]);
  }
  await shoot(garden, 'done-page-dark');

  await own.getByRole('button', { name: 'Open the chat' }).click();
  await expect(garden.view.locator('.bubble')).toHaveText('Hello');
});

test('J and K go on from what waits to what was done and back, and something new does not take its place', async ({ garden }) => {
  await run(garden);
  const { projectId } = await garden.ask('addProject', { folder: `${garden.home}/garden-planner` });
  const ask = (text: string) => garden.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text });
  await ask('approval');
  await expect(garden.category('Inbox, 1 waiting for you')).toBeVisible();
  await garden.palette('inbox');
  const row = information(garden).locator('.inrow');
  await expect(row).toBeVisible();
  await garden.page.keyboard.press('j');
  await expect(row).toBeFocused();
  await expect(page(garden)).toContainText('1 thing still waits for you');
  await page(garden).evaluate((element) => Object.assign(element, { isTheSame: true }));
  await ask('approval of another');
  await expect(page(garden)).toContainText('2 things still wait for you');
  expect(await page(garden).evaluate((element) => 'isTheSame' in element)).toBe(true);
  await garden.page.keyboard.press('k');
  await expect(garden.waiting.locator('.inrow').last()).toBeFocused();
  await expect(garden.view.getByRole('region', { name: 'Approval' }).first()).toBeVisible();
});

test('a summary comes once at its time, says what waits and what was done, and a click opens that', async ({ garden }) => {
  await listen(garden);
  await isInFront(garden, true);
  await run(garden);
  await garden.ask('setSummaries', { isOn: true, times: [inMinutes(5)] });
  await isInFront(garden, false);
  forward(7);
  await expect.poll(() => last(garden), { timeout: 20_000 }).toEqual({ title: 'Nothing needs you', body: '1 thing was done without you', isSilent: true, isClosed: false });
  await does(garden, 'click');
  await expect(page(garden)).toBeFocused();
  await expect(page(garden)).toContainText('1 scheduled run went well');
  await garden.page.waitForTimeout(1500);
  expect(await shown(garden)).toHaveLength(1);

  // It was told, so a new window does not tell it again.
  await garden.page.reload();
  await garden.page.waitForTimeout(2500);
  expect(await shown(garden)).toHaveLength(1);
});

test('no summary while you look at Puffin, when there is nothing to say, or when they are off', async ({ garden }) => {
  await listen(garden);
  await isInFront(garden, false);
  await garden.ask('setSummaries', { isOn: true, times: [inMinutes(5), inMinutes(10), inMinutes(15)] });
  forward(7);
  await garden.page.waitForTimeout(4000);
  expect(await shown(garden)).toEqual([]);

  await isInFront(garden, true);
  await run(garden);
  forward(12);
  await garden.page.waitForTimeout(4000);
  expect(await shown(garden)).toEqual([]);

  await garden.ask('setSummaries', { isOn: false, times: [inMinutes(15)] });
  await isInFront(garden, false);
  forward(17);
  await garden.page.waitForTimeout(4000);
  expect(await shown(garden)).toEqual([]);
});

test('the times of the summaries are in the settings, one to four, and Later goes by them', async ({ garden }) => {
  await garden.palette('notifications');
  const times = garden.view.getByLabel(/^Summary at/);
  await expect(times).toHaveCount(2);
  await shoot(garden, 'done-settings-light');
  await garden.view.getByRole('button', { name: 'Add a time' }).click();
  await garden.view.getByRole('button', { name: 'Add a time' }).click();
  await expect(times).toHaveCount(4);
  await expect(garden.view.getByRole('button', { name: 'Add a time' })).toHaveCount(0);
  await garden.view.getByLabel('Summary at 09:00').fill('08:30');
  await garden.page.keyboard.press('Enter');
  await expect(garden.view.getByLabel('Summary at 08:30')).toBeFocused();
  for (let left = 3; left; left--) {
    await garden.view.getByRole('button', { name: /^Remove / }).last().click();
    await expect(times).toHaveCount(left);
    await expect(times.first()).toBeFocused();
  }
  await expect(garden.view.getByRole('button', { name: /^Remove / })).toHaveCount(0);

  await garden.view.getByRole('switch', { name: 'Summaries' }).click();
  await expect(times).toHaveCount(0);
  await garden.newChat();
  await garden.send('approval');
  await garden.asked();
  await garden.palette('inbox');
  await garden.view.getByRole('button', { name: /^Later/ }).click();
  await expect(garden.page.locator('.menu')).toContainText('Tomorrow');
  await expect(garden.page.locator('.menu')).not.toContainText('With the next summary');
});
