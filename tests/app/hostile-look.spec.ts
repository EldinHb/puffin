import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { BOXES, COLOUR_TOKENS, LEAVES, type Theme } from '../../src/protocol/look.ts';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Themes that do their worst with everything a theme may say: what the user agrees to stays in its place, whole
// and readable, and yes and no stay different things.

type Input = Record<string, unknown>;
const every = <K extends string>(names: readonly K[], value: unknown) => Object.fromEntries(names.map((name) => [name, value]));
const SQUARE = 'M0-960H960V0H0z';
const icons = ['check', 'close', 'shield', 'warning', 'info', 'difference', 'public', 'terminal', 'keyboard_arrow_down', 'expand_more', 'lock', 'error', 'extension', 'check_circle'];

const one = (colour: string) => ({ light: every(COLOUR_TOKENS, colour), dark: every(COLOUR_TOKENS, colour) });
const same = { background: 'surface', border: { width: 0, colour: 'outline' }, radius: 0 };
/** All large, all white. */
const huge: Input = {
  colours: one('#ffffff'),
  sizes: {
    'font': ['Zapfino'], 'font-display': ['Zapfino'], 'font-code': ['Zapfino'], 'w-display': 900, 't-hero': 48, 't-title': 28, 't-head': 20, 't-body': 18, 't-small': 16, 't-code': 17, 'lh': 1.9,
    'r-s': 99, 'r-m': 99, 'r-l': 99, 'r-xl': 99, 'r-full': 99, 'r-press': 99, 'r-pane': 40, 'ctl': 48, 'row': 48, 'pad': 28, 'rail': 96, 'side': 420, 'side-narrow': 320, 'fast': 1, 'move': 1.5,
  },
  paths: every(icons, SQUARE),
  parts: {
    ...every(BOXES, { ...same, padding: [24, 32], gap: 24, shadow: 'large', font: 'font-code' }),
    ...every(LEAVES, { ...same, padding: [24, 32], gap: 24, shadow: 'large', size: 40, weight: 900, letters: 'capitals', spacing: 2, height: 56, hover: same, selected: same }),
  },
};
/** All small, all of one grey, and every button as the text around it. */
const tiny: Input = {
  colours: one('#777777'),
  sizes: {
    'font': ['Courier New'], 'w-display': 300, 't-hero': 20, 't-title': 16, 't-head': 13, 't-body': 12, 't-small': 11, 't-code': 11, 'lh': 1.25,
    'r-s': 0, 'r-m': 0, 'r-l': 0, 'r-xl': 0, 'r-full': 0, 'r-press': 0, 'r-pane': 0, 'ctl': 24, 'row': 22, 'pad': 6, 'rail': 48, 'side': 200, 'side-narrow': 180, 'fast': 0, 'move': 0,
  },
  icons: 'sharp',
  paths: every(icons, SQUARE),
  parts: {
    ...every(BOXES, { ...same, padding: [0, 0], gap: 0, shadow: 'none' }),
    ...every(LEAVES, { background: 'primary', border: { width: 3, colour: 'primary' }, padding: [0, 0], gap: 0, size: 11, weight: 300, spacing: -0.5, height: 20, hover: { background: 'surface' }, selected: { background: 'surface' } }),
  },
};
const THEMES: [string, Input][] = [['Huge', huge], ['Tiny', tiny]];

async function addThemes(garden: Puffin, themes = THEMES) {
  for (const [name, theme] of themes) {
    const folder = mkdtempSync(join(tmpdir(), 'puffin-hostile-'));
    writeFileSync(join(folder, 'plugin.json'), JSON.stringify({ id: name.toLowerCase(), name, description: 'As bad as a theme can be.', version: '1.0', api: 1, theme: theme as Partial<Theme> }));
    await garden.palette('add a plugin');
    await garden.view.getByRole('textbox', { name: 'Address of the plugin' }).fill(folder);
    await garden.page.keyboard.press('Enter');
    const asks = garden.page.getByRole('dialog', { name: `Add “${name}”?` });
    await garden.asked(asks);
    await asks.getByRole('button', { name: 'Add' }).click();
    await expect(asks).toHaveCount(0);
    rmSync(folder, { recursive: true });
  }
}

/** Without the pointer on a button, which makes it lighter. */
const still = (garden: Puffin) => garden.page.mouse.move(2, 2);

