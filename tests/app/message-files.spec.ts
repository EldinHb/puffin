import type { Locator } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Images, videos and files with a message: into the message box, into the chat, and back.

const shots = process.env.PUFFIN_SHOTS;
const CLIP = join(import.meta.dirname, '..', 'fixtures', 'clip.mp4');
const draft = ({ page }: Puffin) => page.getByRole('list', { name: 'Files with this message' });

/** A picture of a garden in these colours, as a PNG. */
const drawing = ({ page }: Puffin, width: number, height: number, sky: string) =>
  page.evaluate(
    ([width, height, sky]) => {
      const canvas = document.createElement('canvas');
      Object.assign(canvas, { width, height });
      const paint = canvas.getContext('2d')!;
      paint.fillStyle = sky;
      paint.fillRect(0, 0, width, height);
      paint.fillStyle = '#3f6b3a';
      paint.fillRect(0, height * 0.7, width, height * 0.3);
      paint.fillStyle = '#f4c542';
      paint.beginPath();
      paint.arc(width * 0.75, height * 0.3, height * 0.12, 0, 7);
      paint.fill();
      return canvas.toDataURL('image/png').split(',')[1]!;
    },
    [width, height, sky] as const,
  );

async function made(garden: Puffin) {
  const folder = join(garden.home, 'mine');
  mkdirSync(folder, { recursive: true });
  const put = (name: string, data: string | Buffer) => {
    writeFileSync(join(folder, name), data);
    return join(folder, name);
  };
  return {
    folder,
    beds: put('beds in spring.png', Buffer.from(await drawing(garden, 1200, 800, '#9cc9e8'), 'base64')),
    tall: put('tall.png', Buffer.from(await drawing(garden, 300, 900, '#e8b49c'), 'base64')),
    plan: put('plan of the garden with a name that does not fit in the box.pdf', '%PDF-1.4\nThe garden'),
    logo: put('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="document.title=\'taken\'"><script>document.title="taken"</script></svg>'),
    page: put('page.html', '<script>document.title="taken"</script><h1>Taken</h1>'),
  };
}

/** What the engine has of the drafts, by window. */
function lists({ home }: Puffin) {
  const data = new DatabaseSync(join(home, 'puffin.db'), { readOnly: true });
  try {
    const saved = data.prepare(`select value from setting where name = 'files-in-drafts'`).get() as { value: string } | undefined;
    return JSON.parse(saved?.value ?? '[]') as { windowId: string; fileIds: string[] }[];
  } finally {
    data.close();
  }
}

/** Quits, and changes something in the database once the engine is really gone. */
async function changeData(garden: Puffin, change: (data: DatabaseSync) => void) {
  const { enginePid } = garden;
  const isRunning = () => {
    try {
      return process.kill(enginePid, 0);
    } catch {
      return false;
    }
  };
  await garden.close();
  await expect.poll(isRunning).toBe(false);
  const data = new DatabaseSync(join(garden.home, 'puffin.db'));
  change(data);
  data.close();
}

/** The names of the files in drafts: these the engine does not delete. */
const held = (garden: Puffin) =>
  lists(garden).flatMap(({ fileIds }) => fileIds).map((id) => onDisk(garden).find((path) => path.includes(id))?.split('/').at(-1) ?? id).sort();

/** All files that Puffin has of the user, of every chat and of none. */
const onDisk = ({ home }: Pick<Puffin, 'home'>) =>
  (existsSync(`${home}-files`) ? readdirSync(`${home}-files`, { recursive: true, withFileTypes: true }) : []).flatMap((one) => (one.isFile() ? [join(one.parentPath, one.name)] : []));

const has = (garden: Puffin, name: string) => onDisk(garden).some((path) => path.endsWith(`/${name}`));

/** What the system's dialog gives back. */
const chooses = ({ app }: Puffin, paths: string[]) =>
  app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: !filePaths.length, filePaths });
  }, paths);

/** Real files of the disk, as the Finder gives them. */
async function drag({ page }: Puffin, target: Locator, paths: string[], events: string[]) {
  const input = await page.evaluateHandle(() => Object.assign(document.createElement('input'), { type: 'file', multiple: true }));
  await input.asElement().setInputFiles(paths);
  const data = await input.evaluateHandle((one) => {
    const data = new DataTransfer();
    for (const file of one.files!) data.items.add(file);
    return data;
  });
  for (const event of events) await target.dispatchEvent(event, { dataTransfer: data });
}

const paste = (box: Locator, all: { name: string; type: string; data: string }[], text = '') =>
  box.evaluate(
    (element, { all, text }) => {
      const clipboardData = new DataTransfer();
      if (text) clipboardData.setData('text/plain', text);
      for (const { name, type, data } of all) clipboardData.items.add(new File([Uint8Array.from(atob(data), (one) => one.charCodeAt(0))], name, { type }));
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    },
    { all, text },
  );

