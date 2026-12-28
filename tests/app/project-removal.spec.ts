import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';
import { openAll, turnOn, watch } from './pull-lists.ts';

// "Remove from Puffin" for a project: at its name in the list of chats, in the settings and by name.

const shots = process.env.PUFFIN_SHOTS;
const head = ({ page }: Puffin, name = 'garden-planner') => page.locator('#side').getByRole('button', { name: `More for ${name}` });
const project = ({ page }: Puffin, name = 'garden-planner') => page.locator('#side').getByRole('region', { name });
const snack = ({ page }: Puffin) => page.locator('.snack');
const question = ({ page }: Puffin) => page.getByRole('dialog', { name: 'Remove garden-planner from Puffin?' });
const removes = async (garden: Puffin) => {
  await head(garden).press('Enter');
  await garden.page.getByRole('menuitem', { name: 'Remove from Puffin' }).press('Enter');
};
const inDrafts = ({ home }: Puffin) => {
  const data = new DatabaseSync(join(home, 'puffin.db'), { readOnly: true });
  try {
    const saved = data.prepare(`select value from setting where name = 'files-in-drafts'`).get() as { value: string } | undefined;
    return (JSON.parse(saved?.value ?? '[]') as { fileIds: string[] }[]).flatMap(({ fileIds }) => fileIds).length;
  } finally {
    data.close();
  }
};

test('a project in which nothing goes on goes at once, and Undo brings it back with its chat, its tab and what was typed', async ({ garden }) => {
  const { page } = garden;
  writeFileSync(join(garden.home, 'garden-planner', 'seeds.txt'), 'dill');
  await garden.say('Hello');
  await garden.box.fill('Half a message');
  await removes(garden);
  await expect(question(garden)).toHaveCount(0);
  await expect(snack(garden)).toContainText('garden-planner is removed. Its folder stays');
  await expect(project(garden)).toHaveCount(0);
  await expect(garden.tab('Hello')).toHaveCount(0);
  expect(readdirSync(join(garden.home, 'garden-planner'))).toContain('seeds.txt');
  // The button that had the focus is gone, and nobody falls out of the window.
  await expect.poll(() => page.evaluate(() => document.activeElement !== document.body && document.activeElement?.isConnected)).toBe(true);

  await snack(garden).getByRole('button', { name: 'Undo' }).press('Enter');
  await expect(project(garden)).toContainText('Hello');
  await expect(garden.tab('Hello')).toHaveAttribute('aria-selected', 'true');
  await expect(garden.box).toHaveValue('Half a message');
});