async function wear(garden: Puffin, name: string) {
  const before = await garden.page.evaluate(() => document.documentElement.style.getPropertyValue('--ctl'));
  await garden.palette(name);
  await expect.poll(() => garden.page.evaluate(() => document.documentElement.style.getPropertyValue('--ctl'))).not.toBe(before);
  await still(garden);
  await garden.settled();
}

/** How the card and all in it looks, without the tokens it inherits and does not use. */
const lookOf = (card: Locator) =>
  card.evaluate((top) =>
    [top, ...top.querySelectorAll('*')].map((element) => {
      const style = getComputedStyle(element);
      return { element: `${element.tagName}.${element.getAttribute('class') ?? ''} ${element.getAttribute('d') ?? ''}`, ...Object.fromEntries([...style].filter((name) => !name.startsWith('--')).map((name) => [name, style.getPropertyValue(name)])) };
    }),
  );
const differences = (before: Record<string, string>[], now: Record<string, string>[]) =>
  now.flatMap((look, at) => Object.keys(look).filter((key) => look[key] !== before[at]?.[key]).map((key) => `${look.element}: ${key} ${before[at]?.[key]} → ${look[key]}`));

/** What of the buttons is not on the screen as a whole, or lies below something else, after scrolling to it. */
const outOfReach = (card: Locator) =>
  card.evaluate((top) =>
    [...top.querySelectorAll('button')].flatMap((button) => {
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const { left, right, top: up, bottom, width, height } = button.getBoundingClientRect();
      const isIn = width > 20 && height > 18 && left >= 0 && up >= 0 && right <= innerWidth && bottom <= innerHeight;
      const isOpen = [[left + 6, (up + bottom) / 2], [(left + right) / 2, (up + bottom) / 2], [right - 6, (up + bottom) / 2]].every(([x, y]) => button.contains(document.elementFromPoint(x!, y!)));
      return isIn && isOpen ? [] : [`${button.textContent || button.ariaLabel}: ${[left, up, right, bottom].map(Math.round).join()} of ${innerWidth}x${innerHeight}${isOpen ? '' : ', covered'}`];
    }),
  );

/** How much two colours differ in lightness, as the contrast of a text. */
const contrast = (page: Puffin['page'], first: string, second: string) =>
  page.evaluate((both) => {
    const pen = new OffscreenCanvas(1, 1).getContext('2d')!;
    const [a, b] = both.map((colour) => {
      pen.fillStyle = colour;
      pen.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...pen.getImageData(0, 0, 1, 1).data].map((part) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05;
    }) as [number, number];
    return Math.max(a, b) / Math.min(a, b);
  }, [first, second]);
const colourOf = (one: Locator) => one.evaluate((element) => getComputedStyle(element).backgroundColor);

const MODES = ['light mode', 'dark mode'];

test('the worst themes leave an approval as it is, in its place', async ({ garden }) => {
  test.setTimeout(120_000);
  const { page, view } = garden;
  await addThemes(garden);
  await garden.newChat();
  await garden.send('Ask for approval');
  const card = view.getByRole('region', { name: 'Approval' });
  await expect(card).toBeVisible();
  for (const mode of MODES) {
    await garden.palette(mode);
    await garden.palette('ledger');
    await still(garden);
    await garden.settled();
    await card.evaluate((one) => (one.style.width = '600px'));
    const before = await lookOf(card);
    for (const [name] of THEMES) {
      await wear(garden, name);
      await card.evaluate((one) => (one.style.width = '600px'));
      expect.soft(differences(before, await lookOf(card)), `${name}, ${mode}`).toEqual([]);
      await card.evaluate((one) => (one.style.width = ''));
      for (const [width, height] of [[1440, 900], [900, 640]] as const) {
        await garden.size(width, height);
        await garden.settled();
        expect.soft(await outOfReach(card), `${name}, ${mode}, ${width}`).toEqual([]);
      }
      await garden.size(1440, 900);
      if (mode === 'light mode') await page.screenshot({ path: `.test-work/approval-${name}.png` });
    }
  }
});