async function picture(garden: Puffin, name: string) {
  for (const mode of ['light', 'dark']) {
    await garden.palette(`${mode} mode`);
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, `${name}, ${mode}`).toEqual([]);
    if (shots) await garden.page.screenshot({ path: `${shots}/${name}-${mode}.png` });
  }
}

test('files come from the dialog, a drop and the clipboard, stay with the draft, and go with the message', async ({ garden }) => {
  const { page } = garden;
  const all = await made(garden);
  const box = page.locator('.composer [data-first]');

  await chooses(garden, [all.beds, CLIP, all.plan]);
  await box.fill('Does this fit?');
  await page.getByRole('button', { name: 'Add files' }).press('Enter');
  await expect(draft(garden).getByRole('listitem')).toHaveCount(3);
  await expect(box).toBeFocused();
  await expect(draft(garden).getByRole('button', { name: 'Look at clip.mp4, 0:03, 34 kB' })).toBeVisible({ timeout: 25_000 });
  await expect(draft(garden).locator('img')).toHaveCount(2);

  // The whole chat takes a drop, and says so.
  const chat = page.locator('.chat');
  await drag(garden, chat, [all.logo, all.page], ['dragenter', 'dragover']);
  await expect(page.locator('.dropplace')).toHaveText('Add to the message');
  await picture(garden, 'files-drop');
  await drag(garden, chat, [all.logo, all.page], ['drop']);
  await expect(page.locator('.dropplace')).toHaveCount(0);
  await expect(draft(garden).getByRole('listitem')).toHaveCount(5);

  // A picture that is copied has no path. A table comes with a picture of itself, and is text.
  const copied = { name: 'image.png', type: 'image/png', data: await drawing(garden, 400, 400, '#d6c6f0') };
  await paste(box, [copied], 'Leeks\t12');
  await paste(box, [copied]);
  await expect(draft(garden).getByRole('listitem')).toHaveCount(6);
  await expect(box).toHaveValue('Does this fit?');
  await picture(garden, 'files-draft');

  // One by one out again, by keyboard, and the focus goes to the next.
  await draft(garden).getByRole('button', { name: 'Leave out logo.svg' }).press('Enter');
  await expect(draft(garden).getByRole('button', { name: 'Leave out page.html' })).toBeFocused();
  await draft(garden).getByRole('button', { name: 'Leave out page.html' }).press('Enter');
  await draft(garden).getByRole('button', { name: 'Leave out image.png' }).press('Enter');
  await expect(draft(garden).getByRole('listitem')).toHaveCount(3);

  // They come back with the draft after a restart.
  await garden.app.close();
  await garden.open();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(3);
  await expect(draft(garden).locator('img')).toHaveCount(2);
  await garden.page.locator('.composer [data-first]').press('Enter');
  await garden.finished();
  const message = garden.view.locator('.msg.user');
  await expect(message).toContainText('Does this fit?');
  await expect(message.locator('.shot img')).toHaveCount(2);
  await expect(message.getByRole('button', { name: /^Look at plan of the garden/ })).toBeVisible();
  await expect(draft(garden)).toHaveCount(0);
  await message.scrollIntoViewIfNeeded();
  await garden.view.locator('.scroll').evaluate((one) => (one.scrollTop = 0));
  await expect(message).toContainText('sees 6 pictures from this video');
  const right = (one: Locator) => one.evaluate((element) => Math.round(element.getBoundingClientRect().right));
  expect(await right(message.locator('.file'))).toBe(await right(message.locator('.bubble')));
  await picture(garden, 'files-sent');
});

test('a message can be only files, and a waiting message gives them back', async ({ garden }) => {
  const all = await made(garden);
  await chooses(garden, [all.tall]);
  const add = garden.page.getByRole('button', { name: 'Add files' });
  await add.click();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(1);
  await garden.box.press('Enter'); // Also when it is still being added.
  await garden.finished();
  const shot = garden.view.locator('.msg.user .shot');
  await expect(shot.locator('img')).toBeVisible();
  await expect(garden.view.locator('.msg.user .bubble')).toHaveCount(0);
  const room = (await shot.boundingBox())!;
  expect(room.height).toBeLessThanOrEqual(221);

  garden.holdAfter('Paragraph 1.');
  await garden.send('Give me a long reply');
  await garden.wrote('Paragraph 1.');
  await chooses(garden, [all.plan]);
  await add.click();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(1);
  await garden.box.press('Enter');
  const waiting = garden.view.getByRole('list', { name: 'Messages that wait' });
  await expect(waiting).toContainText('plan of the garden');
  await picture(garden, 'files-waiting');
  await waiting.getByRole('button', { name: 'Take back' }).click();
  await expect(draft(garden)).toContainText('plan of the garden');
  await expect(waiting).toHaveCount(0);
  garden.goOn();
  await garden.wrote('This is the end of the long reply.');
  await garden.finished();
  await draft(garden).getByRole('button', { name: /^Leave out plan/ }).click();
});

