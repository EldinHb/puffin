import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Signing in for a plugin, on its page. The browser of the user and the site that gives the tokens are played, and the port on
// this computer is real. No request leaves this computer.

/** Made up. */
const CLIENT = '11111111-2222-4333-8444-555555555555';
const SITE = 'login.microsoftonline.com';
const PLUGIN = {
  id: 'sky', name: 'Sky', description: 'Messages.', version: '1.0', api: 1, needs: '1.2', code: 'main.js', permissions: ['agents:tools', { right: 'network', hosts: ['graph.microsoft.com'] }],
  accounts: [{ id: 'teams', name: 'Microsoft Teams', authorize: `https://${SITE}/{tenant}/oauth2/v2.0/authorize`, token: `https://${SITE}/{tenant}/oauth2/v2.0/token`, fill: [{ id: 'tenant', name: 'Tenant', hint: 'The ID or domain of your organisation' }], scopes: ['offline_access', 'Chat.ReadWrite'], hosts: ['graph.microsoft.com'] }],
  agent: { tools: [{ name: 'send', title: 'Send a message', description: 'Sends it.' }, { name: 'find', title: 'Look for messages', description: 'Finds them.', fetches: 'teams' }] },
};
let folder: string;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'puffin-sky-'));
  writeFileSync(join(folder, 'plugin.json'), JSON.stringify(PLUGIN));
  writeFileSync(join(folder, 'main.js'), `puffin.on('send', () => 'sent'); puffin.on('find', () => 'found');`);
});
test.afterEach(() => rmSync(folder, { recursive: true, force: true }));

const part = (garden: Puffin) => garden.view.getByRole('region', { name: 'Account Microsoft Teams' });
const button = (garden: Puffin, name: string | RegExp) => part(garden).getByRole('button', { name, ...(typeof name === 'string' && { exact: true }) });
const row = (garden: Puffin) => garden.page.locator('#side .item').filter({ has: garden.page.getByText('Sky', { exact: true }) });

/** In the place of the browser: it only notes where it has to go. */
const playBrowser = (garden: Puffin) =>
  garden.app.evaluate(({ shell }) => {
    const seen = ((globalThis as { went?: string[] }).went = []) as string[];
    shell.openExternal = (address) => (seen.push(address), Promise.resolve());
  });
const went = (garden: Puffin) => garden.app.evaluate(() => (globalThis as { went?: string[] }).went!);
async function opened(garden: Puffin, count: number) {
  await expect.poll(async () => (await went(garden)).length).toBe(count);
  const address = new URL((await went(garden)).at(-1)!);
  return { address, asked: address.searchParams, back: address.searchParams.get('redirect_uri')! };
}
const answer = async (address: string) => {
  const reply = await fetch(address);
  return { status: reply.status, text: await reply.text(), headers: reply.headers };
};