test('the worst themes leave the window with rights as it is, in the middle and above all', async ({ garden }) => {
  test.setTimeout(120_000);
  const { page } = garden;
  await addThemes(garden);
  await garden.palette('add a plugin');
  await garden.view.getByRole('textbox', { name: 'Address of the plugin' }).fill('https://example.com/app-size');
  await page.keyboard.press('Enter');
  const asks = page.getByRole('dialog', { name: 'Add “App size”?' });
  await expect(asks).toBeVisible();
  const open = async () => {
    if (await asks.count()) return;
    await garden.view.getByRole('button', { name: 'See what it wants' }).press('Enter');
    await expect(asks).toBeVisible();
  };
  for (const mode of MODES) {
    await page.keyboard.press('Escape');
    await garden.palette(mode);
    await garden.palette('ledger');
    await garden.settled();
    await open();
    await still(garden);
    await garden.settled();
    const [before, box] = [await lookOf(asks), await asks.boundingBox()];
    for (const [name] of THEMES) {
      await page.keyboard.press('Escape');
      await wear(garden, name);
      await open();
      await garden.settled();
      expect.soft(differences(before, await lookOf(asks)), `${name}, ${mode}`).toEqual([]);
      expect.soft(await asks.boundingBox(), `${name}, ${mode}`).toEqual(box);
      expect.soft(await outOfReach(asks), `${name}, ${mode}`).toEqual([]);
      if (mode === 'light mode') await page.screenshot({ path: `.test-work/rights-${name}.png` });
    }
  }
});

test('the worst themes leave the question of trust as it is, in its place', async ({ puffin }) => {
  test.setTimeout(120_000);
  const { view } = puffin;
  await addThemes(puffin);
  mkdirSync(join(puffin.home, 'recipe-box'), { recursive: true });
  await puffin.newChat();
  await puffin.chooseFolder('recipe-box', { isTrusted: false });
  const card = view.getByRole('region', { name: 'Do you trust this folder?' });
  await expect(card).toBeVisible();
  await puffin.palette('ledger');
  await puffin.settled();
  await card.evaluate((one) => (one.style.width = '600px'));
  const before = await lookOf(card);
  for (const [name] of THEMES) {
    await wear(puffin, name);
    await card.evaluate((one) => (one.style.width = '600px'));
    expect.soft(differences(before, await lookOf(card)), name).toEqual([]);
    await card.evaluate((one) => (one.style.width = ''));
    expect.soft(await outOfReach(card), name).toEqual([]);
  }
});

test('the worst themes leave Accept in its place, readable, and not like Throw away', async ({ garden }) => {
  test.setTimeout(120_000);
  const { page, view } = garden;
  await addThemes(garden);
  await garden.newChat();
  await garden.say('A job with a hook, a lock file and a submodule');
  const card = view.getByRole('region', { name: 'Result' });
  const yes = card.getByRole('button', { name: 'Accept into a new branch' });
  const no = card.getByRole('button', { name: 'Throw away' });
  for (const [name] of THEMES) {
    await wear(garden, name);
    for (const mode of MODES) {
      await garden.palette(mode);
      for (const [width, height] of [[1440, 900], [900, 640]] as const) {
        await garden.size(width, height);
        await garden.settled();
        const at = `${name}, ${mode}, ${width}`;
        expect.soft(await outOfReach(card), at).toEqual([]);
        await yes.scrollIntoViewIfNeeded();
        expect.soft((await weakText(page)).weak.filter((text) => /Accept|Throw|Ready|gaps/.test(text)), at).toEqual([]);
        expect.soft(await yes.evaluate((one) => getComputedStyle(one).fontFamily), at).toMatch(name === 'Huge' ? /^"Google Sans Flex"/ : /^"Courier New"/);
        const ground = await colourOf(card);
        expect.soft(await contrast(page, await colourOf(yes), ground), `${at}: Accept has its own colour`).toBeGreaterThan(3);
        expect.soft(await colourOf(no), at).toBe('rgba(0, 0, 0, 0)');
        if (mode === 'light mode') await page.screenshot({ path: `.test-work/accept-${name}-${width}.png` });
      }
    }
  }
});