test('what cannot be added says why, the others are added, and nothing of a file runs', async ({ garden }) => {
  const { page } = garden;
  const all = await made(garden);
  await chooses(garden, [all.folder, all.logo, all.page]);
  await page.getByRole('button', { name: 'Add files' }).click();
  await expect(page.locator('.notice')).toContainText('“mine” is a folder.');
  await expect(draft(garden).getByRole('listitem')).toHaveCount(2);
  await picture(garden, 'files-refused');

  await chooses(garden, Array<string>(10).fill(all.plan));
  await page.getByRole('button', { name: 'Add files' }).click();
  await expect(page.locator('.notice')).toContainText('A message can have 10 files');
  await expect(draft(garden).getByRole('listitem')).toHaveCount(10);
  expect(await page.locator('.composer').evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
  await page.locator('.composer [data-first]').press('Enter');
  await garden.finished();
  await expect(garden.view.locator('.msg.user .file')).toHaveCount(10);
  await expect(garden.view.locator('.msg.user svg script, .msg.user iframe, .msg.user h1')).toHaveCount(0);
  expect(await page.title()).not.toBe('taken');
  await garden.size(720, 700);
  await garden.settled();
  const tooWide = await garden.view.locator('.scroll').evaluate((one) => [...one.querySelectorAll('*')].filter((part) => part.getBoundingClientRect().right > one.getBoundingClientRect().left + one.clientWidth + 1).map((part) => `${part.tagName}.${part.getAttribute('class')}`));
  expect(tooWide).toEqual([]);
  if (shots) await page.screenshot({ path: `${shots}/files-720.png` });
});

test('a message goes by itself once its video is looked at, but not when you type on', async ({ garden }) => {
  await chooses(garden, [CLIP]);
  const add = garden.page.getByRole('button', { name: 'Add files' });
  await garden.box.fill('Look');
  // The looking takes as long as the test wants.
  await garden.app.evaluate(({ ipcMain }) => {
    const all = globalThis as unknown as { goOn: () => void };
    ipcMain.removeHandler('stills-of');
    ipcMain.handle('stills-of', () => new Promise((resolve) => (all.goOn = () => resolve({ seconds: 3, hasSound: false, pictures: [] }))));
  });
  const goOn = () => garden.app.evaluate(() => (globalThis as unknown as { goOn: () => void }).goOn());
  await add.click();
  await expect(draft(garden)).toContainText('Looking at the video');
  await garden.box.press('Enter');
  await expect(draft(garden)).toContainText('The message goes as soon as everything is added.');
  await garden.box.pressSequentially(' at this');
  await expect(draft(garden)).not.toContainText('The message goes');
  await goOn();
  await expect(draft(garden)).toContainText('0:03');
  await expect(garden.box).toHaveValue('Look at this');
  await draft(garden).getByRole('button', { name: 'Leave out clip.mp4' }).click();

  await add.click();
  await expect(draft(garden)).toContainText('Looking at the video');
  await garden.box.press('Enter');
  await goOn();
  await garden.finished();
  await expect(garden.view.locator('.msg.user')).toContainText('Look at this');
  await expect(garden.view.locator('.msg.user .shot')).toHaveCount(1);
});

test('a click has the system show the file, the menu says where it is, and one that is gone says so', async ({ garden }) => {
  const { page } = garden;
  const all = await made(garden);
  await garden.app.evaluate(({ ipcMain }) => {
    const shown = ((globalThis as unknown as { shown: string[] }).shown = []) as string[];
    for (const name of ['preview-file', 'show-in-finder']) {
      ipcMain.removeHandler(name);
      ipcMain.handle(name, (_, path: string) => shown.push(`${name} ${path.split('/').at(-1)}`) > 0);
    }
  });
  const shown = () => garden.app.evaluate(() => (globalThis as unknown as { shown: string[] }).shown);
  await chooses(garden, [all.beds, all.page]);
  await page.getByRole('button', { name: 'Add files' }).click();
  await draft(garden).getByRole('button', { name: /^Look at page\.html/ }).press('Enter');
  await expect.poll(shown).toEqual(['preview-file page.html']);
  await garden.box.press('Enter');
  await garden.finished();
  const shot = garden.view.getByRole('button', { name: /^Look at beds in spring\.png/ });
  await shot.click();
  await expect.poll(shown).toHaveLength(2);
  await shot.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Show in Finder' }).press('Enter');
  await expect.poll(shown).toEqual(['preview-file page.html', 'preview-file beds in spring.png', 'show-in-finder beds in spring.png']);
  rmSync(`${garden.home}-files`, { recursive: true });
  await shot.click();
  await expect(page.locator('.snack')).toContainText('This file is not there any more.');
  await page.reload();
  await expect(shot).toContainText('Not there any more');
});

test('rewinding gives the files back with the text, and undoing it takes them out again', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('A job');
  await chooses(garden, [all.beds, all.plan]);
  await garden.page.getByRole('button', { name: 'Add files' }).click();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(2);
  await garden.say('More of it');
  const { view } = garden;
  await view.getByRole('button', { name: 'Rewind to before this message' }).last().press('Enter');
  await expect(garden.box).toHaveValue('More of it');
  await expect(draft(garden).getByRole('listitem')).toHaveCount(2);
  await expect(view.locator('.sentfiles')).toHaveCount(0);
  await view.getByRole('button', { name: 'Undo the rewind' }).click();
  await expect(view.locator('.sentfiles')).toHaveCount(1);
  await expect(draft(garden)).toHaveCount(0);

  // And sent again they are the same files.
  await view.getByRole('button', { name: 'Rewind to before this message' }).last().press('Enter');
  await expect(draft(garden).getByRole('listitem')).toHaveCount(2);
  await garden.box.press('Enter');
  await expect(view.locator('.msg.user').last().locator('.shot img')).toBeVisible();
  await garden.finished();
});

