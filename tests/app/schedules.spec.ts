import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Scheduled chats, with the real engine half and a clock that the test moves.

const clock = join(tmpdir(), `puffin-clock-${process.pid}`);
const HOUR = 60 * 60_000;
/** Every test begins at noon, so that the same runs are before and after it at every time of the day. */
const NOON = new Date().setHours(12, 0, 0, 0) - Date.now();
let ahead = NOON;
test.beforeAll(() => void (process.env.PUFFIN_FAKE_CLOCK = clock));
test.beforeEach(() => forward(NOON - ahead));
test.afterAll(() => {
  delete process.env.PUFFIN_FAKE_CLOCK;
  rmSync(clock, { force: true });
});

function forward(milliseconds: number) {
  ahead += milliseconds;
  writeFileSync(clock, String(ahead));
}
/** As after a night: the computer wakes up, and half a minute later the network is there. */
async function later(garden: Puffin, milliseconds: number) {
  forward(milliseconds);
  await garden.page.waitForTimeout(600); // It has to see the jump before the half minute.
  forward(31_000);
}

const rail = ({ page }: Puffin, name: string | RegExp = /^Schedules/) => page.locator('#rail').getByRole('button', { name });
const rows = ({ page }: Puffin) => page.locator('#side .item');
const field = ({ view }: Puffin, name: string) => view.getByRole('textbox', { name, exact: true });
const button = ({ view }: Puffin, name: string) => view.getByRole('button', { name, exact: true });

async function add(garden: Puffin, name: string, text: string) {
  await garden.palette('new schedule');
  await expect(field(garden, 'Name')).toBeFocused();
  await garden.page.keyboard.type(name);
  await field(garden, 'What to do').fill(text);
}
const menu = async (garden: Puffin, chip: RegExp, item: string | RegExp) => {
  await garden.view.getByRole('button', { name: chip }).click();
  await garden.page.locator('.menu button').filter({ hasText: item }).first().click();
};

test('make one, save it, try it while you are there, and see how it went', async ({ garden }) => {
  await rail(garden).click();
  await expect(garden.page.locator('#side')).toContainText('A schedule starts a chat at a set time.');
  await garden.page.locator('#side').getByRole('button', { name: 'New schedule' }).click();
  await expect(field(garden, 'Name')).toBeFocused();
  await garden.page.keyboard.type('Packages');
  await expect(garden.view.getByText(/^Weekdays at 09:00\. Next: /)).toBeVisible();
  await expect(garden.view.getByText('It will probably wait for you at its first command. With the sandbox on, or in Auto, it can work on.')).toBeVisible();
  await expect(garden.view.getByRole('button', { name: 'Mode: Accept edits' })).toBeVisible();
  await expect(garden.view.getByRole('button', { name: 'Limit: No limit' })).toBeVisible();
  // Opening at login is only for an installed Puffin.
  await expect(garden.view.getByText('After a restart, open Puffin first.')).toBeVisible();
  await expect(garden.view.getByRole('switch', { name: 'Open Puffin when I log in' })).toHaveCount(0);

  await garden.view.getByRole('switch', { name: 'On' }).click();
  await expect(garden.view.getByRole('alert')).toHaveText('First say what to do.');
  await expect(field(garden, 'What to do')).toBeFocused();
  await garden.page.keyboard.type('Hello');
  await expect(garden.view.getByRole('alert')).toHaveCount(0);
  await garden.view.getByRole('group', { name: 'On these days' }).getByRole('button', { name: 'Friday' }).click();
  await expect(garden.view.getByText(/Thursday at 09:00|Thu/)).toBeVisible();
  await expect(garden.tab('Packages').locator('.dot')).toHaveCount(1);
  await button(garden, 'Save').press('Enter');
  await expect(button(garden, 'Run now')).toBeFocused();
  await expect(garden.tab('Packages').locator('.dot')).toHaveCount(0);
  await expect(rows(garden).first()).toHaveText(/Packages\s*Off/);

  await garden.page.keyboard.press('Enter');
  await expect(garden.view.locator('.bubble')).toHaveText('Hello');
  await garden.finished();
  await garden.tab('Packages').first().click();
  await expect(garden.view.getByRole('list', { name: 'Last runs' })).toContainText('Started by you');
  await garden.view.getByRole('list', { name: 'Last runs' }).getByRole('button').click();
  await expect(garden.view.locator('.bubble')).toHaveText('Hello');
});

