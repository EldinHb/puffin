import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// How much a team at work asks: always on its card, and changed there in both directions. Played by the fake agent.

const card = ({ page }: Puffin) => page.getByRole('region', { name: 'The team' });
const chip = (garden: Puffin) => card(garden).getByRole('button', { name: /^How much they ask/ });
const box = ({ page }: Puffin) => page.getByRole('group', { name: 'Full access' });
const snack = ({ page }: Puffin) => page.locator('.snack');
const mode = ({ view }: Puffin) => view.getByRole('button', { name: /^Mode: / });
async function picture(garden: Puffin, name: string) {
  await garden.settled();
  await garden.page.screenshot({ path: `.test-work/pictures/team-${name}.png` });
}

async function show(garden: Puffin, scene: string) {
  await garden.newChat();
  await garden.send(`Show: ${scene}`);
  await expect(chip(garden)).toBeVisible({ timeout: 30_000 });
  await garden.settled();
}

async function choose(garden: Puffin, name: RegExp) {
  await chip(garden).click();
  await garden.page.getByRole('menuitemradio', { name }).click();
}

/** The yes can come under the pointer, so it only counts once it stands there. */
async function answer(garden: Puffin, name: string) {
  await garden.asked(box(garden));
  await box(garden).getByRole('button', { name }).click();
}

test('the card always says how much they ask, and each of the five can be chosen, Full access only with its yes', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  // Of this scene the team stays at work.
  await show(garden, 'team in full access');
  await choose(garden, /^Accept edits/);
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Accept edits');
  await expect(card(garden).getByRole('button', { name: 'Let them ask', exact: true })).toHaveCount(0);

  await chip(garden).press('Enter');
  await expect(page.getByRole('menuitemradio')).toHaveText([/^Ask/, /^Accept edits/, /^Auto.*Another model judges what they do/, /^Auto with Puffin’s safeguards/, /^Full access/]);
  await page.keyboard.press('Escape');
  await expect(chip(garden)).toBeFocused();
  await choose(garden, /^Ask/);
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Ask');
  await expect(chip(garden)).toBeFocused();

  // Only who has no Auto of their own works with the safeguards. The others are named with the reason.
  await choose(garden, /^Auto with Puffin’s safeguards/);
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Auto with Puffin’s safeguards and Accept edits');
  await expect(card(garden)).toContainText(/Auto with Puffin’s safeguards is not there for .+, so (it gets|they get) Accept edits\./);
  await expect(card(garden)).toContainText('only what a safeguard is about asks you');

  // One of them has a model without Auto, and is named with the reason.
  await choose(garden, /^Auto(?! with)/);
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Auto and Accept edits');
  await expect(card(garden)).toContainText(/Auto is not there for .+, so (it gets|they get) Accept edits\. Fake Small cannot judge by itself what is safe\./);
  await expect(card(garden)).toContainText('another model judges');
  await picture(garden, 'auto');

  // The old choice counts until the yes. Enter and Escape say no.
  await choose(garden, /^Full access/);
  await expect(box(garden)).toContainText('Everyone who changes files will do anything without asking');
  await expect(box(garden).getByRole('button', { name: 'Leave it as it is' })).toBeFocused();
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Auto and Accept edits');
  // A click in the first moment is meant for what was there before.
  await box(garden).getByRole('button', { name: 'Use Full access' }).evaluate((button: HTMLElement) => button.click());
  await expect(box(garden)).toBeVisible();
  await garden.settled();
  await picture(garden, 'full-ask');
  await garden.asked(box(garden));
  await page.keyboard.press('Enter');
  await expect(box(garden)).toHaveCount(0);
  await expect(chip(garden)).toBeFocused();
  await choose(garden, /^Full access/);
  await page.keyboard.press('Escape');
  await expect(box(garden)).toHaveCount(0);
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Auto and Accept edits');

  await choose(garden, /^Full access/);
  await answer(garden, 'Use Full access');
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Full access');
  await expect(chip(garden)).toBeFocused();
  await expect(card(garden)).toContainText('They work in Full access and ask nothing, also not before a push.');
  await picture(garden, 'full');
});

test('down with “Let them ask”, and Undo at the bottom gives each what it had, without a yes when none had Full access', async ({ garden }) => {
  const { page } = garden;
  await show(garden, 'team in auto');
  const letThem = card(garden).getByRole('button', { name: 'Let them ask', exact: true });
  await expect(card(garden)).toContainText('“Let them ask” moves everyone in Auto, with Puffin’s safeguards or not, or in Full access to Accept edits. You can undo it.');
  await letThem.click();
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Accept edits');
  await expect(card(garden)).toContainText(/Before “Let them ask”, .+ had Auto\./);
  await picture(garden, 'down');
  await snack(garden).getByRole('button', { name: 'Undo' }).click();
  await expect(box(garden)).toHaveCount(0);
  await expect(card(garden)).toContainText('another model judges');
  await expect(snack(garden)).toContainText('Each has again what it had.');
  await expect(card(garden).getByRole('button', { name: 'Undo “Let them ask”' })).toHaveCount(0);

  // The same from the card, by keyboard.
  await letThem.press('Enter');
  await expect(card(garden)).toBeFocused();
  await card(garden).getByRole('button', { name: 'Undo “Let them ask”' }).press('Enter');
  await expect(chip(garden)).toBeFocused();
  await expect(card(garden)).toContainText('another model judges');
  await expect(page.locator('.fullask')).toHaveCount(0);
});