test('what goes on is in the question, which can be left without a change, and the folder brings everything back after a restart', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job on the date');
  await garden.newChat();
  await garden.send('I need an approval');
  await expect(garden.view.getByRole('region', { name: 'Approval' })).toBeVisible();
  await removes(garden);
  const asked = question(garden);
  await expect(asked).toContainText('Your folder and everything in it stays as it is. In Puffin this is still going on:');
  await expect(asked.getByRole('listitem')).toHaveText(['1 agent is at work. It stops.', '“A job on the date” has work that you did not accept.']);
  await expect(asked.getByRole('button', { name: 'Cancel' })).toBeFocused();
  for (const mode of ['light', 'dark', 'Ledger']) {
    await page.keyboard.press('Escape');
    await expect(asked).toHaveCount(0);
    await expect(project(garden)).toBeVisible();
    await garden.palette(mode === 'Ledger' ? 'Use the Ledger theme' : `Use ${mode} mode`);
    await removes(garden);
    await expect(asked).toBeVisible();
    await garden.settled();
    expect.soft((await weakText(page)).weak, mode).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/project-asks-${mode}.png` });
  }
  await asked.getByRole('button', { name: 'Stop them and remove' }).press('Enter');
  await expect(project(garden)).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(1); // Those of the chats are gone.

  await garden.close();
  await garden.open();
  await expect(project(garden)).toHaveCount(0);
  await garden.answerFolderDialog('garden-planner');
  await garden.palette('Open a folder');
  await expect(project(garden)).toContainText('A job on the date');
  await project(garden).getByRole('button', { name: 'I need an approval Stopped', exact: true }).press('Enter');
  await expect(garden.view.getByRole('button', { name: 'Continue' })).toBeVisible();
});

test('it is in the settings as the last line of the project, also for one with two repositories, and other projects keep theirs', async ({ puffin }) => {
  const { page, view } = puffin;
  await puffin.chooseTwo();
  await puffin.ask('addProject', { folder: join(puffin.home, 'greenhouse-api') });
  await puffin.palette('Settings of garden-planner');
  const own = view.getByRole('region', { name: 'Project garden-planner' });
  const remove = own.getByRole('button', { name: 'Remove garden-planner from Puffin' });
  await expect(remove).toBeVisible();
  expect(await own.evaluate((section) => section.lastElementChild?.textContent)).toBe('Remove from PuffinYour folder and everything in it stays as it is.Remove');
  await puffin.settled();
  if (shots) await page.screenshot({ path: `${shots}/project-settings.png` });
  await expect(view.getByRole('region', { name: 'garden-planner', exact: true })).toBeVisible();
  await remove.press('Enter');
  await expect(own).toHaveCount(0);
  await expect(view.getByRole('region', { name: 'garden-planner', exact: true })).toHaveCount(0); // Nothing uses this one any more.
  await expect(view.getByRole('region', { name: 'greenhouse-api', exact: true })).toBeVisible();
  await expect(puffin.tab('Projects')).toBeFocused(); // The button that had the focus is gone.
  await puffin.palette('Bring back garden-planner');
  await expect(own).toBeVisible();

  // And by name, down to none.
  await puffin.palette('Remove garden-planner from Puffin');
  await expect(own).toHaveCount(0);
  await puffin.palette('Remove greenhouse-api from Puffin');
  await expect(view.getByText('There are no projects yet.')).toBeVisible();
  await puffin.newChat();
  await expect(view.getByRole('button', { name: 'Choose a folder' })).toBeVisible();
});

test('files in a draft stay for as long as the project can come back, also after a restart', async ({ garden }) => {
  await garden.say('Hello');
  const path = join(garden.home, 'beds.txt');
  writeFileSync(path, 'dill');
  await garden.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, path);
  await garden.page.getByRole('button', { name: 'Add files' }).click();
  await garden.page.getByRole('menuitem', { name: 'Files…' }).click();
  await expect.poll(() => inDrafts(garden)).toBe(1);
  await removes(garden);
  await expect(project(garden)).toHaveCount(0);
  await garden.close();
  await garden.open();
  await garden.settled();
  await garden.newChat(); // Time for the list to go to the engine.
  expect(inDrafts(garden)).toBe(1);
  await garden.answerFolderDialog('garden-planner');
  await garden.palette('Open a folder');
  await project(garden).getByRole('button', { name: 'Hello', exact: true }).press('Enter');
  await expect(garden.page.getByRole('list', { name: 'Files with this message' })).toContainText('beds.txt');
});

test('in a small window the question stays whole, with its answers in view', async ({ garden }) => {
  await garden.send('I need an approval');
  await expect(garden.view.getByRole('region', { name: 'Approval' })).toBeVisible();
  await garden.size(560, 420);
  await garden.palette('Remove garden-planner from Puffin');
  for (const name of ['Cancel', 'Stop them and remove']) await expect(question(garden).getByRole('button', { name })).toBeInViewport({ ratio: 1 });
});

test('the question names the pull requests that are watched, and removing ends that', async ({ garden }) => {
  const { page, view } = garden;
  await watch(garden, 'Faster plant names');
  await expect(view.locator('.watchcard')).toBeVisible();
  const lines = question(garden).getByRole('listitem');
  const chats = page.locator('#rail').getByRole('button', { name: /chats/i });
  await chats.click();
  await removes(garden);
  await expect(lines.filter({ hasText: 'watched' })).toHaveText('Pull request 43 is watched. That stops. On GitHub it stays as it is.');
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/project-asks-watched.png` });
  await page.keyboard.press('Escape');
  await watch(garden, 'Read the soil data');
  await expect(view.locator('.watchcard')).toBeVisible();
  await openAll(garden);
  await turnOn(garden);
  await chats.click();
  await removes(garden);
  await expect(lines.filter({ hasText: 'watched' })).toHaveText('Pull requests 43 and 44 are watched. That stops. On GitHub they stay as they are.');
  await expect(lines.filter({ hasText: 'Agents work' })).toHaveText('Agents work on its pull requests. That stops. On GitHub they stay as they are.');
  await question(garden).getByRole('button', { name: 'Stop them and remove' }).press('Enter');
  await expect(project(garden)).toHaveCount(0);
  await snack(garden).getByRole('button', { name: 'Undo' }).press('Enter');
  await garden.openPull('Faster plant names');
  await expect(view.getByRole('button', { name: 'Watch', exact: true })).toBeVisible();
});
