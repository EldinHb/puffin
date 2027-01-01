import { chromium, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { expect, test, type Puffin } from './driver.ts';

// A server on localhost of the computer, opened from another device as a real page in a tab of its browser. The browser
// is a real one, the server a real one with a WebSocket, as a dev server that reloads. Tailscale is played.

const SHOTS = process.env.PUFFIN_SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(700); // Things come in softly.
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

/** A dev server: a page that shows what it hears over its WebSocket. */
async function devServer() {
  let version = 'Four beds';
  let port = 0;
  const page = () => `<!doctype html><meta charset="utf-8"><title>Garden planner</title><h1>${version}</h1><p></p>
<script>
  document.querySelector('p').textContent = location.pathname + location.search + location.hash;
  new WebSocket('ws://' + location.host + '/hot').onmessage = ({ data }) => { document.querySelector('h1').textContent = data; };
</script>`;
  const server = createServer((_, response) => void response.writeHead(200, { 'content-type': 'text/html' }).end(page()));
  const sockets = new WebSocketServer({ server, path: '/hot' });
  sockets.on('connection', (socket) => socket.send(version));
  const listen = () => new Promise<void>((resolve) => server.listen(port, '127.0.0.1', () => resolve()));
  const stop = () =>
    new Promise<void>((resolve) => {
      for (const socket of sockets.clients) socket.terminate();
      server.closeAllConnections();
      server.close(() => resolve());
    });
  await listen();
  port = (server.address() as AddressInfo).port;
  return {
    port,
    /** As a hot reload does: what is open hears it. */
    change(next: string) {
      version = next;
      for (const socket of sockets.clients) socket.send(next);
    },
    start: listen,
    stop,
  };
}

async function paired(puffin: Puffin, browser: Browser, options: BrowserContextOptions = {}) {
  await puffin.ask('setRemote', { isOn: true });
  let address = '';
  await expect
    .poll(() => puffin.ask('startPairing', {}).then(({ link }) => (address = link), () => ''))
    .toContain('#pair=');
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  context.setDefaultTimeout(20_000);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('textbox', { name: 'Name of this device' }).fill(`Device ${Math.random().toString(36).slice(2, 7)}`);
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.locator('#work .content').first()).toBeAttached({ timeout: 20_000 });
  return { context, page, errors };
}

const view = (page: Page) => page.locator('.content[data-focus]');
const say = async (page: Page, text: string) => {
  const box = view(page).getByRole('textbox', { name: 'Message' });
  await box.fill(text);
  await box.press('Enter');
};
/** What `act` opens in a new tab. */
async function opened(page: Page, act: () => Promise<unknown>) {
  const [tab] = await Promise.all([page.context().waitForEvent('page'), act()]);
  return tab;
}