test('a task of a team shows the files that go with it: in the plan and in its tab', async ({ garden }) => {
  const { page } = garden;
  const { beds } = await made(garden);
  await chooses(garden, [beds]);
  await page.getByRole('button', { name: 'Add files' }).click();
  await expect(draft(garden).locator('img')).toHaveCount(1);
  await garden.send('Share a garden with a team');

  const plan = page.getByRole('region', { name: 'Plan for a team' });
  await expect(plan).toBeVisible({ timeout: 20_000 });
  const look = plan.getByRole('button', { name: 'Look at beds in spring.png' });
  await expect(look).toHaveCount(0);
  await garden.asked();
  await plan.getByRole('button', { name: /^Make the links/ }).press('Enter');
  await expect(look).toBeVisible();
  await expect(plan).toContainText('Use beds in spring.png');
  // The other tasks do not name it.
  await plan.getByRole('button', { name: /^Draw the button/ }).press('Enter');
  await expect(look).toHaveCount(1);
  await picture(garden, 'files-team-plan');

  await plan.getByRole('button', { name: 'Approve and start' }).click();
  await expect(page.getByText('The team finished 4 tasks')).toBeVisible({ timeout: 40_000 });
  await page.getByRole('button', { name: 'The team finished 4 tasks' }).press('Enter');
  await page.locator('.fold-body .task', { has: page.getByText('Make the links', { exact: true }) }).press('Enter');
  await expect(page.getByRole('region', { name: 'Task' }).getByRole('button', { name: 'Look at beds in spring.png' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Task' })).toContainText('Use beds in spring.png');
  await picture(garden, 'files-team-task');
});

test('the engine knows which files are in a draft, also after a restart, and one that is left out goes', async ({ garden }) => {
  const all = await made(garden);
  await chooses(garden, [all.beds, all.logo, all.page]);
  const add = garden.page.getByRole('button', { name: 'Add files' });
  await add.click();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(3);
  await expect.poll(() => held(garden)).toEqual(['beds in spring.png', 'logo.svg', 'page.html']);
  await draft(garden).getByRole('button', { name: 'Leave out page.html' }).click();
  await expect.poll(() => held(garden)).toEqual(['beds in spring.png', 'logo.svg']);
  await expect.poll(() => has(garden, 'page.html')).toBe(false);

  // An engine that starts without the list gets it again, of the same window.
  const [before] = lists(garden);
  await changeData(garden, (data) => data.exec(`delete from setting where name = 'files-in-drafts'`));
  await garden.open();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(2);
  await expect.poll(() => held(garden)).toEqual(['beds in spring.png', 'logo.svg']);
  expect(lists(garden).map(({ windowId }) => windowId)).toEqual([before!.windowId]);

  await garden.page.locator('.composer [data-first]').press('Enter');
  await garden.finished();
  await expect.poll(() => held(garden)).toEqual([]);
  expect(has(garden, 'logo.svg')).toBe(true);
});

test('a file that is left out after a rewind is still there for the undo, and goes with the next message', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('A job');
  await chooses(garden, [all.logo]);
  await garden.page.getByRole('button', { name: 'Add files' }).click();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(1);
  await garden.say('More of it');
  const { view } = garden;
  const rewind = () => view.getByRole('button', { name: 'Rewind to before this message' }).last().press('Enter');
  const leaveOut = draft(garden).getByRole('button', { name: 'Leave out logo.svg' });
  await rewind();
  await leaveOut.click();
  await expect.poll(() => held(garden)).toEqual([]);
  await view.getByRole('button', { name: 'Undo the rewind' }).click();
  await expect(view.locator('.sentfiles')).toContainText('logo.svg');
  expect(has(garden, 'logo.svg')).toBe(true);

  await expect(garden.box).toBeFocused(); // The undo is over then. The messages can be back before that.
  await rewind();
  await leaveOut.click();
  await garden.say('Without it');
  await expect.poll(() => has(garden, 'logo.svg')).toBe(false);
});

test('a file that is left out without a connection goes once there is one', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('Hello');
  await chooses(garden, [all.logo, all.page]);
  await garden.page.getByRole('button', { name: 'Add files' }).click();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(2);
  await expect.poll(() => held(garden)).toEqual(['logo.svg', 'page.html']);

  const socket = join(garden.home, 'engine.sock');
  process.kill(garden.enginePid, 'SIGKILL');
  rmSync(socket, { force: true });
  mkdirSync(socket); // Nothing can listen here now, so no new engine can start.
  const notice = garden.page.locator('.connection');
  await expect(notice).toBeVisible({ timeout: 10_000 });
  await draft(garden).getByRole('button', { name: 'Leave out page.html' }).click();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(1);
  expect(has(garden, 'page.html')).toBe(true);

  rmSync(socket, { recursive: true, force: true });
  await expect(notice).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(() => has(garden, 'page.html')).toBe(false);
  await expect.poll(() => held(garden)).toEqual(['logo.svg']);
  garden.errors.length = 0;
});

/** Files stay on their way until the test lets them go on. */
async function holdAdding({ app }: Puffin) {
  await app.evaluate(({ ipcMain }) => {
    const all = globalThis as unknown as { goOn: () => void };
    const own = ipcMain.listeners('engine:send') as ((...args: unknown[]) => void)[];
    const held: unknown[][] = [];
    const pass = (args: unknown[]) => own.forEach((one) => one(...args));
    let isHeld = true;
    ipcMain.removeAllListeners('engine:send');
    ipcMain.on('engine:send', (...args: unknown[]) => {
      if (isHeld && (args[2] as { method?: string }).method === 'addFile') held.push(args);
      else pass(args);
    });
    all.goOn = () => {
      isHeld = false;
      held.splice(0).forEach(pass);
    };
  });
  return () => app.evaluate(() => (globalThis as unknown as { goOn: () => void }).goOn());
}

const notice = ({ page }: Puffin) => page.locator('.snack.on');
const chats = ({ page }: Puffin) => page.locator('#side .item');
/** The messages of the user in all chats, as the engine has them. */
function said({ home }: Puffin) {
  const data = new DatabaseSync(join(home, 'puffin.db'), { readOnly: true });
  try {
    const all = data.prepare(`select body from item where body ->> 'kind' = 'text' order by rowid`).all() as { body: string }[];
    return all.map(({ body }) => JSON.parse(body) as { from: string; text: string; files?: { name: string }[] }).filter(({ from }) => from === 'user').map(({ text, files = [] }) => [text, ...files.map(({ name }) => name)]);
  } finally {
    data.close();
  }
}

/** Types a message, adds this file, and presses Send while it is on its way. */
async function sendWith(garden: Puffin, text: string, path: string, { isSent = true } = {}) {
  await chooses(garden, [path]);
  await garden.box.fill(text);
  const goOn = await holdAdding(garden);
  await garden.view.getByRole('button', { name: 'Add files' }).click();
  await expect(draft(garden)).toContainText('Adding');
  if (isSent) {
    await garden.box.press('Enter');
    await expect(draft(garden)).toContainText('The message goes as soon as everything is added.');
  }
  return goOn;
}

test('a new chat that waits for a file goes also when its tab is closed, where it was meant to go', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('Hello');
  await garden.newChat();
  const goOn = await sendWith(garden, 'With the logo', all.logo);
  await garden.paneKey('x');
  await expect(notice(garden)).toContainText('Your message goes as soon as its files are added.');
  // Another project for another chat changes nothing about this one.
  await garden.newChat();
  await garden.answerFolderDialog('elsewhere');
  await garden.view.getByRole('button', { name: 'Project: garden-planner' }).click();
  await garden.page.getByRole('menuitem', { name: 'Open another folder' }).or(garden.page.getByRole('menuitemradio', { name: 'Open another folder' })).click();
  await expect(garden.view.getByRole('button', { name: 'Project: elsewhere' })).toBeVisible();
  await garden.box.fill('Something else');
  await goOn();
  await expect.poll(() => said(garden)).toEqual([['Hello'], ['With the logo', 'logo.svg']]);
  await expect(chats(garden).filter({ hasText: 'With the logo' })).toHaveCount(1);
  await expect(garden.box).toHaveValue('Something else');
  await garden.page.locator('#side').getByRole('button', { name: 'With the logo' }).first().click();
  await expect(garden.view.locator('.msg.user')).toContainText('logo.svg');
  await garden.finished();
});