test('Undo back to Full access asks the same yes, from the bottom and from the card', async ({ garden }) => {
  const { page } = garden;
  await show(garden, 'team in full access');
  await card(garden).getByRole('button', { name: 'Let them ask', exact: true }).click();
  await expect(mode(garden)).toHaveText('Accept edits');
  await snack(garden).getByRole('button', { name: 'Undo' }).click();
  await expect(box(garden)).toContainText('Everyone who changes files will do anything without asking');
  await expect(box(garden).getByRole('button', { name: 'Leave it as it is' })).toBeFocused();
  await expect(mode(garden)).toHaveText('Accept edits');
  await garden.settled();
  await picture(garden, 'undo-ask');
  await answer(garden, 'Leave it as it is');
  await expect(box(garden)).toHaveCount(0);
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Accept edits');

  // It can still be taken back on the card.
  const undo = card(garden).getByRole('button', { name: 'Undo “Let them ask”' });
  await undo.click();
  await expect(box(garden).getByRole('button', { name: 'Leave it as it is' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(undo).toBeFocused();
  await undo.click();
  await answer(garden, 'Use Full access');
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Full access');
  await expect(chip(garden)).toBeFocused();
  await expect(mode(garden)).toHaveText('Team: Full access');
  await expect(undo).toHaveCount(0);
});

test('“Team: Full access” in the reply box leads to the same choice', async ({ garden }) => {
  const { page } = garden;
  await show(garden, 'team in full access');
  const open = async (name: RegExp) => {
    await mode(garden).click();
    await page.getByRole('menuitem', { name: /^How much the team asks/ }).click();
    await page.getByRole('menuitemradio', { name }).click();
  };
  await open(/^Ask/);
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Ask');
  await expect(mode(garden)).toHaveText('Accept edits');
  // Back up from the card, because the chip says nothing of the team any more.
  await choose(garden, /^Full access/);
  await answer(garden, 'Use Full access');
  await expect(mode(garden)).toHaveText('Team: Full access');
  await mode(garden).click();
  await expect(page.getByRole('menu', { name: 'Mode' })).toContainText('This is for your agent. The team works in Full access.');
  await picture(garden, 'reply-menu');
  await page.keyboard.press('Escape');
});

test('after Stop it can still be changed, and counts when the team goes on', async ({ garden }) => {
  const { page } = garden;
  await show(garden, 'team in full access');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();
  await expect(card(garden)).toContainText('Designer · Stopped');
  await card(garden).getByRole('button', { name: 'Let them ask', exact: true }).click();
  await expect(snack(garden)).toContainText('When they go on, they work in Accept edits.');
  await choose(garden, /^Ask/);
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Ask');
  await expect(card(garden).getByRole('button', { name: 'Undo “Let them ask”' })).toHaveCount(0);
  await choose(garden, /^Full access/);
  await answer(garden, 'Use Full access');
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Full access');
  await picture(garden, 'stopped');
});

test('an open question of a worker stays and still needs an answer', async ({ garden }) => {
  const { page } = garden;
  await garden.newChat();
  await garden.send('Share it with a team, approval');
  await garden.asked();
  await page.getByRole('region', { name: 'Plan for a team' }).getByRole('button', { name: 'Approve and start' }).click();
  const asked = page.getByRole('region', { name: 'Approval' });
  await expect(asked).toContainText('npm install nanoid', { timeout: 20_000 });
  await choose(garden, /^Full access/);
  await answer(garden, 'Use Full access');
  await expect(chip(garden)).toHaveAccessibleName('How much they ask: Full access');
  await expect(asked).toBeVisible();
  await expect(asked.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
});

test('the card can be read in light and dark, also in a narrow window', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await show(garden, 'team in full access');
  await card(garden).getByRole('button', { name: 'Let them ask', exact: true }).click();
  await choose(garden, /^Auto(?! with)/);
  await choose(garden, /^Full access/);
  await answer(garden, 'Use Full access');
  await card(garden).getByRole('button', { name: 'Let them ask', exact: true }).click();
  await expect(box(garden)).toHaveCount(0);
  await card(garden).getByRole('button', { name: 'Undo “Let them ask”' }).click();
  for (const theme of ['light mode', 'dark mode']) {
    await garden.palette(theme);
    for (const [width, height] of [[1440, 900], [520, 700]] as const) {
      await garden.size(width, height);
      await box(garden).scrollIntoViewIfNeeded();
      await garden.settled();
      expect.soft((await weakText(page)).weak, `${theme} ${width}`).toEqual([]);
      for (const name of ['Use Full access', 'Leave it as it is']) await expect(box(garden).getByRole('button', { name })).toBeInViewport({ ratio: 1 });
      const isWide = await card(garden).evaluate((element) => element.scrollWidth > element.clientWidth + 1);
      expect(isWide, `${theme} ${width}`).toBe(false);
      await picture(garden, `${theme.split(' ')[0]!}-${width}`);
    }
  }
});
