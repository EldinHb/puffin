// Makes the pictures in design/screenshots/specialists, in a browser without a window. Run: node design/prototype-specialists/shoot.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(process.env.MODULES ?? import.meta.url)('@playwright/test');
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const NAMES = ['plan', 'plan-change', 'plan-agent-missing', 'plan-narrow', 'work', 'by-itself-limit', 'look', 'asked-again', 'choice', 'choice-running', 'settings', 'settings-edit', 'settings-states'];
// CHROMIUM names a browser to use when Playwright has not downloaded its own.
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
let wrong = 0;
await Promise.all(['light', 'dark'].flatMap((mode) => [[1440, 900], [1100, 700]].map(async ([width, height]) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (error) => { wrong++; console.error(error.message); });
  for (const [at, name] of NAMES.entries()) {
    await page.goto(`file://${here('index.html')}?screen=${at}&mode=${mode}`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(120);
    const over = await page.evaluate(() => [...document.querySelectorAll('.view, .col, #side')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.id));
    if (over.length) { wrong++; console.error(name, mode, width, 'is too wide:', over.join(', ')); }
    await page.screenshot({ path: here(`../screenshots/specialists/${name}-${mode}-${width}.png`) });
  }
})));
await browser.close();
console.log(wrong ? `${wrong} problems` : 'All pictures made');