async function add(garden: Puffin) {
  await garden.palette('add a plugin');
  await garden.view.getByRole('textbox', { name: 'Address of the plugin' }).fill(folder);
  await garden.page.keyboard.press('Enter');
  const asks = garden.page.getByRole('dialog', { name: 'Add “Sky”?' });
  await garden.asked(asks);
  return asks;
}
/** With all that agents will read opened, as the window wants. */
async function agree(garden: Puffin) {
  const asks = await add(garden);
  for (const one of await asks.locator('details:not([open]) > summary').all()) await one.click();
  await asks.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(asks).toHaveCount(0);
  await garden.palette('plugins');
}
async function fillIn(garden: Puffin) {
  await part(garden).getByLabel('ID of your app').fill(CLIENT);
  await part(garden).getByLabel('Tenant').fill('contoso.example');
  await button(garden, 'Save').click();
}
const canBeRead = async (garden: Puffin, name: string) => {
  for (const mode of ['light', 'dark'] as const) {
    await garden.page.emulateMedia({ colorScheme: mode });
    await expect(garden.page.locator('html')).toHaveCSS('color-scheme', mode);
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, `${name} ${mode}`).toEqual([]);
    if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/account-${name}-${mode}.png` });
  }
};

test('the user fills in, signs in in their browser and signs out, and nobody sees a token', async ({ garden }) => {
  await playBrowser(garden);
  const asks = await add(garden);
  await expect(asks).toContainText(`Lets you sign in at ${SITE} as you`);
  await expect(asks).toContainText('Chat.ReadWrite');
  await expect(asks).toContainText('This can change or send things in your name');
  await canBeRead(garden, 'rights');
  await garden.page.keyboard.press('Escape');
  await agree(garden);

  await expect(row(garden)).toContainText('Needs a sign-in');
  await expect(part(garden)).toContainText('never one that a plugin tells you to use');
  await canBeRead(garden, 'fill');
  await part(garden).getByLabel('ID of your app').fill(CLIENT);
  await part(garden).getByLabel('Tenant').fill('../evil');
  await button(garden, 'Save').click();
  await expect(part(garden).getByRole('alert')).toBeVisible();
  await part(garden).getByLabel('Tenant').fill('contoso.example');
  await button(garden, 'Save').click();
  await expect(part(garden)).toContainText('Which address does your app have?');
  await expect(part(garden)).toContainText('Mobile and desktop applications');
  await expect(button(garden, `http://localhost/${SITE} (recommended)`)).toHaveAttribute('aria-pressed', 'true');
  await canBeRead(garden, 'out');

  await button(garden, 'Sign in').click();
  const { address, asked, back } = await opened(garden, 1);
  expect(address.origin + address.pathname).toBe(`https://${SITE}/contoso.example/oauth2/v2.0/authorize`);
  expect(Object.fromEntries(asked)).toMatchObject({ client_id: CLIENT, response_type: 'code', response_mode: 'query', code_challenge_method: 'S256', prompt: 'select_account' });
  expect(back).toMatch(new RegExp(`^http://localhost:\\d{5}/${SITE.replaceAll('.', '\\.')}$`));
  await expect(part(garden)).toContainText('Your browser is open.');
  await expect(part(garden)).toContainText('AADSTS50011');
  await canBeRead(garden, 'waiting');
  // Somebody else is first, and that ends nothing.
  expect((await answer(`${back}?code=x&state=wrong`)).status).toBe(404);
  await expect(part(garden)).toContainText('Your browser is open.');
  const page = await answer(`${back}?code=x&state=${asked.get('state')}`);
  expect([page.status, page.headers.get('cache-control'), page.headers.get('referrer-policy')]).toEqual([200, 'no-store', 'no-referrer']);
  expect(page.text).toContain('Go back to Puffin');
  await expect(part(garden)).toContainText(/Signed in Since \d+ \w+\./);
  await expect(row(garden)).not.toContainText('Needs a sign-in');
  await canBeRead(garden, 'in');
  await expect.poll(() => answer(back).then(() => 'open', () => 'closed')).toBe('closed');

  expect(await garden.page.content()).not.toContain('played-');
  const files = () => readdirSync(garden.home, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));
  expect(files().some((one) => one.endsWith('/plugin-accounts.json'))).toBe(true);
  expect(files().filter((one) => /played-(access|refresh)-token/.test(readFileSync(one, 'latin1')))).toEqual([]);

  // Another engine and another app: the Keychain opens it again.
  await garden.close();
  await garden.open();
  await expect.poll(async () => (await garden.ask('closedPluginAccounts', {})).accounts).toEqual([]);
  await expect(part(garden)).toContainText('Signed in');
  await button(garden, 'Sign out').click();
  await expect(part(garden)).toContainText('You are not signed in.');
  expect(JSON.parse(readFileSync(join(garden.home, 'plugin-accounts.json'), 'utf8'))).toEqual([]);
});

test('an app that only has http://localhost: from the explanation of the error, and chosen before', async ({ garden }) => {
  await playBrowser(garden);
  await agree(garden);
  await fillIn(garden);
  await button(garden, 'Sign in').click();
  const first = await opened(garden, 1);
  // Microsoft shows AADSTS50011 on a page of its own, and the browser never comes back.
  await button(garden, 'use http://localhost').click();
  const { asked, back } = await opened(garden, 2);
  expect(back).toMatch(/^http:\/\/localhost:\d{5}$/);
  expect(asked.get('state')).not.toBe(first.asked.get('state'));
  await expect.poll(() => answer(`${first.back}?code=x&state=${first.asked.get('state')}`).then(() => 'open', () => 'closed')).toBe('closed');
  await expect(button(garden, 'use http://localhost')).toHaveCount(0);
  await expect(part(garden)).toContainText('AADSTS50011');
  // A browser puts the slash there itself.
  expect((await answer(`${back}/?code=x&state=${first.asked.get('state')}`)).status).toBe(404);
  expect((await answer(`${back}/${SITE}?code=x&state=${asked.get('state')}`)).status).toBe(404);
  expect((await answer(`${back}/?code=x&state=${asked.get('state')}`)).status).toBe(200);
  await expect(part(garden)).toContainText('Signed in');

  await button(garden, 'Sign out').click();
  await expect(button(garden, 'http://localhost')).toHaveAttribute('aria-pressed', 'true');
  await button(garden, `http://localhost/${SITE} (recommended)`).click();
  await expect(button(garden, 'http://localhost')).toHaveAttribute('aria-pressed', 'false');
  await button(garden, 'http://localhost').click();
  await expect(button(garden, 'http://localhost')).toHaveAttribute('aria-pressed', 'true');
  await canBeRead(garden, 'plain');
  await button(garden, 'Sign in').click();
  expect((await opened(garden, 3)).back).toMatch(/^http:\/\/localhost:\d{5}$/);
});

