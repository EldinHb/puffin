// Makes the pictures in design/screenshots/chat-in-reach, in a browser without a window. Run: node design/prototype-reach/shoot.mjs
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(process.env.MODULES ?? import.meta.url)('@playwright/test');
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
// A pane as wide as the text, a narrow one, and a pane of a laptop at 200%.
const SIZES = { wide: [760, 620], narrow: [320, 620], zoomed: [420, 330] };
const CASES = ['result', 'busy', 'trouble', 'stopped', 'both', 'team', 'open', 'many', 'ask', 'askresult'];
// All are measured, and these are kept.
const KEPT = ['result-wide-light', 'both-wide-dark', 'stopped-narrow-light', 'open-wide-light', 'many-wide-dark', 'open-zoomed-light', 'ask-wide-ledger', 'askresult-narrow-light'];
mkdirSync(here('../screenshots/chat-in-reach'), { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
let wrong = 0;
for (const name of CASES) for (const [size, [width, height]] of Object.entries(SIZES)) for (const mode of ['light', 'dark', 'ledger']) {
  if (size !== 'wide' && mode !== 'light') continue;
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  page.on('pageerror', (error) => { wrong++; console.error(name, error.message); });
  await page.goto(`file://${here('index.html')}?case=${name}&mode=${mode}&picture=1`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(100);
  const { bad, foot, chat } = await page.evaluate(() => ({
    bad: [...document.querySelectorAll('.foot, .stands, .standline, .standbody, .askline')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className),
    foot: Math.round([...document.querySelectorAll('.asks, .stands')].reduce((sum, e) => sum + e.getBoundingClientRect().height, 0)),
    chat: Math.round(document.querySelector('.scroll').getBoundingClientRect().height),
  }));
  if (bad.length) { wrong++; console.error('too wide:', name, mode, size, bad.join(' | ')); }
  if (mode === 'light') console.log(name, size, `lines ${foot}px, chat ${chat}px`);
  if (KEPT.includes(`${name}-${size}-${mode}`)) await page.screenshot({ path: here(`../screenshots/chat-in-reach/${name}-${size}-${mode}.png`) });
  await page.close();
}
await browser.close();
console.log(wrong ? `${wrong} to look at` : 'All pictures made');