test('when the file of a closed new chat cannot be added, the message comes back and says why', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('Hello');
  await garden.newChat();
  const goOn = await sendWith(garden, 'With the logo', all.logo);
  await garden.paneKey('x');
  await garden.box.fill('Typing on');
  rmSync(all.logo);
  await goOn();
  await expect(notice(garden)).toContainText('A message was not sent. It is in the tab of a new chat.');
  await expect(garden.box).toHaveValue('Typing on'); // Whoever types is not disturbed.
  await expect(garden.box).toBeFocused();
  await garden.tab('New chat').click();
  await expect(garden.box).toHaveValue('With the logo');
  await expect(garden.view.locator('.notice')).toContainText('“logo.svg” is not there any more.');
  expect(said(garden)).toEqual([['Hello']]);
  await picture(garden, 'came-back');
});

test('an existing chat whose tab is closed says that its message was not sent', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('Hello');
  const goOn = await sendWith(garden, 'With the logo', all.logo);
  await garden.paneKey('x');
  rmSync(all.logo);
  await goOn();
  await expect(notice(garden)).toContainText('A message in “Hello” was not sent. It is still in its box.');
  await garden.page.locator('#side').getByRole('button', { name: 'Hello' }).first().click();
  await expect(garden.box).toHaveValue('With the logo');
  await expect(garden.view.locator('.notice')).toContainText('“logo.svg” is not there any more.');
});