test('New schedule goes to the empty one that is there, and makes one when that is used', async ({ garden }) => {
  await rail(garden).click();
  await garden.palette('new schedule');
  await expect(field(garden, 'Name')).toBeFocused();
  await garden.palette('new schedule');
  await expect(field(garden, 'Name')).toBeFocused();
  await expect(rows(garden)).toHaveCount(1);
  await garden.page.keyboard.type('Packages'); // Not saved yet, so it is in use all the same.
  await expect(garden.tab('Packages')).toBeVisible();
  await garden.palette('new schedule');
  await expect(rows(garden)).toHaveCount(2);
  await expect(garden.page.getByRole('tab')).toHaveCount(2);
});

test('Full access only after its sentence, and what is not saved stays: after a restart, and after closing', async ({ garden }) => {
  await add(garden, 'Push', 'Hello');
  await menu(garden, /^Mode:/, 'Full access');
  const ask = () => garden.view.getByRole('group', { name: 'Full access' }); // The window is another one after the restart.
  await expect(garden.view.getByText('Nothing is accepted or pushed by itself.')).toBeVisible();
  await expect(ask()).toContainText('It will do anything without asking while nobody looks, also push, post under your name and change files outside its copy.');
  await expect(ask().getByRole('button', { name: 'Leave it as it is' })).toBeFocused();
  await garden.page.keyboard.press('Enter');
  await expect(garden.view.getByRole('button', { name: 'Mode: Accept edits' })).toBeFocused();
  await menu(garden, /^Mode:/, 'Full access');
  await garden.page.keyboard.press('Escape'); // As “Leave it as it is”.
  await expect(ask()).toHaveCount(0);
  await expect(garden.view.getByRole('button', { name: 'Mode: Accept edits' })).toBeFocused();
  await menu(garden, /^Mode:/, 'Full access');
  await ask().getByRole('button', { name: 'Use Full access' }).click();
  await expect(garden.view.getByRole('button', { name: 'Mode: Full access' })).toBeFocused();

  // It can push then.
  await expect(garden.view.getByText('Results wait for you. Nothing is accepted by itself.')).toBeVisible();

  await garden.app.close();
  await garden.open();
  await expect(field(garden, 'What to do')).toHaveValue('Hello');
  await expect(garden.view.getByRole('button', { name: 'Mode: Full access' })).toBeVisible();
  await garden.paneKey('x');
  await expect(garden.page.locator('.snack')).toContainText('without saving it');
  await garden.page.locator('.snack button').click();
  await expect(field(garden, 'What to do')).toHaveValue('Hello');
  await button(garden, 'Save').click(); // The engine takes it only with the agreement.
  await expect(button(garden, 'Run now')).toBeVisible();

  // The yes was for this project.
  await garden.ask('addProject', { folder: garden.home });
  await menu(garden, /^Project:/, new RegExp(`^\\s*${basename(garden.home)}`)); // The folder of the other one is inside it.
  await expect(ask()).toBeVisible();
  await expect(garden.view.getByRole('button', { name: 'Mode: Accept edits' })).toBeVisible();
  await ask().getByRole('button', { name: 'Use Full access' }).click();
  await button(garden, 'Save').click();
  await expect(button(garden, 'Run now')).toBeVisible();

  await button(garden, 'Delete schedule').click();
  await expect(garden.tab('Push')).toHaveCount(0);
  await garden.page.locator('.snack button').click();
  await expect(garden.tab('Push')).toBeVisible();
  await expect(field(garden, 'What to do')).toHaveValue('Hello');
});

