// Makes the pictures in design/screenshots/inbox, in a browser without a window. Run: node design/prototype-inbox/shoot.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('@playwright/test');
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const PICTURES = [[0, 'inbox-question'], [1, 'inbox-approval'], [2, 'inbox-every-kind'], [3, 'inbox-later'], [4, 'inbox-flood'], [5, 'inbox-done'], [6, 'inbox-empty'], [7, 'inbox-first-time'], [8, 'inbox-agent-limit'], [9, 'pulls'], [10, 'pulls-flood'], [11, 'pulls-paused'], [12, 'pulls-first-time'], [13, 'pulls-signed-out'], [15, 'pulls-rate-limit'], [16, 'pull-own'], [17, 'pull-of-others'], [18, 'pull-chat'], [19, 'settings'], [20, 'settings-consent'], [21, 'rules-trial'], [22, 'notifications'], [23, 'project-remove'], [24, 'project-remove-asks'], [25, 'approval-auto'], [26, 'plugin-key'], [27, 'plugin-rights'], [28, 'narrow-pane'], [29, 'inbox-prepared'], [30, 'inbox-one-of-line'], [31, 'asks-line'], [32, 'asks-open'], [33, 'asks-side-by-side'], [34, 'asks-kept'], [35, 'asks-inbox'], [36, 'asks-turn-over']];
// CHROMIUM names a browser to use when Playwright has not downloaded its own.
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
let wrong = 0;
const kinds = ['light', 'dark'].flatMap((mode) => [[1440, 900], [1100, 700]].map(([width, height]) => ({ mode, width, height })));
await Promise.all(
  kinds.map(async ({ mode, width, height }) => {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on('pageerror', (error) => { wrong++; console.error(error.message); });
    for (const [at, name] of PICTURES) {
      await page.goto(`file://${here('index.html')}?screen=${at}&mode=${mode}`);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(120);
      const over = await page.evaluate(() => [...document.querySelectorAll('.view, .col, #side')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className || one.id));
      if (over.length) { wrong++; console.error(name, mode, width, 'is too wide:', over.join(', ')); }
      await page.screenshot({ path: here(`../screenshots/inbox/${name}-${mode}-${width}.png`) });
    }
    await page.close();
  }),
);
await browser.close();
console.log(wrong ? `${wrong} problems` : 'All pictures made');