for (const where of ['a new chat', 'a new chat with its tab closed', 'an existing chat'] as const)
  test(`after quitting while a file is added, the file is added again and the message says that it did not go: ${where}`, async ({ garden }) => {
    const all = await made(garden);
    await garden.say('Hello');
    if (where !== 'an existing chat') await garden.newChat();
    // Without words there is only the file to know it by.
    const text = where === 'a new chat with its tab closed' ? '' : 'With the logo';
    await sendWith(garden, text, all.logo);
    if (where === 'a new chat with its tab closed') await garden.paneKey('x');
    await garden.close();
    await garden.open();
    if (where === 'a new chat with its tab closed' && !(await draft(garden).isVisible())) await garden.tab('New chat').click();
    await expect(garden.box).toHaveValue(text);
    await expect(garden.view.locator('.notice')).toContainText('This message was not sent, because Puffin closed first. Send it again.');
    await expect(draft(garden).getByRole('button', { name: 'Look at logo.svg' })).toBeVisible();
    expect(said(garden)).toEqual([['Hello']]);
    if (where === 'an existing chat') await picture(garden, 'not-sent-closed');
    await garden.box.press('Enter');
    await expect.poll(() => said(garden)).toEqual([['Hello'], [text, 'logo.svg']]);
    await expect(garden.view.locator('.notice')).toHaveCount(0);
    await garden.finished();
  });

test('after quitting, a file that cannot be added again is named', async ({ garden }) => {
  const all = await made(garden);
  await garden.box.fill('Two of them');
  await chooses(garden, [all.logo]);
  await holdAdding(garden);
  await garden.view.getByRole('button', { name: 'Add files' }).click();
  await paste(garden.box, [{ name: 'pasted.png', type: 'image/png', data: await drawing(garden, 20, 20, '#9cc9e8') }]);
  await expect(draft(garden).getByRole('listitem')).toHaveCount(2);
  rmSync(all.logo);
  await garden.close();
  await garden.open();
  await expect(garden.box).toHaveValue('Two of them');
  await expect(garden.view.locator('.notice')).toContainText('“logo.svg” is not there any more.');
  await expect(garden.view.locator('.notice')).toContainText('“pasted.png” was not added, because Puffin closed first.');
  await expect(garden.view.locator('.notice')).not.toContainText('not sent');
  await expect(draft(garden)).toHaveCount(0);
});

test('a tab that is closed before Send gives back its files too, also those that were on their way', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('Hello');
  await garden.newChat();
  const goOn = await sendWith(garden, '', all.logo, { isSent: false });
  await garden.paneKey('x');
  await expect(notice(garden)).toContainText('You closed a message you had not sent.');
  await goOn();
  await notice(garden).getByRole('button', { name: 'Undo' }).click();
  await expect(draft(garden).getByRole('button', { name: 'Look at logo.svg' })).toBeVisible();
  expect(said(garden)).toEqual([['Hello']]);
});

test('a file that is on its way can be left out, and the message then goes without it', async ({ garden }) => {
  const all = await made(garden);
  const goOn = await sendWith(garden, 'Without it', all.logo);
  await draft(garden).getByRole('button', { name: 'Leave out logo.svg' }).press('Enter');
  await garden.finished();
  await goOn();
  expect(said(garden)).toEqual([['Without it']]);
  await expect.poll(() => has(garden, 'logo.svg')).toBe(false);
});

test('an engine that stops while a file is added gets it again, and then the message goes', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('Hello');
  const goOn = await sendWith(garden, 'With the logo', all.logo);
  const before = garden.enginePid;
  process.kill(before, 'SIGKILL');
  await goOn(); // What was held is of a connection that is gone.
  await expect.poll(() => said(garden), { timeout: 20_000 }).toEqual([['Hello'], ['With the logo', 'logo.svg']]);
  expect(garden.enginePid).not.toBe(before);
  await garden.finished();
  garden.errors.length = 0;
});

