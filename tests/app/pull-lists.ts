import { expect, type Puffin } from './driver.ts';

// The list of all pull requests and their settings, for the tests of both.

export async function openAll(garden: Puffin) {
  const git = garden.category('Git');
  if ((await git.getAttribute('aria-expanded')) !== 'true') await git.click();
  await garden.page.locator('#side').getByRole('button', { name: 'Pull requests all projects' }).click();
  await expect(garden.view.locator('.prrow').first()).toBeVisible();
}
export const turnOn = (garden: Puffin) => garden.view.getByRole('button', { name: 'Turn on for garden-planner' }).press('Enter');
export const group = (garden: Puffin, name: string) => garden.view.getByRole('region', { name, exact: true });
export const row = (garden: Puffin, title: string) => garden.view.locator('.prrow').filter({ hasText: title });

export async function openSettings(garden: Puffin) {
  await garden.category('Settings').click();
  await garden.page.locator('#side').getByRole('button', { name: 'Pull requests' }).click();
}

/** From its own tab. `then` is what happens with the work of the agent. */
export async function watch(garden: Puffin, title: string, then: 'By itself' | 'Prepare, then ask me' = 'By itself') {
  await garden.openPull(title);
  await garden.view.getByRole('button', { name: 'Watch', exact: true }).click();
  await garden.view.getByRole('group', { name: 'When the work is there' }).getByRole('button', { name: then }).click();
  await garden.view.getByRole('button', { name: 'Start watching' }).click();
}
