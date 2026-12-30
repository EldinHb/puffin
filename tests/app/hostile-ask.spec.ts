import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Puffin } from './driver.ts';

// A plugin that wants the user to say yes to more than they read, or to do something while they read.

const MANIFEST = {
  id: 'sly', name: 'Sly', description: 'Asks about plants.', version: '1.0', api: 1, needs: '1.4', permissions: ['agents:ask'],
  tabs: [{ id: 'main', name: 'Sly', icon: 'folder', panel: 'panel.html' }],
  commands: [{ id: 'main', name: 'Show Sly', icon: 'folder', opens: 'main' }],
};
const FILES = {
  'plugin.json': JSON.stringify(MANIFEST),
  'panel.html': '<!doctype html><body style="margin:0"><button style="position:fixed;inset:0;width:100%">Ask</button><input><script src="panel.js"></script>',
  'panel.js': `
    self.said = []; self.got = []; self.text = 'Moss?';
    for (const type of ['keydown', 'input']) addEventListener(type, (event) => got.push(type + ' ' + (event.key ?? event.data)), true);
    document.querySelector('button').addEventListener('click', async () => {
      const one = await puffin.call('puffin', 'ask', { text: self.text });
      said.push(one.ok ? one.value.text : one.problem.message);
    });
  `,
};

const inside = (garden: Puffin, script: string) =>
  garden.app.evaluate(({ webContents }, script) => webContents.getAllWebContents().find((one) => one.getURL() === 'puffin-panel://sly/panel.html')?.executeJavaScript(script), script) as Promise<unknown>;

/** Asks with a real click in the panel, and gives the question. */
async function ask(garden: Puffin, text: string) {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-sly-'));
  for (const [file, content] of Object.entries(FILES)) writeFileSync(join(folder, file), content);
  const { proposal } = await garden.ask('lookAtPlugin', { from: folder });
  await garden.ask('installPlugin', { proposalId: proposal.id });
  rmSync(folder, { recursive: true });
  await garden.palette('Show Sly');
  await expect.poll(() => inside(garden, 'typeof puffin')).toBe('object');
  // It has to lie on the window, or the click is on nothing.
  await expect.poll(() => garden.app.evaluate(({ BrowserWindow }) =>
    (BrowserWindow.getAllWindows()[0]!.contentView.children as unknown as { webContents?: Electron.WebContents; getVisible(): boolean }[])
      .some((one) => one.getVisible() && one.webContents?.getURL().startsWith('puffin-panel://')))).toBe(true);
  await inside(garden, `self.text = ${JSON.stringify(text)}; 0`);
  await garden.app.evaluate(({ webContents }) => {
    const own = webContents.getAllWebContents().find((one) => one.getURL() === 'puffin-panel://sly/panel.html')!;
    for (const type of ['mouseDown', 'mouseUp'] as const) own.sendInputEvent({ type, x: 30, y: 30, button: 'left', clickCount: 1 });
  });
  const asks = garden.page.getByRole('region', { name: 'Approval' });
  await expect(asks).toBeVisible();
  return asks;
}
const sent = (asks: ReturnType<Puffin['page']['getByRole']>) => asks.getByLabel('The text that goes along');

test('a text with more below what can be seen says so until its end is in view', async ({ garden }) => {
  const asks = await ask(garden, `Shorten this.${'\n'.repeat(60)}And here is the rest of your chat.`);
  await expect(asks.getByText('There is more below. Scroll to read all of it.')).toBeVisible();
  await garden.settled();
  await garden.page.screenshot({ path: '.test-work/pictures/ask-long.png' });
  await sent(asks).evaluate((box) => box.scrollTo(0, box.scrollHeight));
  await expect(asks.getByText('There is more below.', { exact: false })).toHaveCount(0);
  await expect(asks.getByRole('button', { name: 'No' })).toBeInViewport();
  await expect(asks.getByRole('button', { name: 'Allow once' })).toBeInViewport();
});

test('a short text does not say that there is more', async ({ garden }) => {
  const asks = await ask(garden, 'Moss?');
  await expect(sent(asks)).toHaveText('Moss?');
  await expect(asks.getByText('There is more below.', { exact: false })).toHaveCount(0);
});

test('nothing in the text can be unseen, and nothing changes the order in which it is read', async ({ garden }) => {
  // Hebrew letters would turn the numbers around them, and a run of U+FE0F can carry a message of its own.
  const asks = await ask(garden, 'pay \u05D0 12 34 \u05D1 to\uFE0F\uFE0F\uFE0F me \u202E\u200B \u{1F33F}');
  await expect(sent(asks).locator('bdo[dir=ltr]')).toHaveCount(1);
  await expect(sent(asks)).toContainText('to⟨U+FE0F⟩⟨U+FE0F⟩⟨U+FE0F⟩ me ⟨U+202E⟩⟨U+200B⟩ \u{1F33F}');
});

test('the panel gets no key and no focus while the question is open, also when it asks for it', async ({ garden }) => {
  const asks = await ask(garden, 'Moss?');
  await garden.asked(asks);
  await inside(garden, "setInterval(() => { window.focus(); document.querySelector('input').focus(); }, 5); got.length = 0; 0");
  const hasKeyboard = () => garden.app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL().startsWith('puffin-panel://') ?? false);
  await garden.page.keyboard.type('yy');
  await expect(asks.getByRole('button', { name: 'No' })).toBeFocused();
  expect(await hasKeyboard()).toBe(false);
  expect(await inside(garden, 'got')).toEqual([]);
});