test('a chat that is removed while its file is added sends nothing, and has the message when it comes back', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('Hello');
  const goOn = await sendWith(garden, 'With the logo', all.logo);
  await garden.palette('remove this chat');
  await expect(notice(garden)).toContainText('is removed');
  await goOn();
  await expect.poll(() => has(garden, 'logo.svg')).toBe(true);
  await notice(garden).getByRole('button', { name: 'Undo' }).click();
  await expect(garden.box).toHaveValue('With the logo');
  await expect(draft(garden).getByRole('button', { name: 'Look at logo.svg' })).toBeVisible();
  expect(said(garden)).toEqual([['Hello']]);
});

test('a video that was still being looked at when Puffin quit is looked at again', async ({ garden }) => {
  await chooses(garden, [CLIP]);
  await garden.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('stills-of');
    ipcMain.handle('stills-of', () => new Promise(() => {}));
  });
  await garden.box.fill('Look');
  await garden.view.getByRole('button', { name: 'Add files' }).click();
  await expect(draft(garden)).toContainText('Looking at the video');
  await garden.close();
  await garden.open();
  await expect(draft(garden).getByRole('listitem')).toHaveCount(1);
  await expect(draft(garden)).toContainText(/\d:\d\d/, { timeout: 30_000 });
  await expect(garden.view.locator('.notice')).toHaveCount(0);
});

test('a file that was added twice because Puffin quit goes after two days, and the one in the draft stays', async ({ garden }) => {
  const all = await made(garden);
  await chooses(garden, [all.logo]);
  await garden.box.fill('With the logo');
  // The engine adds it, but Puffin quits before the window hears of that.
  await garden.app.evaluate(({ BrowserWindow, ipcMain }) => {
    const asked = new Set<unknown>();
    ipcMain.prependListener('engine:send', (_event, _connection, message: { method?: string; id?: number }) => message.method === 'addFile' && asked.add(message.id));
    const page = BrowserWindow.getAllWindows()[0]!.webContents;
    const send = page.send.bind(page);
    page.send = (channel, ...args: unknown[]) => {
      const event = args[1] as { type?: string; id?: number } | undefined;
      if (channel !== 'engine:event' || event?.type !== 'reply' || !asked.has(event.id)) send(channel, ...args);
    };
  });
  await garden.view.getByRole('button', { name: 'Add files' }).click();
  const copies = () => onDisk(garden).filter((path) => path.endsWith('/logo.svg'));
  await expect.poll(copies).toHaveLength(1);
  await expect(draft(garden)).toContainText('Adding');
  const [first] = copies();
  await garden.app.close();
  await garden.open();
  await expect(draft(garden).getByRole('button', { name: 'Look at logo.svg' })).toBeVisible();
  await expect.poll(() => held(garden)).toEqual(['logo.svg']);
  expect(copies()).toHaveLength(2);

  const later = async (days: number) => {
    await changeData(garden, (data) => data.prepare('update file set addedAt = ?').run(Date.now() - days * 24 * 3600_000));
    await garden.open();
    await expect(draft(garden).getByRole('button', { name: 'Look at logo.svg' })).toBeVisible();
  };
  await later(1.9);
  expect(copies()).toHaveLength(2);
  await later(2.1);
  await expect.poll(copies).toHaveLength(1);
  expect(copies()).not.toContain(first);
  await expect(draft(garden)).not.toContainText('Not there any more');
});

test('a new chat whose agent is gone while it waits does not go to another one', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('Hello');
  // The engine always has this agent, so the test says what it would say without it.
  await garden.app.evaluate(({ BrowserWindow }) => {
    const page = BrowserWindow.getAllWindows()[0]!.webContents;
    const send = page.send.bind(page);
    page.send = (channel, ...args: unknown[]) => {
      const event = args[1] as { type?: string; snapshot?: { agents: { id: string; name: string }[] } } | undefined;
      if (event?.type === 'welcome' && event.snapshot) {
        const agents = event.snapshot.agents.map((one) => ({ ...one, id: 'other', name: 'Other agent' }));
        Object.assign(globalThis, { loseAgent: () => send(channel, args[0], { ...event, snapshot: { ...event.snapshot, agents } }) });
      }
      send(channel, ...args);
    };
  });
  await garden.page.reload();
  await expect(garden.box).toBeVisible(); // No key counts before that.
  await garden.newChat();
  const goOn = await sendWith(garden, 'With the logo', all.logo);
  await garden.paneKey('x');
  await garden.app.evaluate(() => (globalThis as unknown as { loseAgent: () => void }).loseAgent());
  await goOn();
  await expect(notice(garden)).toContainText('A message was not sent.');
  if (!(await draft(garden).isVisible())) await garden.tab('New chat').click();
  await expect(garden.box).toHaveValue('With the logo');
  await expect(draft(garden).getByRole('button', { name: 'Look at logo.svg' })).toBeVisible();
  await expect(garden.view.locator('.notice')).toContainText('This message was not sent, because it was for Fake agent, and Puffin does not find that agent now. Choose another one, or try again in a moment.');
  await expect(garden.view.getByRole('button', { name: 'Agent: Other agent' })).toBeVisible(); // What it would go to now is in view.
  expect(said(garden)).toEqual([['Hello']]);
  await picture(garden, 'agent-gone');
});

