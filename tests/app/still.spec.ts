import type { Page } from '@playwright/test';
import { expect, test } from './driver.ts';

// The working area never loads or animates again without a reason. This records every animation that
// starts, every node that is added to or taken from an open tab, and where the reader and the typed
// text are, while doing everything that could disturb them.

interface Recorder {
  /** Starts watching everything that is in the open tabs now. */
  watch(): void;
  /** What happened since the last call. */
  take(): { animations: string[]; changes: string[]; lost: number };
}

const LOOPS = ['melt', 'turn']; // The mark of a working agent. They run on, and are not entrances.

async function installRecorder(page: Page) {
  await page.evaluate((loops) => {
    const animations: string[] = [];
    const changes: string[] = [];
    let kept: { element: Element; panel: Element }[] = [];
    const nameOf = (node: Node) => {
      const element = node instanceof Element ? node : node.parentElement;
      const panel = element?.closest('.content');
      const name = element ? element.tagName.toLowerCase() + [...element.classList].map((one) => `.${one}`).join('') : '#text';
      return panel ? `${name} in ${panel.id}` : name;
    };
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its element below
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      animations.push(`${typeof options === 'object' ? options.id : 'flash'} on ${nameOf(this)}`);
      return animate.call(this, frames, options);
    };
    document.addEventListener('animationstart', (event) => {
      if (!loops.includes(event.animationName)) animations.push(`css ${event.animationName} on ${nameOf(event.target as Node)}`);
    });
    const watcher = new MutationObserver((records) => read(records));
    const read = (records: MutationRecord[]) => {
      for (const { target, addedNodes, removedNodes } of records) {
        for (const node of addedNodes) changes.push(`added ${nameOf(node)} to ${nameOf(target)}`);
        for (const node of removedNodes) changes.push(`removed ${nameOf(node)} from ${nameOf(target)}`);
      }
    };
    (globalThis as unknown as { recorder: Recorder }).recorder = {
      watch() {
        watcher.disconnect();
        const panels = [...document.querySelectorAll('.content')];
        kept = panels.flatMap((panel) => [panel, ...panel.querySelectorAll('*')].map((element) => ({ element, panel })));
        for (const panel of panels) watcher.observe(panel, { childList: true, subtree: true });
        changes.length = animations.length = 0;
      },
      take() {
        read(watcher.takeRecords());
        const lost = kept.filter(({ element, panel }) => !element.isConnected || !panel.contains(element)).length;
        return { animations: animations.splice(0), changes: changes.splice(0), lost };
      },
    };
  }, LOOPS);
}

const recorder = (page: Page, action: 'watch' | 'take') =>
  page.evaluate((name) => (globalThis as unknown as { recorder: Recorder }).recorder[name](), action) as Promise<ReturnType<Recorder['take']>>;

/** The paragraph at the top of what the reader sees in a chat, and what is typed there. */
const placeIn = (page: Page, panel: string) =>
  page.evaluate((id) => {
    const content = document.getElementById(id)!;
    const view = content.querySelector('.scroll')!;
    const top = view.getBoundingClientRect().top;
    const first = [...view.querySelectorAll('p')].find((one) => one.getBoundingClientRect().bottom > top + 1);
    return { reading: first?.textContent?.slice(0, 13), typed: content.querySelector('textarea')!.value };
  }, panel);