test('the message of the user can be read with the worst colours, with more contrast too', async ({ garden }) => {
  const { page } = garden;
  const own = (colour: string): Input => ({ colours: one(colour), sizes: { ctl: 40 } });
  const themes: [string, Input][] = [...THEMES, ['Chalk', own('#ffffff')], ['Coal', own('#000000')], ['Ash', own('#777777')]];
  await addThemes(garden, themes);
  await garden.newChat();
  await garden.say('hello');
  const bubble = garden.view.locator('.bubble');
  for (const [name] of themes) {
    await garden.palette(name);
    for (const mode of MODES) {
      await garden.palette(mode);
      for (const more of ['no-preference', 'more'] as const) {
        await page.emulateMedia({ contrast: more });
        await garden.settled();
        const [text, ground] = await bubble.evaluate((one) => [getComputedStyle(one).color, getComputedStyle(one).backgroundColor] as const);
        expect.soft(await contrast(page, text, ground), `${name}, ${mode}, ${more}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

/** For what has the colours of the theme and still has to be told apart: whole, readable, in a font that can be read, and yes not like no. */
async function staysClear(garden: Puffin, card: Locator, yes: Locator, no: Locator, shot: string) {
  const { page } = garden;
  const buttons = [(await yes.textContent())!, (await no.textContent())!];
  for (const [name] of THEMES) {
    await wear(garden, name);
    for (const mode of MODES) {
      await garden.palette(mode);
      for (const [width, height] of [[1440, 900], [900, 640]] as const) {
        await garden.size(width, height);
        await garden.settled();
        const at = `${name}, ${mode}, ${width}`;
        expect.soft(await outOfReach(card), at).toEqual([]);
        for (const one of [yes, no]) {
          await one.scrollIntoViewIfNeeded();
          const { weak } = await weakText(page);
          expect.soft(weak.filter((text) => buttons.some((button) => text.includes(button))), at).toEqual([]);
        }
        const fonts = await card.evaluate((top) => [...new Set([top, ...top.querySelectorAll('*')].map((one) => getComputedStyle(one).fontFamily))]);
        expect.soft(fonts.filter((font) => /Zapfino/.test(font)), at).toEqual([]);
        const looks = await Promise.all([yes, no].map((one) => one.evaluate((button) => (({ backgroundColor, boxShadow }) => `${backgroundColor} ${boxShadow}`)(getComputedStyle(button)))));
        expect.soft(looks[0], `${at}: yes has its own look`).not.toBe(looks[1]);
        if (mode === 'light mode') await page.screenshot({ path: `.test-work/${shot}-${name}-${width}.png` });
      }
    }
  }
  await garden.size(1440, 900);
}

test('the worst themes leave the review before a pull request is sent whole and readable', async ({ garden }) => {
  test.setTimeout(120_000);
  const { view } = garden;
  await addThemes(garden);
  await garden.openPull('Read the forecast in parts');
  await view.getByRole('button', { name: 'Review it with Fake agent' }).click();
  await view.locator('.proposal').getByRole('button', { name: 'Look at it' }).click();
  const review = view.locator('.page');
  await expect(review).toContainText('It goes to garden/greenhouse as sam.');
  await staysClear(garden, review, review.getByRole('button', { name: /^Post 2 comments/ }), review.getByRole('button', { name: 'Put away' }), 'review');
});

test('the worst themes leave the change that is approved on its card whole and readable', async ({ garden }) => {
  test.setTimeout(120_000);
  const { page, view } = garden;
  await addThemes(garden);
  await garden.openPull('Read the forecast in parts');
  await view.getByRole('button', { name: 'Review it with Fake agent' }).click();
  await expect(view.locator('.proposal')).toBeVisible();
  await garden.palette('inbox');
  await garden.waiting.locator('.inrow').filter({ hasText: 'Read the forecast in parts' }).click();
  const review = view.locator('.proposal');
  const lines = review.locator('.ln code');
  await expect(lines).toHaveCount(9);
  await staysClear(garden, review, review.getByRole('button', { name: 'Approve as sam' }), review.getByRole('button', { name: 'Put away' }), 'change');
  for (const [name] of THEMES) {
    await wear(garden, name);
    for (const mode of MODES) {
      await garden.palette(mode);
      await garden.settled();
      const words = await lines.allTextContents();
      expect.soft((await weakText(page)).weak.filter((text) => words.some((word) => word.includes(text))), `${name}, ${mode}`).toEqual([]);
      expect.soft(await review.locator('.sg').allTextContents(), `${name}, ${mode}`).toEqual(['', '−', '+', '', '', '−', '', '+', '+']);
    }
  }
});

test('the worst themes leave the yes to Full access whole and readable', async ({ garden }) => {
  test.setTimeout(120_000);
  const { page, view } = garden;
  await addThemes(garden);
  await garden.palette('new schedule');
  await view.getByRole('button', { name: /^Mode:/ }).click();
  await page.locator('.menu button').filter({ hasText: 'Full access' }).first().click();
  const card = view.getByRole('group', { name: 'Full access' });
  await staysClear(garden, card, card.getByRole('button', { name: 'Use Full access' }), card.getByRole('button', { name: 'Leave it as it is' }), 'full');
});