test('Cancel, a refusal, a pasted address, and a Keychain that stays shut', async ({ garden }) => {
  await playBrowser(garden);
  await agree(garden);
  await fillIn(garden);
  await button(garden, 'Sign in').click();
  const first = await opened(garden, 1);
  await button(garden, 'Cancel').click();
  await expect(part(garden)).toContainText('You are not signed in.');
  await expect.poll(() => answer(first.back).then(() => 'open', () => 'closed')).toBe('closed');

  await button(garden, 'Sign in').click();
  const second = await opened(garden, 2);
  await answer(`${second.back}?error=access_denied&error_description=AADSTS65004%3A+<b>hello</b>&state=${second.asked.get('state')}`);
  await expect(part(garden)).toContainText('The sign-in was refused. It said AADSTS65004.');
  await expect(part(garden)).not.toContainText('hello');

  await button(garden, 'Sign in').click();
  const third = await opened(garden, 3);
  await part(garden).getByText('The browser cannot open the last page').click();
  const pasted = part(garden).getByLabel('The address where the browser ended');
  await pasted.fill(first.back);
  await garden.page.keyboard.press('Enter');
  await expect(part(garden)).toContainText('This is not the address of this sign-in.');
  await pasted.fill(` ${third.back}?code=refused&state=${third.asked.get('state')} `);
  await garden.page.keyboard.press('Enter');
  await expect(part(garden)).toContainText('AADSTS54005');

  await garden.app.evaluate(({ safeStorage }) => { safeStorage.encryptStringAsync = () => Promise.reject(new Error('locked')); });
  await button(garden, 'Sign in').click();
  await expect(part(garden)).toContainText('The keychain of this Mac did not open');
  expect(await went(garden)).toHaveLength(3); // The browser stays closed.
  await expect(button(garden, 'Sign in')).toBeVisible();
});

test('the user decides for each tool whether agents ask, on the page and on the card', async ({ garden }) => {
  await agree(garden);
  const choice = (name: string) => garden.view.getByRole('button', { name: new RegExp(`^${name}: `) });
  await expect(choice('Send a message')).toHaveText('As the chat’s mode says');
  await choice('Look for messages').click();
  await garden.page.getByRole('menuitemradio', { name: /^Off/ }).or(garden.page.getByRole('menuitem', { name: /^Off/ })).click();
  await expect(choice('Look for messages')).toHaveText('Off');
  await canBeRead(garden, 'tools');

  await garden.palette('new chat');
  await garden.send('plugin: ?');
  await expect(garden.view).toContainText('sky_send');
  await expect(garden.view).not.toContainText('sky_find');
  await garden.send('plugin: sky_send\nplugin: sky_send');
  const card = garden.view.getByRole('region', { name: 'Approval' });
  await expect(card).toContainText('Send a message');
  await canBeRead(garden, 'card');
  await garden.asked(card);
  // Enter twice opens it, and never says yes for good.
  await card.getByRole('button', { name: 'More answers' }).focus();
  await garden.page.keyboard.press('Enter');
  await garden.page.keyboard.press('Enter');
  await garden.page.waitForTimeout(500);
  await expect(card).toBeVisible();
  const again = garden.page.getByText('Allow, and don’t ask again for this tool');
  await expect(garden.page.getByText('Agents can then send as you without asking')).toBeVisible();
  await canBeRead(garden, 'menu');
  await again.click();
  await expect(garden.view).toContainText('You allowed this tool from then on');
  await expect(card).toHaveCount(0);

  await garden.palette('plugins');
  await row(garden).click();
  await expect(choice('Send a message')).toHaveText('Don’t ask');
  await expect(garden.view).toContainText('Agents can then send as you without asking, also when something that they read tells them to.');
  await choice('Send a message').click();
  await garden.page.getByText('Ask every time', { exact: true }).click();
  await expect(choice('Send a message')).toHaveText('Ask every time');
});

test('the focus stays with the account: what goes away gives it to what takes its place', async ({ garden }) => {
  await playBrowser(garden);
  await agree(garden);
  await fillIn(garden);
  await expect(button(garden, 'Change')).toBeFocused();
  await button(garden, 'Change').press('Enter');
  await expect(part(garden).getByLabel('ID of your app')).toBeFocused();
  await button(garden, 'Cancel').press('Enter');
  await expect(button(garden, 'Change')).toBeFocused();

  await button(garden, 'Sign in').press('Enter');
  const { asked, back } = await opened(garden, 1);
  await expect(button(garden, 'Cancel')).toBeFocused();
  await answer(`${back}?code=x&state=${asked.get('state')}`);
  await expect(button(garden, 'Sign out')).toBeFocused();
  await button(garden, 'Sign out').press('Enter');
  await expect(button(garden, 'Sign in')).toBeFocused();
  // Who is somewhere else by then stays there.
  await button(garden, 'Sign in').press('Enter');
  const second = await opened(garden, 2);
  await row(garden).focus();
  await answer(`${second.back}?code=x&state=${second.asked.get('state')}`);
  await expect(button(garden, 'Sign out')).toBeVisible();
  await expect(row(garden)).toBeFocused();
});
