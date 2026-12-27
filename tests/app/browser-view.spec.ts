import type { Method, Params } from '../../src/protocol/index.ts';
import { expect, pause, quoted, test, type Browsing, type Global } from './browsing.ts';

// Where a real page lies in the window: exactly in its tab, and never over something of Puffin.

/** The page that is shown, if there is one. The view of the window itself comes first. */
const views = (web: Browsing) =>
  web.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const factor = window.webContents.getZoomFactor();
    return window.contentView.children
      .filter((one) => (one as Electron.WebContentsView).webContents !== window.webContents && one.getVisible())
      .map((one) => Object.values(one.getBounds()).map((value) => Math.round(value / factor)));
  });
const place = (web: Browsing, of = '.content[data-focus] .webbody') =>
  web.window.locator(of).evaluate((one) => {
    const { x, y, width, height } = one.getBoundingClientRect();
    return [x, y, width, height].map(Math.round);
  });
const isInPlace = (web: Browsing, of?: string) =>
  expect
    .poll(async () => {
      const [[shown], wanted] = [await views(web), await place(web, of)];
      return shown ? Math.max(...shown.map((value, at) => Math.abs(value - wanted[at]!))) : 'hidden';
    })
    .toBeLessThanOrEqual(1);
const isAway = (web: Browsing) => expect.poll(() => views(web)).toEqual([]);
/** Not only for the moment in which things move. */
async function staysAway(web: Browsing) {
  await pause(1000);
  expect(await views(web)).toEqual([]);
}

/** So that the sidebar lies over the panes. The window itself does not get that small, but everything in it can be larger. */
async function makeNarrow(web: Browsing) {
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(720, 700));
  for (let step = 0; step < 4; step++) await command(web, 'zoom in');
  await expect.poll(() => web.window.evaluate(() => innerWidth)).toBeLessThan(580);
}

async function command(web: Browsing, text: string) {
  await web.window.keyboard.press('Meta+k');
  await web.window.keyboard.type(text);
  await web.window.keyboard.press('Enter');
}

test('a real page lies exactly in its tab, and makes way for everything that floats or moves', async ({ web }) => {
  const { window } = web;
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900));
  await command(web, 'open a browser');
  await window.getByRole('textbox', { name: 'Address' }).fill(web.near("/run?document.title='Garden';document.body.style.background='green'"));
  await window.keyboard.press('Enter');
  await expect(window.getByRole('tab', { name: 'Garden' })).toBeVisible();
  await isInPlace(web);

  // The palette, with a picture of the page beneath it.
  await window.keyboard.press('Meta+k');
  await isAway(web);
  await expect(window.locator('.webbody .still')).toHaveAttribute('src', /^data:image\/jpeg/);
  await window.keyboard.press('Escape');
  await isInPlace(web);

  // What does not touch it leaves it alone.
  await window.locator('.webbar').getByRole('button', { name: 'Load again' }).hover();
  await expect(window.locator('.tip')).toBeVisible();
  await isInPlace(web);

  for (const text of ['zoom in', 'zoom in', 'actual size', 'sidebar', 'sidebar']) {
    await command(web, text);
    await isInPlace(web);
  }

  for (let turn = 0; turn < 2; turn++) {
    for (const key of ['Control+b', 'z', 'Escape']) await window.keyboard.press(key);
    await isInPlace(web);
  }

  // Behind another tab.
  await command(web, 'appearance');
  await isAway(web);
  await window.getByRole('tab', { name: 'Garden' }).click();
  await isInPlace(web);

  // In a narrow window the sidebar lies over the panes.
  await makeNarrow(web);
  const isOpen = () => window.evaluate(() => !document.body.classList.contains('noside'));
  if (await isOpen()) await command(web, 'sidebar');
  await isInPlace(web);
  await command(web, 'sidebar');
  await staysAway(web);
  await command(web, 'sidebar');
  await isInPlace(web);

  await window.getByRole('tab', { name: 'Garden' }).press('Delete');
  await isAway(web);
});

test('in a narrow window a real page does not lie over the open sidebar, also straight after a restart', async ({ web }) => {
  const { window } = web;
  await command(web, 'open a browser');
  await window.getByRole('textbox', { name: 'Address' }).fill(web.near("/run?document.title='Garden'"));
  await window.keyboard.press('Enter');
  await expect(window.getByRole('tab', { name: 'Garden' })).toBeVisible();
  await makeNarrow(web);
  if (await window.evaluate(() => document.body.classList.contains('noside'))) await command(web, 'sidebar');
  await staysAway(web);
  await window.reload();
  await expect(window.locator('.webbody')).toBeVisible();
  await expect(window.getByRole('tab', { name: 'Garden' })).toBeVisible();
  await staysAway(web);
  await command(web, 'sidebar');
  await isInPlace(web);
});

