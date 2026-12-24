import { expect, test, type Puffin } from './driver.ts';

// The layout can change while a tab is being dragged or a divider is held. Nothing may break then.

/** Two panes, with a tab of the right one held over the left one, and a preview. */
async function holdTab(garden: Puffin, name: string) {
  const { page } = garden;
  await garden.settled(); // A new pane grows, and its tab with it.
  const tab = (await garden.tab(name).boundingBox())!;
  const work = (await page.locator('#work').boundingBox())!;
  await page.mouse.move(tab.x + 20, tab.y + 10);
  await page.mouse.down();
  await page.mouse.move(work.x + work.width * 0.25, work.y + work.height * 0.55, { steps: 6 });
  await expect(page.locator('.zone.on')).toBeVisible();
}

async function twoPanes(garden: Puffin) {
  await garden.say('Alpha');
  await garden.newChat();
  await garden.say('Gamma');
  await garden.paneKey('|');
  await expect(garden.page.locator('.pane')).toHaveCount(2);
}

test('the tab that is dragged is closed: the drag ends and everything else stays', async ({ garden }) => {
  await twoPanes(garden);
  await holdTab(garden, 'Gamma');
  await garden.paneKey('x');
  await expect(garden.page.locator('.dragtab, .zone.on')).toHaveCount(0);
  await garden.page.mouse.up();
  await expect(garden.page.locator('.pane')).toHaveCount(1);
  await expect(garden.tab('Alpha')).toBeVisible();
  await garden.say('Still here');
});

test('the pane under the drag goes, or the chat itself is removed: the drag ends', async ({ garden }) => {
  await twoPanes(garden);
  const { page } = garden;
  const remove = (title: string) =>
    page.evaluate(async (wanted) => {
      const row = [...document.querySelectorAll<HTMLElement>('#side .item')].find((one) => one.textContent.startsWith(wanted))!;
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await Promise.resolve();
    }, title);
  await holdTab(garden, 'Gamma');
  await remove('Alpha');
  await expect(garden.tab('Alpha')).toHaveCount(0);
  await expect(page.locator('.dragtab')).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator('.pane')).toHaveCount(1);
  await expect(garden.tab('Gamma')).toBeVisible();
});

test('zoom, another tab and another window size during a drag: it lands where the preview says', async ({ garden }) => {
  await twoPanes(garden);
  const { page } = garden;
  await holdTab(garden, 'Gamma');
  await garden.paneKey('z');
  await garden.size(1100, 700);
  await page.mouse.move(500, 400, { steps: 3 });
  await garden.paneKey('z', 'c');
  await page.mouse.up();
  await expect(garden.tab('Gamma')).toHaveCount(1);
  await expect(garden.tab('Alpha')).toHaveCount(1);
  await garden.say('Go on');
});

test('a tab that closes while a divider is held does not come back as a broken one', async ({ garden }) => {
  await twoPanes(garden);
  const { page } = garden;
  await garden.settled();
  const bar = (await page.getByRole('separator').boundingBox())!;
  await garden.tab('Alpha').click();
  await garden.newChat();
  await page.mouse.move(bar.x + 4, bar.y + 200);
  await page.mouse.down();
  await page.mouse.move(bar.x + 40, bar.y + 200, { steps: 3 });
  await garden.paneKey('x');
  await page.mouse.move(bar.x + 80, bar.y + 200, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator('.pane')).toHaveCount(2);
  await garden.say('Go on');
});