test('it runs when its time comes; the chats show only the last run, and one that waits past the next time is marked', async ({ garden }) => {
  await add(garden, 'Daily', 'long'); // It only answers.
  for (const day of ['Saturday', 'Sunday']) await garden.view.getByRole('group', { name: 'On these days' }).getByRole('button', { name: day }).click();
  await garden.view.getByRole('switch', { name: 'On' }).click(); // Saves too.
  await expect(garden.view.getByText(/^It runs next /)).toBeVisible();
  const runs = garden.view.getByRole('list', { name: 'Last runs' }).getByRole('listitem');
  await later(garden, 24 * HOUR);
  await expect(runs).toHaveCount(1);
  await expect(runs.first()).toContainText('Nothing changed', { timeout: 20_000 });
  await expect(runs.first()).toContainText('Meant for 09:00');
  await field(garden, 'What to do').fill('Hello');
  await button(garden, 'Save').click();
  await expect(button(garden, 'Run now')).toBeVisible();
  await later(garden, 24 * HOUR);
  await expect(runs).toHaveCount(2);
  await expect(rows(garden).filter({ hasText: 'Daily' })).toHaveCount(1);

  await field(garden, 'What to do').fill('approval');
  await button(garden, 'Save').click();
  await later(garden, 24 * HOUR);
  await expect(runs).toHaveCount(3);
  await expect(runs.first()).toContainText('Asks for approval');
  await later(garden, 24 * HOUR);
  await expect(garden.view.getByText(/The last run waits for you, and this one starts after it/)).toBeVisible();
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/schedule with runs.png` });
  await button(garden, 'Run now').click();
  await expect(garden.view.getByRole('alert')).toContainText('The last run waits for you.');
  await button(garden, 'Open the last run').click();
  await garden.asked();
  await garden.view.getByRole('region', { name: 'Approval' }).getByRole('button', { name: 'Allow once' }).click();
});

test('one that cannot start says why and waits in the Inbox, without a notification, until that is solved', async ({ garden }) => {
  await garden.app.evaluate(({ Notification }) => {
    const shown: Electron.Notification[] = [];
    Object.assign(globalThis, { shown });
    Notification.prototype.show = function (this: Electron.Notification) {
      shown.push(this);
    };
  });
  const told = () => garden.app.evaluate(() => (globalThis as unknown as { shown: Electron.Notification[] }).shown.map(({ title, body }) => [title, body]));
  // After three days a summary comes too, and says that one thing waits. That is no notification of the schedule.
  await garden.ask('setSummaries', { isOn: false, times: ['09:00', '14:00'] });
  await add(garden, 'Daily', 'Hello');
  await garden.view.getByRole('switch', { name: 'On' }).click();
  await expect(garden.view.getByText(/^It runs next /)).toBeVisible();
  const folder = join(garden.home, 'garden-planner');
  renameSync(folder, `${folder}-away`);
  await garden.newChat();
  await later(garden, 72 * HOUR);
  await garden.waits('Cannot start');
  await garden.palette('inbox');
  const card = garden.view.getByRole('region', { name: 'Cannot start' });
  // Around a new year the moment has its date behind it.
  await expect(card).toContainText(/is not there\.\s*Is it on a disk that is not connected\? Meant for 09:00( on \d+ \w+)?\./);
  await expect(card.getByRole('button', { name: 'Turn the schedule off' })).toBeVisible();
  await card.getByRole('button', { name: 'Open the schedule' }).click();
  await expect(garden.view.getByRole('alert')).toContainText(/is not there\. Is it on a disk that is not connected\? Meant for 09:00( on \d+ \w+)?\. It starts by itself when this is solved\./);
  renameSync(`${folder}-away`, folder);
  await garden.waits('Cannot start', false);
  await expect(garden.view.getByRole('list', { name: 'Last runs' }).getByRole('listitem')).toHaveCount(1);
  expect(await told()).toEqual([]);
});

test('all of it can be read, and nothing is cut off: light, dark and Ledger, both sizes, and at 200%', async ({ garden }) => {
  const { page } = garden;
  const shots = process.env.PUFFIN_SHOTS;
  await rail(garden).click();
  await add(garden, 'Look for old packages', 'Look for packages that are out of date, and update those that need no other change.');
  await garden.view.getByRole('button', { name: 'Hours', exact: true }).click();
  await menu(garden, /^All day/, 'Between two times');
  await menu(garden, /^Mode:/, 'Full access');
  const look = async (name: string) => {
    await garden.settled();
    const { weak } = await weakText(page);
    expect(weak, name).toEqual([]);
    const cut = await garden.view.locator('.schedule').evaluate((form) => form.scrollWidth - form.clientWidth);
    expect(cut, name).toBeLessThanOrEqual(0);
    if (shots) await page.screenshot({ path: `${shots}/schedule ${name}.png` });
  };
  for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
    await garden.size(width, height);
    for (const mode of ['light', 'dark']) {
      if (await page.evaluate((mode) => document.documentElement.style.colorScheme !== mode, mode)) await garden.palette(`${mode} mode`);
      await look(`${width} ${mode}`);
    }
  }
  await rail(garden).click(); // Or it lies over the page at 200%.
  await garden.palette('ledger');
  await look('ledger');
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(700);
  await look('200%');
});
