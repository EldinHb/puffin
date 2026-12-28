// Makes the pictures in design/screenshots/chat-branches, in a browser without a window. Run: node design/prototype-branches/shoot.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(process.env.MODULES ?? import.meta.url)('@playwright/test');
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const L = [1440, 900], M = [1100, 700], N = [560, 700];
const SHOTS = [
  ['1-everyday', 'case=one', L, M], ['1-everyday-list-open', 'case=one&open=list', L],
  ['2-three-branches', 'case=three&open=list', L, M], ['2-three-with-panel', 'case=three&open=panel', L, M], ['2-switched', 'case=three&do=switch', L], ['2-folded', 'case=three&fold=1', M], ['2-separate', 'case=separate&open=list', L],
  ['3-two-repositories', 'case=two&open=list', L, M], ['3-two-with-panel', 'case=two&open=panel', L],
  ['4-to-push', 'case=push&open=panel', L], ['4-states', 'case=states&open=panel', L], ['4-agent-works', 'case=locked&open=both', L], ['4-no-connection', 'case=offline&open=both', L], ['4-no-github', 'case=signedout&open=panel', L], ['4-builds-on', 'case=builds&open=builds', L],
  ['5-fifty-chats', 'case=three&many=1', L], ['5-narrow', 'case=three&noside=1&open=list', N], ['5-narrow-panel', 'case=three&noside=1&open=panel', N], ['5-narrow-sidebar', 'case=three', N],
];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
let wrong = 0;
const jobs = SHOTS.flatMap(([name, of, ...sizes]) => sizes.flatMap((size) => ['light', 'dark'].map((mode) => ({ name, of, size, mode }))));
const one = async ({ name, of, size: [width, height], mode }) => {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  page.on('pageerror', (error) => { wrong++; console.error(name, error.message); });
  await page.goto(`file://${here('index.html')}?${of}&mode=${mode}&picture=1`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  const bad = await page.evaluate(() => [...document.querySelectorAll('.view, .col, #side .scroll, .bcard, .pickrow, .composer .chips, .menu, .branchpop, .branchchip, .item')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.id));
  if (bad.length) { wrong++; console.error(name, mode, width, bad.join(' | ')); }
  await page.screenshot({ path: here(`../screenshots/chat-branches/${name}-${mode}-${width}.png`) });
  await page.close();
};
while (jobs.length) await Promise.all(jobs.splice(0, 10).map(one));
await browser.close();
console.log(wrong ? `${wrong} to look at` : 'All pictures made');
