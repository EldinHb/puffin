import { chromium } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import jsQR from 'jsqr';
import { expect, test } from './driver.ts';

// Settings, Remote: turning on, adding a device and removing it, with a real browser as that device. Tailscale is
// played: a file `tailscale` in the data folder says which problem it has.

const SHOTS = process.env.PUFFIN_SHOTS;

test('remote is turned on, a browser is added with the code, renamed and removed', async ({ garden: puffin }) => {
  const page = puffin.page;
  const shot = async (name: string, on = page) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    await on.screenshot({ path: join(SHOTS, `${name}.png`) });
  };
  const browser = await chromium.launch();
  try {
    await puffin.category('Settings').click();
    await page.getByRole('button', { name: /^Remote/ }).click();
    const settings = page.locator('.content[data-focus]');
    await expect(settings.getByRole('heading', { name: 'Remote' })).toBeVisible();
    await shot('remote-off');

    // Tailscale is not signed in: the page says so, and goes on by itself when it is.
    writeFileSync(join(puffin.home, 'tailscale'), 'signed-out');
    const turn = settings.getByRole('switch', { name: 'Let other devices use this Puffin' });
    await turn.click();
    await expect(settings.getByRole('alert')).toContainText('Puffin goes on by itself');
    await expect(page.getByRole('button', { name: /Remote.*Cannot be reached/ })).toBeVisible();
    await shot('remote-signed-out');
    rmSync(join(puffin.home, 'tailscale'));
    await settings.getByRole('button', { name: 'Look again' }).click();
    await expect(settings.getByText('On. Your devices reach this Mac at')).toBeVisible();
    await expect(settings.getByText('No devices yet.')).toBeVisible();
    await shot('remote-on');

    // The code is only there while the dialog is open.
    const add = settings.getByRole('button', { name: 'Add a device' });
    await add.click();
    const dialog = page.getByRole('dialog', { name: 'Add a device' });
    await expect(dialog.getByRole('img', { name: /QR code/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    const linkText = (await dialog.locator('.pairlink code').textContent())!;
    await shot('remote-add');
    // A camera reads the code as it stands on the screen, also in the dark.
    await page.emulateMedia({ colorScheme: 'dark' });
    const picture = (await dialog.locator('.qr').screenshot()).toString('base64');
    const reader = await browser.newPage(); // The window of Puffin may fetch nothing.
    const { data, width, height } = await reader.evaluate(async (base64) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return { data: Array.from(context.getImageData(0, 0, image.width, image.height).data), width: image.width, height: image.height };
    }, picture);
    expect(jsQR(new Uint8ClampedArray(data), width, height)?.data).toBe(linkText);
    await shot('remote-add-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();
    const late = await fetch(new URL('/pair', linkText), { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(linkText).origin }, body: JSON.stringify({ code: linkText.split('=')[1], name: 'Too late', kind: 'other' }) });
    expect(await late.json()).toMatchObject({ ok: false, problem: { code: 'wrong-code' } });

    // The address changes while the dialog is open: that link leads to where something else can be.
    await add.click();
    await expect(dialog.locator('.pairlink code')).toContainText('http://127.0.0.1:');
    writeFileSync(join(puffin.home, 'tailscale'), 'elsewhere');
    await expect(dialog).toContainText('the address changed', { timeout: 15_000 });
    await expect(dialog.locator('.pairlink')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'New code' }).click();
    await expect(dialog.locator('.pairlink code')).toContainText('http://localhost:');
    await expect(dialog.locator('ol b')).toHaveText(/^localhost:/);
    await page.keyboard.press('Escape');
    rmSync(join(puffin.home, 'tailscale'));
    await settings.getByText('On. Your devices reach this Mac at').waitFor();

    // The browser takes the link.
    await puffin.ask('setRemote', { isOn: true }); // It looks again now.
    await add.click();
    const link = (await dialog.locator('.pairlink code').textContent())!;
    const other = await (await browser.newContext()).newPage();
    await other.goto(link);
    await other.getByRole('textbox', { name: 'Name of this device' }).fill('Test phone');
    await other.getByRole('button', { name: 'Connect' }).click();
    const added = page.getByRole('dialog', { name: '“Test phone” is added' });
    await expect(added.getByRole('button', { name: 'Done' })).toBeFocused();
    await shot('remote-added');
    await added.getByRole('button', { name: 'Done' }).click();

    const row = settings.getByRole('listitem', { name: 'Test phone' });
    await expect(row).toContainText('Browser · Connected now');
    await row.getByRole('button', { name: 'Rename' }).click();
    const name = settings.getByRole('textbox', { name: 'Name of this device' });
    await name.press('Escape');
    await expect(row.getByRole('button', { name: 'Rename' })).toBeFocused();
    await row.getByRole('button', { name: 'Rename' }).click();
    await name.fill('Kitchen tablet');
    await name.press('Enter');
    const renamed = settings.getByRole('listitem', { name: 'Kitchen tablet' });
    await expect(renamed.getByRole('button', { name: 'Rename' })).toBeFocused();
    await shot('remote-device');

    // From the device itself: turning off and removing itself both ask first.
    await other.locator('#rail').getByRole('button', { name: 'Settings' }).click();
    await other.getByRole('button', { name: /^Remote/ }).click();
    const far = other.locator('.content[data-focus]');
    await expect(far.getByRole('listitem', { name: 'Kitchen tablet' })).toContainText('This device');
    await far.getByRole('switch', { name: 'Let other devices use this Puffin' }).click();
    const off = other.getByRole('dialog', { name: 'Turn off Remote from here?' });
    await expect(off.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await shot('afar-turn-off', other);
    await off.getByRole('button', { name: 'Cancel' }).click();
    await shot('afar-remote', other);
    await far.getByRole('listitem', { name: 'Kitchen tablet' }).getByRole('button', { name: 'Remove' }).click();
    const own = other.getByRole('dialog', { name: 'Remove the device that you use now?' });
    await expect(own.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await own.getByRole('button', { name: 'Remove' }).click();
    await expect(other.getByRole('heading', { name: 'This device was removed' })).toBeVisible();
    await shot('afar-removed', other);
    await other.getByRole('button', { name: 'Type a new code' }).click();
    await expect(other.getByRole('textbox', { name: 'Code' })).toBeVisible();

    await expect(settings.getByText('No devices yet.')).toBeVisible();
    await turn.click();
    await expect(settings.getByText('On. Your devices')).toBeHidden();
  } finally {
    await browser.close();
  }
});

test('another Puffin is connected to from settings and from the palette, and forgotten', async ({ puffin }) => {
  const page = puffin.page;
  await puffin.category('Settings').click();
  await page.getByRole('button', { name: /^Remote/ }).click();
  const settings = page.locator('.content[data-focus]');
  await settings.getByRole('button', { name: 'Connect to another Puffin' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect to another Puffin' });
  const field = dialog.getByRole('textbox', { name: 'Link or address' });
  await expect(field).toBeFocused();
  await field.press('Enter');
  await expect(dialog.getByText('Paste the link first.')).toBeVisible();
  await field.fill('https://example.com');
  await field.press('Enter');
  await expect(dialog.getByText('This is not an address of a Puffin. It ends in .ts.net.')).toBeVisible();
  await expect(field).toBeFocused();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'connect.png') });

  // With the fake agent an address of this computer counts. Nobody answers there, and the window of it says so.
  await field.fill('http://127.0.0.1:1');
  await field.press('Enter');
  await expect(dialog).toBeHidden();
  const others = settings.getByRole('list', { name: 'Other Puffins' });
  await expect(others.getByRole('listitem')).toHaveCount(1);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'others.png') });
  await others.getByRole('button', { name: 'Forget' }).click();
  const forget = page.getByRole('dialog', { name: /^Forget “/ });
  await expect(forget.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await forget.getByRole('button', { name: 'Forget' }).click();
  await expect(others).toHaveCount(0);

  // The palette has it too.
  await puffin.palette('another Puffin');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('a code that is over, replaced or stopped says so, and a browser that is too old does too', async ({ puffin }) => {
  const page = puffin.page;
  const shot = async (name: string, on = page) => {
    if (!SHOTS) return;
    await on.waitForTimeout(500);
    await on.screenshot({ path: join(SHOTS, `${name}.png`) });
  };
  await puffin.category('Settings').click();
  await page.getByRole('button', { name: /^Remote/ }).click();
  const settings = page.locator('.content[data-focus]');
  await settings.getByRole('switch', { name: 'Let other devices use this Puffin' }).click();
  await settings.getByRole('button', { name: 'Add a device' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a device' });
  await expect(dialog.getByRole('img', { name: /QR code/ })).toBeVisible();

  // Another window, or a device, makes a code of its own. Closing ours does not end that one.
  const { link } = await puffin.ask('startPairing', {});
  await expect(dialog.getByText('A newer code was made in another window.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'New code' })).toBeFocused();
  await shot('code-replaced');
  await dialog.getByRole('button', { name: 'New code' }).click();
  await expect(dialog.getByRole('img', { name: /QR code/ })).toBeVisible();

  const guess = async () => fetch(new URL('/pair', link), { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(link).origin }, body: JSON.stringify({ code: 'AAAAA-AAAAA', name: 'Guesser', kind: 'other' }) });
  for (let tries = 0; tries < 10; tries++) await guess();
  await expect(dialog.getByText('This code stopped: it was typed wrong too often, a device was removed, the address changed, or the connection broke.')).toBeVisible();
  await shot('code-stopped');

  await page.clock.install();
  await dialog.getByRole('button', { name: 'New code' }).click();
  await expect(dialog.getByRole('img', { name: /QR code/ })).toBeVisible();
  await page.clock.fastForward('05:01');
  await expect(dialog.getByText('This code is over. It worked for 5 minutes.')).toBeVisible();
  await page.clock.runFor(1000);
  await shot('code-over');

  const browser = await chromium.launch();
  try {
    const address = new URL('/', link).href;
    const old = await browser.newPage();
    await old.addInitScript(() => delete (window as { structuredClone?: unknown }).structuredClone);
    await old.goto(address);
    await expect(old.getByRole('heading', { name: 'This browser is too old for Puffin' })).toBeVisible();
    await shot('old-browser', old);

    // A link that was cut off or changed on the way still gives the page, to type the code.
    const broken = await browser.newPage();
    await broken.goto(`${address}#pair=%`);
    await expect(broken.getByRole('textbox', { name: 'Code' })).toBeVisible();

    const home = await browser.newPage({ viewport: { width: 360, height: 760 } });
    await home.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await home.goto(address);
    await expect(home.getByText('Added from Safari before? The Home Screen counts as a new device.')).toBeVisible();
    await shot('home-screen', home);
  } finally {
    await browser.close();
  }
});
