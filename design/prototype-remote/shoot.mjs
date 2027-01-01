// Looks over every screen in a browser without a window, and makes the pictures in design/screenshots/remote.
// Run: MODULES=<a folder with node_modules>/package.json node design/prototype-remote/shoot.mjs
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(process.env.MODULES ?? import.meta.url)('@playwright/test');
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const SIZES = { small: [320, 568], phone: [390, 760], turned: [844, 390], tablet: [820, 1100], large: [1180, 800], window: [1280, 800] };
// By number in SCREENS of data.js, with the sizes that are kept.
const KEPT = ['3-window-light', '4-window-light', '5-window-light', '7-window-dark', '9-phone-light', '11-small-light', '16-phone-light', '18-phone-light', '18-small-dark', '19-phone-light', '20-phone-light', '21-phone-dark', '22-phone-dark', '22-turned-light', '23-phone-light', '26-phone-light', '28-phone-light', '30-phone-light', '16-tablet-light', '17-tablet-light', '35-phone-light'];
mkdirSync(here('../screenshots/remote'), { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const page = await browser.newPage();
await page.goto(`file://${here('app.html')}`);
const all = await page.evaluate(() => SCREENS.map(([name, , size]) => ({ name, size })));
await page.close();
let wrong = 0;
const jobs = all.flatMap(({ name, size: usual }, i) => Object.entries(SIZES).flatMap(([size, box]) => ['light', 'dark'].map((mode) => ({ i, name, usual, size, box, mode }))))
  .filter(({ i, usual, size, mode }) => (usual !== 'window' || size === 'window') && (mode === 'light' || KEPT.includes(`${i}-${size}-dark`)));
async function look({ i, name, size, box: [width, height], mode }) {
  const isTouch = size !== 'window';
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, reducedMotion: 'reduce', hasTouch: isTouch });
  const page = await context.newPage();
  page.on('pageerror', (error) => { wrong++; console.error(name, size, error.message); });
  await page.goto(`file://${here('app.html')}?screen=${i}&mode=${mode}${isTouch ? '&touch=1' : ''}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(80);
  const bad = await page.evaluate((isTouch) => {
    const seen = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !e.closest('[inert], .fakekeys, .demopage, .snack:not(.on)');
    const top = document.querySelector('dialog[open]') ?? document.querySelector('.menu') ?? document;
    const small = !isTouch ? [] : [...top.querySelectorAll('button, input, textarea, [role=tab], [role=option]')].filter(seen).filter((e) => !e.matches('.no, .switch, .composer textarea')).filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.height < 43.5 || r.width < 43.5); }).map((e) => `small ${e.className || e.tagName} ${e.getAttribute('aria-label') ?? e.textContent.slice(0, 20)} ${Math.round(e.getBoundingClientRect().width)}×${Math.round(e.getBoundingClientRect().height)}`);
    const out = [...top.querySelectorAll('button, input, h1, h2, p, code')].filter(seen).filter((e) => !e.closest('.termkeys, .lines, .tabs, .sr')).filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => `outside ${e.className || e.tagName} ${e.textContent.slice(0, 24)}`);
    const nameless = [...top.querySelectorAll('button, input, textarea')].filter(seen).filter((e) => !(e.getAttribute('aria-label') ?? e.closest('label')?.textContent ?? e.textContent).trim()).map((e) => `no name ${e.outerHTML.slice(0, 60)}`);
    return [...small, ...out, ...nameless, ...(document.documentElement.scrollWidth > innerWidth ? ['the page scrolls sideways'] : [])];
  }, isTouch);
  if (bad.length) { wrong += bad.length; console.error(`${i} ${name}, ${size}:\n  ${bad.join('\n  ')}`); }
  if (KEPT.includes(`${i}-${size}-${mode}`)) await page.screenshot({ path: here(`../screenshots/remote/${i}-${size}-${mode}.png`) });
  if (process.env.ALL) await page.screenshot({ path: `${process.env.ALL}/${i}-${size}-${mode}.png` });
  await context.close();
}
// Each screen has a page of its own, so a few can go side by side.
await Promise.all(Array.from({ length: 6 }, async () => { while (jobs.length) await look(jobs.shift()); }));
await browser.close();
console.log(wrong ? `${wrong} to look at` : 'All is well');
