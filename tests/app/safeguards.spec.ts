import { expect, test, type Puffin } from './driver.ts';

// The page Safeguards, and the mode where they count.

async function picture(garden: Puffin, name: string) {
  await garden.settled();
  await garden.page.screenshot({ path: `.test-work/pictures/${name}.png` });
}

const openPage = async (garden: Puffin) => {
  const { page, view } = garden;
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Safeguards', exact: true }).click();
  await expect(view.getByRole('heading', { name: 'Safeguards' })).toBeVisible();
};

test('the page Safeguards: off says what then happens, all back, and kept after a restart', async ({ garden }) => {
  await openPage(garden);
  const { view } = garden;
  const push = view.getByRole('switch', { name: 'Pushes' });
  const all = view.getByRole('button', { name: 'Put all back' });
  await expect(view).toContainText('Always closed, in every mode');
  await expect(view).toContainText('They count only for chats in “Auto with Puffin’s safeguards”');
  await expect(view.getByRole('switch')).toHaveCount(9);
  await expect(push).toBeChecked();
  await expect(all).toHaveCount(0);
  await picture(garden, 'safeguards');

  await push.press('Space');
  await expect(push).not.toBeChecked();
  await expect(view).toContainText('Off. A push goes to the remote without a question.');
  await picture(garden, 'safeguards-off');

  await garden.app.close();
  await garden.open();
  // The tab is where it was left.
  await expect(garden.view.getByRole('heading', { name: 'Safeguards' })).toBeVisible();
  await expect(garden.view.getByRole('switch', { name: 'Pushes' })).not.toBeChecked();
  await garden.view.getByRole('button', { name: 'Put all back' }).press('Enter');
  await expect(garden.view.getByRole('switch', { name: 'Pushes' })).toBeChecked();
  await expect(garden.view.getByRole('button', { name: 'Put all back' })).toHaveCount(0);

  await garden.size(560, 800);
  await garden.page.emulateMedia({ colorScheme: 'dark' });
  await garden.view.getByRole('switch', { name: 'Work that cannot be got back' }).click();
  await picture(garden, 'safeguards-narrow-dark');
});

test('a model without Auto is offered Auto with Puffin’s safeguards, with the way to its page', async ({ garden }) => {
  const { page } = garden;
  await page.getByRole('button', { name: /^Model:/ }).click();
  await page.getByRole('menuitemradio', { name: /Fake Small/ }).click();
  await page.getByRole('button', { name: /^Mode:/ }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('Fake Small cannot judge by itself what is safe. “Auto with Puffin’s safeguards” is there instead.');
  await picture(garden, 'safeguards-menu');
  await menu.getByRole('menuitemradio', { name: /^Auto with Puffin’s safeguards/ }).click();
  await expect(page.getByRole('button', { name: 'Mode: Auto with Puffin’s safeguards' })).toBeVisible();
  await picture(garden, 'safeguards-chip');
  await garden.size(560, 800);
  await picture(garden, 'safeguards-chip-narrow');
  await page.getByRole('button', { name: /^Mode:/ }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: /^Safeguards…/ }).click();
  await expect(page.getByRole('heading', { name: 'Safeguards' })).toBeVisible();
});

test('a model with an Auto of its own is not offered the safeguards', async ({ garden }) => {
  const { page } = garden;
  await page.getByRole('button', { name: /^Mode:/ }).click();
  await expect(page.getByRole('menuitemradio', { name: /^Auto Judges by itself/ })).toBeVisible();
  await expect(page.getByRole('menu')).not.toContainText('safeguards');
});

test('New chats says for which models that mode is, and leads to the page', async ({ garden }) => {
  const { page, view } = garden;
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'New chats', exact: true }).click();
  const fake = view.getByRole('region', { name: 'Fake agent' });
  await expect(fake.getByRole('button', { name: /^Auto with Puffin’s safeguards/ })).toContainText('Only a model without Auto of its own has it. A new chat with another model starts in Ask.');
  await picture(garden, 'safeguards-new-chats');
  await fake.getByRole('button', { name: 'Choose the safeguards, for Fake agent' }).click();
  await expect(view.getByRole('heading', { name: 'Safeguards' })).toBeVisible();
});

test('a schedule in that mode says that it waits at the first thing a safeguard is about', async ({ garden }) => {
  const { page, view } = garden;
  await garden.palette('new schedule');
  const choose = async (chip: RegExp, item: RegExp) => {
    await view.getByRole('button', { name: chip }).click();
    await page.getByRole('menu').getByRole('menuitemradio', { name: item }).click();
  };
  await choose(/^Model:/, /Fake Small/);
  await choose(/^Mode:/, /^Auto with Puffin’s safeguards/);
  await expect(view.getByText('It will wait for you at the first thing that a safeguard is about.')).toBeVisible();
  await picture(garden, 'safeguards-schedule');
});