test('a real page has the corners of its place, also after another theme', async ({ web }) => {
  const { window } = web;
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900));
  await command(web, 'open a browser');
  await window.getByRole('textbox', { name: 'Address' }).fill(web.near("/run?document.title='Garden'"));
  await window.keyboard.press('Enter');
  await isInPlace(web);
  // Electron does not tell which corners a view has.
  await web.app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows()[0]!;
    const page = main.contentView.children.find((one) => (one as Electron.WebContentsView).webContents !== main.webContents && one.getVisible())!;
    const set = page.setBorderRadius.bind(page);
    page.setBorderRadius = (radius) => {
      Object.assign(globalThis, { corners: radius });
      set(radius);
    };
  });
  const corners = () => web.app.evaluate(() => (globalThis as { corners?: number }).corners);
  await command(web, 'zoom in');
  await isInPlace(web);
  const factor = await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor());
  await expect.poll(corners).toBe(Math.round(14 * factor));
  await command(web, 'ledger');
  await isInPlace(web);
  await expect.poll(corners).toBe(0);
});

test('point in a real page: the outline is where the element is, also when the window is zoomed', async ({ web }) => {
  const { window } = web;
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900));
  await command(web, 'open a browser');
  await window.getByRole('textbox', { name: 'Address' }).fill(web.near(`/run?${quoted("document.title='Garden';document.body.innerHTML='<button style=\"position:fixed;left:120px;top:200px;width:160px;height:40px\">Share</button>'")}`));
  await window.keyboard.press('Enter');
  await expect(window.getByRole('tab', { name: 'Garden' })).toBeVisible();
  for (const zoom of [1, 1.25]) {
    if (zoom > 1) await command(web, 'zoom in');
    await isInPlace(web);
    const factor = await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor());
    await window.getByRole('button', { name: 'Point' }).click();
    const [page] = (await web.ask('pages', {})).pages;
    await expect.poll(async () => (await web.state(page!.id)).isPointing).toBe(true);
    await isInPlace(web);
    await web.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((one) => one.getURL().includes('/run'))!.sendInputEvent({ type: 'mouseMove', x: 150, y: 220 }));
    await pause(200);
    await web.app.evaluate(({ webContents }) => {
      const page = webContents.getAllWebContents().find((one) => one.getURL().includes('/run'))!;
      for (const type of ['mouseDown', 'mouseUp'] as const) page.sendInputEvent({ type, x: 150, y: 220, button: 'left', clickCount: 1 });
    });
    await expect(window.locator('.pin')).toContainText('Share');
    await isAway(web);
    const at = await window.locator('.frozen').evaluate((one) => {
      const [frame, mark, picture] = [one, one.querySelector('.outline')!, one.querySelector('img')!].map((each) => each.getBoundingClientRect());
      return { left: mark!.left - frame!.left, top: mark!.top - frame!.top, width: mark!.width, fills: Math.abs(picture!.height - frame!.height) <= 2 };
    });
    expect(at.fills).toBe(true);
    expect(Math.abs(at.left * factor - 120)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(at.top * factor - 200)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(at.width * factor - 160)).toBeLessThanOrEqual(1.5);
    await window.keyboard.press('Escape');
    await isInPlace(web);
  }
});

test('a real page has the corners of its tab, round or square', async ({ web }) => {
  await web.app.evaluate(({ BrowserWindow, WebContentsView }) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900);
    const all = ((globalThis as { radii?: number[] }).radii = [] as number[]);
    const set: (this: Electron.WebContentsView, radius: number) => void = Reflect.get(WebContentsView.prototype, 'setBorderRadius');
    WebContentsView.prototype.setBorderRadius = function (radius) {
      all.push(radius);
      set.call(this, radius);
    };
  });
  const last = () => web.app.evaluate(() => (globalThis as { radii?: number[] }).radii!.at(-1));
  await command(web, 'open a browser');
  await web.window.getByRole('textbox', { name: 'Address' }).fill(web.near("/run?document.title='Garden'"));
  await web.window.keyboard.press('Enter');
  await isInPlace(web);
  await expect.poll(last).toBe(14);
  await command(web, 'ledger');
  await expect.poll(last).toBe(0);
  await isInPlace(web);
});