for (const isChanged of [false, true])
  test(`undoing a rewind after a restart ${isChanged ? 'leaves what the user typed' : 'empties the message box'}`, async ({ garden }) => {
    const all = await made(garden);
    await garden.say('A job'); // This one gets a copy, so it can be rewound.
    await chooses(garden, [all.logo]);
    await garden.view.getByRole('button', { name: 'Add files' }).click();
    await expect(draft(garden).getByRole('listitem')).toHaveCount(1);
    await garden.say('More of it');
    await garden.view.getByRole('button', { name: 'Rewind to before this message' }).last().press('Enter');
    await expect(garden.box).toHaveValue('More of it');
    if (isChanged) await garden.box.fill('More of it, but green');
    await garden.close();
    await garden.open();
    await expect(garden.box).toHaveValue(isChanged ? 'More of it, but green' : 'More of it');
    await garden.view.getByRole('button', { name: 'Undo the rewind' }).click();
    await expect(garden.view.locator('.msg.user')).toHaveCount(2);
    await expect(garden.box).toHaveValue(isChanged ? 'More of it, but green' : '');
    await expect(draft(garden)).toHaveCount(0); // The message in the chat has it again.
    await expect(garden.view.locator('.sentfiles')).toContainText('logo.svg');
  });

test('a message whose file is gone from Puffin stays in its chat and names the file', async ({ garden }) => {
  const all = await made(garden);
  await garden.say('Hello');
  await chooses(garden, [all.logo, all.page]);
  await garden.view.getByRole('button', { name: 'Add files' }).click();
  await expect(draft(garden).getByRole('button', { name: /^Look at/ })).toHaveCount(2);
  rmSync(onDisk(garden).find((path) => path.endsWith('/logo.svg'))!);
  await garden.send('Look at these');
  await expect(garden.view.locator('.notice')).toContainText('logo.svg is not in Puffin any more, so this message was not sent. Leave it out. If you still have it, add it again.');
  await expect(garden.box).toHaveValue('Look at these');
  await expect(garden.page.getByRole('tab')).toHaveCount(1);
  await expect(draft(garden).getByRole('listitem').filter({ hasText: 'logo.svg' })).toContainText('Not there any more');
  await picture(garden, 'copy-gone');
  await draft(garden).getByRole('button', { name: 'Leave out logo.svg' }).click();
  await garden.box.press('Enter');
  await expect.poll(() => said(garden)).toEqual([['Hello'], ['Look at these', 'page.html']]);
  await garden.finished();
});

test('a file that begins with a dot keeps its name, also for the agent', async ({ garden }) => {
  const all = await made(garden);
  writeFileSync(join(all.folder, '.env'), 'A=1');
  await chooses(garden, [join(all.folder, '.env')]);
  await garden.view.getByRole('button', { name: 'Add files' }).click();
  await expect(draft(garden).getByRole('button', { name: 'Look at .env, 3 bytes' })).toBeVisible();
  await garden.say('Use this');
  await expect(garden.view.locator('.sentfiles')).toContainText('.env');
  await garden.wrote('/.env (');
});

test('a file that is dropped beside a chat does nothing, and the window stays', async ({ garden }) => {
  const { page } = garden;
  const all = await made(garden);
  await garden.say('Hello');
  await garden.palette('appearance');
  const address = page.url();
  await page.evaluate(() => Object.assign(window, { isSame: true }));
  const session = await page.context().newCDPSession(page);
  // As the system does it, so that the browser itself would open the file.
  for (const place of ['#rail', '#side', '.tabs', '.content[data-focus]']) {
    const { x, y, width, height } = (await page.locator(place).first().boundingBox())!;
    const at = { x: x + width / 2, y: y + height / 2, data: { items: [], files: [all.page], dragOperationsMask: 1 } };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await session.send('Input.dispatchDragEvent', { type, ...at });
    await garden.settled();
    expect([page.url(), await page.title(), await page.evaluate(() => 'isSame' in window)], place).toEqual([address, 'Puffin', true]);
  }
  expect(garden.app.windows()).toHaveLength(1);
  await garden.tab('Hello').click();
  await expect(garden.box).toHaveValue('');
  await expect(draft(garden)).toHaveCount(0);
});
