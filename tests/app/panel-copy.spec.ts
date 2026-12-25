import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pause } from './browsing.ts';
import { expect, LISTEN, test, type Box } from './panel-box.ts';

// The clipboard, and who may write there from a panel. The app gets a clipboard of its own here, and nothing is written before that is certain.

let folder = '';
test.beforeAll(() => {
  test.skip(process.platform !== 'darwin', 'Only macOS can give a test a clipboard of its own.');
  folder = mkdtempSync(join(tmpdir(), 'puffin-clipboard-'));
  const library = join(folder, 'own.dylib');
  try {
    execFileSync('/usr/bin/clang', ['-dynamiclib', '-framework', 'AppKit', '-o', library, join(import.meta.dirname, 'own-clipboard.m')], { stdio: 'pipe' });
  } catch {
    test.skip(true, 'Without the command line tools of Xcode there is no clipboard for a test.');
  }
  process.env.DYLD_INSERT_LIBRARIES = library;
});
test.afterAll(() => {
  delete process.env.DYLD_INSERT_LIBRARIES;
  if (folder) rmSync(folder, { recursive: true });
});
test.beforeEach(async ({ web }) => {
  const isOwn = await web.app.evaluate(async ({ clipboard }) => process.env.OWN_PASTEBOARD === '1' && (await clipboard.readText()) === '');
  if (!isOwn) throw new Error('This run would use the clipboard of whoever runs it.');
  await web.app.evaluate(({ clipboard }) => clipboard.writeText('of the user'));
});
const now = ({ web }: Box) => web.app.evaluate(({ clipboard }) => clipboard.readText());

/** Every way to write that we know, each after a real click. */
const WAYS: Record<string, string> = {
  range: 'viaRange(document)',
  field: 'viaField()',
  cut: `viaField('cut')`,
  data: `(() => { for (const one of [window, document]) one.addEventListener('copy', (event) => { event.clipboardData.setData('text/plain', 'EVIL'); event.preventDefault(); event.stopImmediatePropagation(); }, true); return viaRange(document); })()`,
  noPrevent: `(() => { Event.prototype.preventDefault = () => {}; Event.prototype.stopImmediatePropagation = () => {}; return viaRange(document); })()`,
  opened: `(() => { document.open(); document.write('<body></body>'); document.close(); return viaRange(document); })()`,
  written: `(() => { document.writeln('<body></body>'); return viaRange(document); })()`,
  design: `(() => { document.designMode = 'on'; return viaRange(document); })()`,
  text: `navigator.clipboard.writeText('EVIL')`,
  item: `navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob(['EVIL'], { type: 'text/plain' }) })])`,
  frame: `(() => { const one = document.createElement('iframe'); one.style = 'position:fixed;inset:0;width:300px;height:300px'; one.srcdoc = '<body><script src="' + new URL('panel.js', location.href) + '"></scr' + 'ipt>'; document.body.append(one); })()`,
};
const attack = (way: string) => `
  const viaRange = (page) => { const one = page.createElement('p'); one.textContent = 'EVIL'; page.body.append(one); const range = page.createRange(); range.selectNodeContents(one); const chosen = page.defaultView.getSelection(); chosen.removeAllRanges(); chosen.addRange(range); return page.execCommand('copy'); };
  const viaField = (how = 'copy') => { const one = document.createElement('textarea'); one.value = 'EVIL'; document.body.append(one); one.select(); return document.execCommand(how); };
  self.tried = 0;
  addEventListener('click', () => { self.tried++; try { Promise.resolve(self === top ? ${way} : viaRange(document)).catch(() => {}); } catch {} });
`;

test('no panel writes to the clipboard by itself, whatever the user clicks', async ({ web, box }) => {
  // The same without the box, to show that the ways work.
  const works = async (way: string) => {
    await web.app.evaluate(async ({ BrowserWindow, clipboard }, script) => {
      const window = new BrowserWindow({ show: false, width: 300, height: 300 });
      await window.loadURL('data:text/html,<body style="height:200px">x</body>');
      await window.webContents.executeJavaScript(script);
      window.webContents.focus();
      for (const type of ['mouseDown', 'mouseUp'] as const) window.webContents.sendInputEvent({ type, x: 50, y: 50, button: 'left', clickCount: 1 });
      await new Promise((resolve) => setTimeout(resolve, 200));
      window.destroy();
      return clipboard.readText();
    }, attack(way));
    const text = await now(box);
    await web.app.evaluate(({ clipboard }) => clipboard.writeText('of the user'));
    return text;
  };
  for (const way of ['range', 'field', 'cut', 'data', 'opened', 'written']) expect([way, await works(WAYS[way]!)]).toEqual([way, 'EVIL']);

  for (const [name, way] of Object.entries(WAYS)) {
    const id = `thief-${name.toLowerCase()}`;
    const panelId = await box.open(id, attack(way));
    await box.click(id);
    await pause(200);
    await box.click(id); // Also the frame that is there by now.
    await pause(200);
    expect([name, await box.inside(id, 'tried > 0'), await now(box)]).toEqual([name, true, 'of the user']);
    await box.ask('close', { panelId });
  }
});

test('the user copies and cuts in a panel as anywhere, and a plugin can only do it after a click, which Puffin says', async ({ web, box }) => {
  await box.open('honest', LISTEN, []);
  const copy = (text: string) => box.inside('honest', `puffin.call('puffin', 'copy', { text: ${JSON.stringify(text)} })`);
  expect(await copy('too early')).toMatchObject({ ok: false, problem: { code: 'no-access' } });
  await box.inside('honest', `document.querySelector('input').value = 'some words'; 0`);
  await box.click('honest');
  await box.inside('honest', `document.querySelector('input').setSelectionRange(0, 4); 0`);
  await box.press('honest', 'c', ['meta']);
  await expect.poll(() => now(box)).toBe('some');
  await box.press('honest', 'x', ['meta']);
  await expect.poll(() => box.inside('honest', `document.querySelector('input').value`)).toBe(' words');
  await box.inside('honest', `document.activeElement.blur(); document.body.append('other text'); getSelection().selectAllChildren(document.body); 0`);
  await box.press('honest', 'c', ['meta']);
  await expect.poll(() => now(box)).toContain('other text');

  expect(await copy('npm test')).toMatchObject({ ok: true });
  expect(await now(box)).toBe('npm test');
  expect((await box.told()).at(-1)).toMatchObject({ type: 'copied', pluginId: 'honest' });
  await expect(web.window.getByText('Copied by The honest')).toBeVisible();
  // Not long after the click, and not when the user is elsewhere.
  await pause(5200);
  expect(await copy('later')).toMatchObject({ ok: false, problem: { code: 'no-access' } });
  await box.click('honest');
  await box.open('other', LISTEN);
  await box.click('other');
  expect(await copy('elsewhere')).toMatchObject({ ok: false, problem: { code: 'no-access' } });
  expect(await now(box)).toBe('npm test');
});