test('from inside a real page: a click makes its pane the active one, and Command K, the pane keys and F6 lead out of it', async ({ web }) => {
  const { window } = web;
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900));
  await command(web, 'open a browser');
  await window.getByRole('textbox', { name: 'Address' }).fill(web.near(`/run?${quoted("document.title='Garden';document.body.innerHTML='<input autofocus>';self.keys=[];addEventListener('keydown',(e)=>keys.push(e.key))")}`));
  await window.keyboard.press('Enter');
  await expect(window.getByRole('tab', { name: 'Garden' })).toBeVisible();
  await isInPlace(web);
  const { id } = (await web.ask('pages', {})).pages[0]!;
  const press = (keyCode: string, ...modifiers: string[]) =>
    web.app.evaluate(({ webContents }, [keyCode, modifiers]) => {
      const page = webContents.getAllWebContents().find((one) => one.getURL().includes('/run'))!;
      for (const type of ['keyDown', 'keyUp'] as const) page.sendInputEvent({ type, keyCode, modifiers: modifiers as never });
    }, [keyCode, modifiers] as const);
  const isPageActive = window.locator('.content[data-focus] .webbody');
  const strip = window.locator('.keystrip');

  await command(web, 'split right');
  await expect(isPageActive).toHaveCount(0);
  await isInPlace(web, '.webbody');
  await window.keyboard.press('Control+b');
  await expect(strip).toBeVisible();
  await web.click(id);
  await expect(isPageActive).toBeFocused();
  await expect(strip).toHaveCount(0); // As after a click anywhere else.

  await press('A');
  await press('K', 'meta');
  await expect(window.getByRole('combobox')).toBeFocused();
  await window.keyboard.press('Escape');
  await expect(isPageActive).toBeFocused();
  await press('B', 'control');
  await expect(strip).toBeVisible();
  await window.keyboard.press('Escape');
  await expect(isPageActive).toBeFocused();
  await press('F6');
  await expect(isPageActive).not.toBeFocused();
  expect(await web.inside(id, 'keys.join()')).toMatch(/^a$/i);

  // With Option, a Mac makes another character of the key.
  await command(web, 'keyboard');
  await window.getByRole('button', { name: /^Change/ }).click();
  await window.keyboard.press('Control+Alt+g');
  await window.getByRole('tab', { name: 'Garden' }).click();
  await isInPlace(web, '.webbody');
  await web.click(id);
  await expect(isPageActive).toBeFocused();
  // No key that a test can send has another character than its place, so the app hears of it as from a Mac.
  const isKept = await web.app.evaluate(({ webContents }) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL().includes('/run'))!;
    let isKept = false;
    page.emit('before-input-event', { preventDefault: () => (isKept = true) }, { type: 'keyDown', key: '©', code: 'KeyG', isAutoRepeat: false, shift: false, control: true, alt: true, meta: false });
    return isKept;
  });
  expect(isKept).toBe(true);
  await expect(strip).toBeVisible();
});

/** Of the pages that there still are, whether each is on the window. One that is only hidden can come back with its chat. */
const everyView = (web: Browsing) =>
  web.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    return window.contentView.children.filter((one) => (one as Electron.WebContentsView).webContents !== window.webContents).map((one) => one.getVisible());
  });

async function trust({ window }: Browsing) {
  await expect(window.locator('.trust')).toBeVisible();
  await window.waitForTimeout(700); // Until it stands there long enough to be read. A yes before that does not count.
  await window.getByRole('button', { name: 'Trust this folder' }).click();
  await expect(window.locator('.trust')).toHaveCount(0);
}

async function startChat({ window }: Browsing) {
  await window.getByRole('textbox', { name: 'Message' }).fill('hello there');
  await window.keyboard.press('Enter');
  await expect(window.locator('.bubble')).toHaveCount(1);
  await expect(window.getByText(/^Worked for/).last()).toBeVisible({ timeout: 20_000 });
}

/** With `isHere` in the pane of the chat, and else beside it where there is room. */
async function openGarden(web: Browsing, isHere = false) {
  const { window } = web;
  if (isHere) {
    await window.locator('.pane').getByRole('button', { name: 'Open in this pane' }).click();
    await window.getByRole('menuitem', { name: /Shared with “hello there”/ }).click();
  } else await command(web, 'open a browser');
  await window.getByRole('textbox', { name: 'Address' }).fill(web.near("/run?document.title='Garden'"));
  await window.keyboard.press('Enter');
  await expect(window.getByRole('tab', { name: 'Garden' })).toBeVisible();
  await isInPlace(web);
}