test('a page of localhost opens on another device, reloads there by itself, and is closed in Settings', async ({ garden }) => {
  const server = await devServer();
  const browser = await chromium.launch();
  try {
    const { page, errors } = await paired(garden, browser);
    const address = `http://localhost:${server.port}/garden?bed=2#rows`;
    const button = (name = `Open localhost:${server.port} on this device`) => page.getByRole('button', { name, exact: true });
    const there = async (tab: Page, heading: string) => {
      await expect(tab.getByRole('heading')).toHaveText(heading);
      await expect(tab.locator('p')).toHaveText('/garden?bed=2#rows');
      expect(new URL(tab.url()).port).not.toBe(String(server.port)); // Through Puffin, as from another computer.
      expect(await tab.evaluate(() => window.opener === null)).toBe(true);
    };

    // From a chat, by the small button beside the link.
    await say(page, `see ${address} now`);
    const chatLink = view(page).locator('.md').getByRole('link', { name: address });
    await expect(chatLink).toBeVisible();
    await shot(page, 'local-chat');
    const first = await opened(page, () => button().click());
    await there(first, 'Four beds');
    server.change('Five beds');
    await expect(first.getByRole('heading')).toHaveText('Five beds');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The menu of the link has it too, in the place of the browser of the device, where localhost is the device.
    await chatLink.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Open in your own browser' })).toHaveCount(0);
    const second = await opened(page, () => page.getByRole('menuitem', { name: 'Open on this device' }).click());
    await there(second, 'Five beds');
    await second.close();

    // A click on the link goes on showing the page in the Browser tab, which has the button in its bar.
    await chatLink.click();
    const inBar = button('Open on this device');
    await expect(inBar).toBeVisible();
    await expect(inBar).toHaveAttribute('data-tip', 'Opens the real page in a new tab');
    await expect(view(page).getByRole('textbox', { name: 'Address' })).toHaveValue(new RegExp(`localhost:${server.port}/garden`));
    await shot(page, 'local-browser-tab');
    const third = await opened(page, () => inBar.press('Enter'));
    await there(third, 'Five beds');
    server.change('Six beds');
    await expect(third.getByRole('heading')).toHaveText('Six beds');
    // The window on the computer itself has no use for it.
    await garden.page.getByRole('button', { name: 'Open in this pane' }).first().click();
    await garden.page.getByRole('menuitem', { name: /^Browser/ }).click();
    await expect(garden.view.getByRole('textbox', { name: 'Address' })).toBeVisible();
    await expect(garden.page.getByRole('button', { name: 'Open on this device' })).toHaveCount(0);

    // Settings says which are open, on the device and on the computer, and closes them.
    await page.locator('#rail').getByRole('button', { name: 'Settings' }).click();
    await page.locator('#side').getByRole('button', { name: /^Remote/ }).click();
    const list = view(page).getByRole('list', { name: /^Pages of .+ that are open to your devices$/ });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list).toContainText(`localhost:${server.port}`);
    await expect(view(page)).toContainText('Only devices that you added can open them.');
    await list.scrollIntoViewIfNeeded();
    await shot(page, 'local-settings');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'local-settings-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await garden.page.locator('#rail').getByRole('button', { name: 'Settings' }).click();
    await garden.page.locator('#side').getByRole('button', { name: /^Remote/ }).click();
    const onMac = garden.page.getByRole('list', { name: 'Pages of this Mac that are open to your devices' });
    await expect(onMac).toContainText(`localhost:${server.port}`);
    await list.getByRole('button', { name: 'Close' }).click();
    await expect(onMac).toHaveCount(0);
    await expect(list).toHaveCount(0);
    await expect(view(page).getByRole('heading', { name: 'Remote', exact: true })).toBeFocused();
    await expect(view(page)).not.toContainText('Only devices that you added can open them.');
    await expect(third.reload().then(() => third.getByRole('heading', { name: 'Six beds' }).count(), () => 0)).resolves.toBe(0);
    await first.close();
    await third.close();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await server.stop();
  }
});