test('nothing in an open tab loads, moves or enters again, whatever you do around it', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await garden.say('Give me a long reply');
  await garden.newChat();
  await garden.say('Another long one');
  await garden.palette('Appearance');
  await expect(garden.view.getByRole('heading', { name: 'Appearance' })).toBeVisible();

  // Three tabs: two chats that are scrolled up and have typed text, and a settings page.
  const chats: string[] = [];
  for (const [name, paragraph, typed] of [
    ['Give me a long reply', 'Paragraph 3.', 'half a thought'],
    ['Another long one', 'Paragraph 5.', 'and another'],
  ] as const) {
    await garden.tab(name).click();
    await garden.box.fill(typed);
    await garden.view.getByText(paragraph).evaluate((element) => {
      const view = element.closest('.scroll')!;
      view.scrollTop += element.getBoundingClientRect().top - view.getBoundingClientRect().top;
    });
    chats.push((await garden.view.getAttribute('id'))!);
  }
  const [first, second] = chats as [string, string];
  const wanted = {
    [first]: { reading: 'Paragraph 3. ', typed: 'half a thought' },
    [second]: { reading: 'Paragraph 5. ', typed: 'and another' },
  };
  await garden.settled();
  await installRecorder(page);

  const work = page.locator('#work');
  const drag = async (name: string, to: { x: number; y: number }, isMiddle = false) => {
    await garden.settled();
    const from = (await garden.tab(name).boundingBox())!;
    const area = (await work.boundingBox())!;
    await page.mouse.move(from.x + 30, from.y + 15);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y + 40, { steps: 3 });
    await page.mouse.move(area.x + area.width * to.x, area.y + area.height * to.y, { steps: 5 });
    await expect(page.locator('.zone.on')).toHaveText(isMiddle ? 'Add as a tab' : 'Split here');
    await page.mouse.up();
  };

  // What you do, and which entrances belong to it: of a new pane, and of what floats over the window.
  const actions: [string, () => Promise<unknown>, string[]?][] = [
    ['choose another category', () => page.getByRole('button', { name: 'Settings', exact: true }).click()],
    ['choose the first again', () => page.getByRole('button', { name: 'Projects and chats' }).click()],
    ['hide the sidebar', () => page.getByRole('button', { name: 'Projects and chats' }).click()],
    ['show the sidebar', () => page.getByRole('button', { name: 'Projects and chats' }).click()],
    ['show another tab', () => garden.tab('Give me a long reply').click()],
    ['and back', () => garden.tab('Another long one').click()],
    ['show a chat from the sidebar', () => page.locator('#side').getByRole('button', { name: 'Give me a long reply', exact: true }).click()],
    ['split with the keys', () => garden.paneKey('|'), ['enter-grow', 'enter-strip']],
    ['go to the other pane', () => garden.paneKey('ArrowRight', 'ArrowLeft'), ['enter-strip']],
    ['drag a tab to an edge', () => drag('Another long one', { x: 0.75, y: 0.95 }), ['enter-grow']],
    ['zoom', () => garden.paneKey('z'), ['enter-strip']],
    ['show all panes', () => garden.paneKey('z'), ['enter-strip']],
    ['resize', () => garden.paneKey('Alt+ArrowLeft', 'Alt+ArrowUp'), ['enter-strip']],
    ['make equal', () => garden.paneKey('='), ['enter-strip']],
    ['push the tab into another pane', () => garden.paneKey('Shift+ArrowLeft'), ['enter-strip']],
    ['drag it into the middle of another', () => drag('Another long one', { x: 0.75, y: 0.5 }, true)],
    ['open and leave the palette', () => page.keyboard.press('Meta+k').then(() => page.keyboard.press('Escape')), ['enter-quick']],
    ['dark', () => garden.palette('dark mode'), ['enter-quick']],
    ['ledger', () => garden.palette('ledger'), ['enter-quick']],
    ['another colour', () => garden.palette('colour beak'), ['enter-quick']],
    ['back to light', () => garden.palette('light mode'), ['enter-quick']],
    ['back to standard', () => garden.palette('puffin theme'), ['enter-quick']],
    ['make the window smaller', () => garden.size(1100, 700)],
    ['and larger', () => garden.size(1440, 900)],
  ];
  for (const [what, act, entrances = []] of actions) {
    await recorder(page, 'watch');
    await act();
    await page.waitForTimeout(250);
    await expect(page.locator('dialog')).toHaveCount(0);
    const { animations, changes, lost } = await recorder(page, 'take');
    const unexpected = animations.filter((one) => !one.startsWith('tip ') && !entrances.some((id) => one.startsWith(`${id} on `) && !one.includes(' in ')));
    expect.soft({ unexpected, changes, lost }, what).toEqual({ unexpected: [], changes: [], lost: 0 });
    expect.soft(animations.filter((one) => one.startsWith('enter-grow')), `${what}: panes that enter`).toHaveLength(entrances.includes('enter-grow') ? 1 : 0);
    for (const chat of chats) expect.soft(await placeIn(page, chat), `${what}: place and text`).toEqual(wanted[chat]);
  }

  // Another chat streams beside them. Only what is new there may enter, once.
  await garden.newChat();
  await recorder(page, 'watch');
  await garden.send('Fix the warning');
  await garden.finished();
  const third = (await garden.view.getAttribute('id'))!;
  const { animations, changes } = await recorder(page, 'take');
  expect(changes.filter((one) => !one.includes(third))).toEqual([]);
  expect(animations.filter((one) => !one.startsWith('tip ') && !one.includes(third))).toEqual([]);
  // The message, the work line, two texts and the result.
  expect(animations.filter((one) => one.startsWith('enter-'))).toHaveLength(5);
  for (const chat of chats) expect(await placeIn(page, chat)).toEqual(wanted[chat]);
});
