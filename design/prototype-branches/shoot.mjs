// Makes the pictures in design/screenshots/branches, in a browser without a window. Run: node design/prototype-branches/shoot.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(process.env.MODULES ?? import.meta.url)('@playwright/test');
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const NAMES = { a: 'a-message-box', b: 'b-chat-list', c: 'c-map-beside' };
const STATES = [['1-one-branch', 'case=one'], ['2-three-branches', 'case=three'], ['3-two-repositories', 'case=two'], ['4-switch', null], ['5-click-pull-request', 'case=three&then=pull'], ['6-click-branch', 'case=three&then=changes']];
const SWITCH = { a: 'case=three&then=switched', b: 'case=three&then=menu', c: 'case=three&then=switched' };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
let wrong = 0;
const jobs = Object.keys(NAMES).flatMap((way) => [...STATES.map(([name, of]) => ({ way, name, of: of ?? SWITCH[way], size: [1440, 900], mode: 'light' })), { way, name: '2-three-branches', of: 'case=three', size: [1100, 700], mode: 'dark' }]);
await Promise.all(jobs.map(async ({ way, name, of, size: [width, height], mode }) => {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  page.on('pageerror', (error) => { wrong++; console.error(way, name, error.message); });
  await page.goto(`file://${here('index.html')}?way=${way}&${of}&mode=${mode}&picture=1`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  const bad = await page.evaluate(() => [...document.querySelectorAll('.view, .col, #side, .bcard, .pickrow, .composer .chips, .menu')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.id).concat([...document.querySelectorAll('.branchchip span, .branchrow b, .pickrow b, .item .cut, .bcard b')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => `cut: ${e.textContent}`)));
  if (bad.length) { wrong++; console.error(way, name, mode, width, bad.join(' | ')); }
  await page.screenshot({ path: here(`../screenshots/branches/${NAMES[way]}-${name}${mode === 'dark' ? '-dark-1100' : ''}.png`) });
  await page.close();
}));
const over = await browser.newPage({ viewport: { width: 1900, height: 860 }, deviceScaleFactor: 1.5 });
await over.goto(`file://${here("overview.html")}`);
await over.evaluate(() => document.fonts.ready);
await over.screenshot({ path: here("../screenshots/branches/overview.png"), fullPage: true });
await browser.close();
console.log(wrong ? `${wrong} to look at` : 'All pictures made');