test('a page never stays on the window after its chat was removed, whichever way', async ({ web }) => {
  const { window } = web;
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1100, 700));
  const chat = window.locator('#side').getByRole('button', { name: /hello there/ }).first();
  const remove = window.getByRole('menuitem', { name: /^Remove/ });

  // The menu covers the page, so it is just leaving when its tab goes.
  const ways: [string, () => Promise<void>][] = [
    ['by the pointer', async () => {
      await chat.click({ button: 'right' });
      await remove.click();
    }],
    ['at once, before its picture is there', async () => {
      await chat.click({ button: 'right' });
      await remove.evaluate((one: HTMLElement) => one.click());
    }],
    ['by the keyboard', async () => {
      await chat.focus();
      await window.keyboard.press('Delete');
    }],
  ];
  if (await window.evaluate(() => document.body.classList.contains('noside'))) await command(web, 'sidebar');
  await trust(web);
  for (const [name, way] of ways) {
    await startChat(web);
    await openGarden(web, true);
    await expect(window.locator('.pane'), name).toHaveCount(1);
    await way();
    await expect(window.getByRole('tab', { name: 'Garden' }), name).toHaveCount(0);
    // At once, and not only when the chat cannot be brought back any more.
    await expect.poll(async () => (await everyView(web)).at(-1), { message: name, timeout: 1500 }).toBe(false);
    await staysAway(web);
  }
});

test('the app takes a page off the window itself when its chat is gone, also when the window forgets it', async ({ web }) => {
  const { window } = web;
  await trust(web);
  await startChat(web);
  const chatId = (await window.locator('#side [data-chat]').first().getAttribute('data-chat'))!;
  const request = <M extends Method>(method: M, params: Params<M>) =>
    window.evaluate(([method, params]) => (globalThis as Global).puffin.request(method as Method, params as never).then(({ ok }) => ok), [method as string, params as unknown] as const);
  const show = async (of: string | null) => {
    const { page } = await web.ask('open', { projectId: web.p, chatId: of });
    await web.ask('place', { pageId: page.id, at: { x: 500, y: 200, width: 300, height: 300 } });
  };

  // No tab has these, so nothing in the window takes them away.
  await show(chatId);
  await show(null);
  expect(await everyView(web)).toEqual([true, true]);
  expect(await request('removeChat', { chatId })).toBe(true);
  await expect.poll(() => everyView(web), { timeout: 1500 }).toEqual([false, true]);
  expect(await request('setPlugin', { pluginId: 'browser', isOn: false })).toBe(true);
  await expect.poll(async () => (await everyView(web)).filter(Boolean), { timeout: 1500 }).toEqual([]);
});

test('a page is gone from the window when its tab, its pane or the plugin goes, also while something moves', async ({ web }) => {
  const { window } = web;
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1100, 700));
  const garden = window.getByRole('tab', { name: 'Garden' });
  const paneKey = async (key: string) => {
    await window.keyboard.press('Control+b');
    await window.keyboard.press(key);
  };
  const ways: [string, () => Promise<unknown>][] = [
    ['close by the palette, which lies over it', () => command(web, 'close this tab')],
    ['close by the pane key', () => paneKey('x')],
    ['straight after the palette went', async () => {
      await window.keyboard.press('Meta+k');
      await window.keyboard.press('Escape');
      await paneKey('x');
    }],
    ['to and fro, and then away', async () => {
      for (const key of ['[', ']', '[', ']']) await paneKey(key);
      await paneKey('x');
    }],
    ['with a crash while the palette lies over it', async () => {
      await window.keyboard.press('Meta+k');
      await web.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((one) => one.getTitle() === 'Garden')!.forcefullyCrashRenderer());
      await window.keyboard.press('Escape');
      await isAway(web);
      await garden.click();
      await paneKey('x');
    }],
  ];
  for (const [name, way] of ways) {
    await openGarden(web);
    await way();
    await expect(garden, name).toHaveCount(0);
    await expect.poll(() => everyView(web), { message: name }).toEqual([]);
    await staysAway(web);
  }

  // In a pane of its own, which goes with its last tab.
  await command(web, 'split right');
  await openGarden(web);
  await paneKey('x');
  await expect.poll(() => everyView(web)).toEqual([]);

  await openGarden(web);
  await window.evaluate(() => (globalThis as Global).puffin.request('setPlugin', { pluginId: 'browser', isOn: false }));
  await isAway(web);
  await staysAway(web);
  await expect.poll(() => everyView(web)).toEqual([]);
});