test('what goes wrong is said, a browser that keeps tabs away gets a button, and a phone has it in the menu', async ({ garden }) => {
  const server = await devServer();
  const browser = await chromium.launch();
  try {
    const { context, page, errors } = await paired(garden, browser);
    const address = `http://localhost:${server.port}/garden?bed=2#rows`;
    await say(page, `see ${address} now`);
    const small = page.getByRole('button', { name: `Open localhost:${server.port} on this device` });
    await expect(small).toBeVisible();

    // Nothing answers: the tab that opened goes away again, and Puffin says why.
    await server.stop();
    const empty = await opened(page, () => small.click());
    const dialog = page.getByRole('dialog', { name: `Cannot open localhost:${server.port}` });
    await expect(dialog).toContainText(`answers on port ${server.port}.`);
    await expect.poll(() => empty.isClosed()).toBe(true);
    await shot(page, 'local-nothing-there');
    await server.start();
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeFocused();
    const again = await opened(page, () => dialog.getByRole('button', { name: 'Try again' }).press('Enter'));
    await expect(again.getByRole('heading')).toHaveText('Four beds');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await again.close();

    // No tab at the click: one more tap, on a button that is there when the address is.
    await page.evaluate(() => {
      const open = window.open.bind(window);
      window.open = (url, ...rest) => (url === '' ? null : open(url, ...rest));
    });
    await small.click();
    const ready = page.getByRole('dialog', { name: `Open localhost:${server.port}` });
    const go = ready.getByRole('button', { name: 'Open the page' });
    await expect(go).toBeFocused();
    await shot(page, 'local-ready');
    const tapped = await opened(page, () => go.press('Enter'));
    await expect(tapped.getByRole('heading')).toHaveText('Four beds');
    await expect(ready).toHaveCount(0);
    await expect(small).toBeFocused();
    await tapped.close();
    expect(errors).toEqual([]);
    await context.close();

    // A phone: the link opens the Browser tab, and the button is in the menu of its bar.
    const phone = await paired(garden, browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await phone.page.getByText(/^see http/).first().click();
    const link = view(phone.page).locator('.md').getByRole('link', { name: address });
    const beside = view(phone.page).getByRole('button', { name: `Open localhost:${server.port} on this device` });
    await expect(beside).toBeVisible();
    await shot(phone.page, 'local-phone-chat');
    await link.click();
    await view(phone.page).getByRole('button', { name: 'More for this page' }).click();
    const item = phone.page.getByRole('menuitem', { name: 'Open on this device' });
    await expect(item).toContainText('Opens the real page in a new tab');
    await shot(phone.page, 'local-phone-menu');
    const onPhone = await opened(phone.page, () => item.click());
    await expect(onPhone.getByRole('heading')).toHaveText('Four beds');
    server.change('Seven beds');
    await expect(onPhone.getByRole('heading')).toHaveText('Seven beds');
    expect(phone.errors).toEqual([]);
  } finally {
    await browser.close();
    await server.stop();
  }
});

test('the port of a program that runs has the button too, and without a connection it waits', async ({ garden }) => {
  const browser = await chromium.launch();
  try {
    await garden.say('leave running');
    const onMac = garden.view.locator('.programs').getByRole('link');
    await expect(onMac).toHaveText([/^localhost:\d+$/]);
    const port = Number((await onMac.innerText()).split(':')[1]);
    await expect(garden.view.locator('.programs .openhere')).toHaveCount(0);

    const { page, context, errors } = await paired(garden, browser);
    // The socket of the page goes through the test, which can cut it, and hold back what it asks to open.
    let isCut = false;
    let isHeld = false;
    let cut = () => {};
    await page.routeWebSocket(/\/socket$/, (socket) => {
      if (isCut) return void socket.close();
      const computer = socket.connectToServer();
      socket.onMessage((message) => void (isHeld && String(message).includes('openLocal') ? null : computer.send(message)));
      cut = () => void socket.close();
    });
    await page.reload();
    await page.locator('#rail').getByRole('button', { name: 'Projects and chats' }).click();
    await page.locator('#side').getByRole('button', { name: 'leave running', exact: true }).click();
    const programs = view(page).locator('.programs');
    const button = programs.getByRole('button', { name: `Open localhost:${port} on this device` });
    await expect(button).toBeVisible();
    const tab = await opened(page, () => button.press('Enter'));
    await expect(tab.locator('body')).toHaveText('Hello garden');
    await shot(page, 'local-program');
    await tab.close();

    // While the computer takes its time, closing the dialog says that the port can still open.
    isHeld = true;
    const waiting = await opened(page, () => button.click());
    const asking = page.getByRole('dialog', { name: `Opening localhost:${port}` });
    await expect(asking).toContainText(`localhost:${port} can still become open to your devices. You can close it in Settings, Remote.`);
    await shot(page, 'local-asking');
    await asking.getByRole('button', { name: 'Close' }).click();
    await expect(asking).toHaveCount(0);
    await expect.poll(() => waiting.isClosed()).toBe(true);
    await expect(button).toBeFocused();
    isHeld = false;

    isCut = true;
    cut();
    await expect(page.locator('.connection')).toContainText('does not answer');
    await button.click();
    const dialog = page.getByRole('dialog', { name: `Cannot open localhost:${port}` });
    await expect(dialog).toContainText('There is no connection to');
    await expect(dialog.getByRole('button', { name: 'Try again' })).toHaveAttribute('aria-disabled', 'true');
    await shot(page, 'local-offline');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(button).toBeFocused();
    expect(errors).toEqual([]);
    await context.close();
    await garden.view.locator('.programs').getByRole('button', { name: /^Stop / }).click();
  } finally {
    await browser.close();
  }
});
