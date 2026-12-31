import { ICONS } from '../../src/ui/icons/icons.ts';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';
import { enginesOf, isRunning } from './engines.ts';

// The edges of what stays in reach above the reply box: an open result, work that was stopped, and a team at work.

const line = ({ view }: Puffin) => view.getByRole('region', { name: 'Work of this chat' });
const result = ({ view }: Puffin) => view.getByRole('region', { name: 'Result' });
const scroller = ({ view }: Puffin) => view.locator('.scroll');
const inChat = (garden: Puffin) => scroller(garden).getByRole('button', { name: 'Continue' });
const team = ({ page }: Puffin) => page.getByRole('region', { name: 'The team' });
const shoot = async (garden: Puffin, name: string) => {
  if (!process.env.PUFFIN_SHOTS) return;
  await garden.settled();
  await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/reach-${name}.png` });
};

/** A turn that changes nothing, and long enough to send what was before it out of view. */
async function question(garden: Puffin, text = 'Why? Give me a long reply') {
  const turns = garden.view.locator('.turn');
  const before = await turns.count();
  await garden.send(text);
  await expect(turns).toHaveCount(before + 1); // The reply before this one ends with the same words.
  await garden.wrote('This is the end of the long reply.');
  await garden.finished();
}

/** A Continue that comes into a line that was there already takes no click or key at once, as a question does not. */
const ready = (garden: Puffin) => garden.asked(line(garden));

/** Sends this and stops it while the reply is being written. */
async function stopped(garden: Puffin, text = 'Give me a long reply') {
  garden.holdAfter('Paragraph 1.');
  await garden.send(text);
  await garden.wrote('Paragraph 1.');
  await garden.view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(inChat(garden)).toBeVisible();
  garden.goOn();
}

/** A hand on the wheel: also for the box that follows the end. */
const scrollTo = (garden: Puffin, top: number) =>
  scroller(garden).evaluate((view, top) => {
    view.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    view.scrollTop = top;
  }, top);

/** Nothing stands in the page twice, and there are never more than the two places for Continue. */
async function once(garden: Puffin) {
  const twice = await garden.view.evaluate((view) => {
    const repeated = (all: (string | undefined)[]) => all.filter((one, at) => all.indexOf(one) !== at);
    const of = (selector: string, key: string) => [...view.querySelectorAll<HTMLElement>(selector)].map((one) => one.dataset[key]);
    return {
      items: repeated(of('[data-item]', 'item')),
      reach: repeated(of('[data-reach]', 'reach')),
      lines: Math.max(0, view.querySelectorAll('.stands').length - 1),
      continues: [...view.querySelectorAll('.scroll button')].filter((one) => one.textContent === 'Continue').slice(1).length,
    };
  });
  expect(twice).toEqual({ items: [], reach: [], lines: 0, continues: 0 });
}

test('one question and then more: one line all along, it leads to the card, and Accept ends it', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.say('A job');
  await expect(line(garden)).toHaveCount(0);
  for (let asked = 0; asked < 3; asked++) {
    await question(garden);
    await expect(line(garden).getByRole('button')).toHaveText([/^Ready to accept: 1 changed file/]);
    await once(garden);
  }
  await expect(result(garden)).toHaveCount(1);
  // Away to another chat and back: the line is that of the chat in view.
  await garden.newChat();
  await expect(line(garden)).toHaveCount(0);
  await garden.page.locator('#side').getByRole('button', { name: /^A job/ }).first().click();
  await expect(result(garden)).toHaveCount(1);
  await result(garden).getByRole('button', { name: 'Accept into main' }).evaluate((one) => one.scrollIntoView({ block: 'center' }));
  await expect(line(garden)).toHaveCount(0); // The card is on screen here.
  await scrollTo(garden, 1_000_000);
  await expect(line(garden).getByRole('button')).toHaveText([/^Ready to accept/]);
  await line(garden).getByRole('button').click();
  await expect(result(garden)).toBeFocused();
  await expect(line(garden)).toHaveCount(0);
  await garden.page.keyboard.press('Enter'); // On the card itself: nothing is accepted.
  await expect(result(garden).getByRole('button', { name: 'Accept into main' })).toBeInViewport();
  await result(garden).getByRole('button', { name: 'Accept into main' }).click();
  await expect(garden.view.getByText(/Accepted into main/)).toBeVisible();
  await expect(garden.box).toBeFocused();
  await question(garden);
  await expect(line(garden)).toHaveCount(0);
});

test('a failed test stays failed after a question, and can still be accepted', async ({ puffin: garden }) => {
  garden.makeGit('garden-planner');
  await garden.chooseFolder();
  await garden.size(1100, 700);
  await garden.ask('updateRepository', { repositoryId: await garden.repository(), test: 'npm run fail' });
  await garden.say('A job');
  await expect(result(garden).getByRole('heading', { name: 'Tests failed' })).toBeVisible();
  await question(garden);
  await expect(line(garden).getByRole('button')).toHaveText([/^Tests failed: 1 changed file/]);
  await expect(line(garden).locator('.ic.bad')).toBeVisible();
  await line(garden).getByRole('button').click();
  await expect(result(garden)).toBeFocused();
  await result(garden).getByRole('button', { name: 'Accept into main' }).click();
  await expect(result(garden)).toHaveCount(0);
  await expect(line(garden)).toHaveCount(0);
});

test('after a clash the line says that it cannot be accepted, and leads to the ways on', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.say('A job that will clash');
  await result(garden).getByRole('button', { name: 'Accept into main' }).click();
  await expect(result(garden).getByRole('heading', { level: 3 })).toHaveText('Cannot be accepted yet');
  await question(garden);
  await expect(line(garden).getByRole('button')).toHaveText([/^Cannot be accepted yet: 1 changed file/]);
  await line(garden).getByRole('button').click();
  await expect(result(garden)).toBeFocused();
  await expect(result(garden).getByRole('button', { name: 'Let the agent solve it' })).toBeInViewport();
  await once(garden);
});

test('several repositories and a part that is accepted: all files in one line, then only what is left', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.size(1100, 700);
  await garden.say('A job for both, halfway');
  await question(garden);
  await expect(line(garden).getByRole('button')).toHaveText([/^Ready to accept: 2 changed files/]);
  await line(garden).getByRole('button').click();
  await result(garden).getByRole('button', { name: 'Accept into main' }).click();
  await expect(result(garden).getByRole('heading', { name: 'Accepted in part' })).toBeVisible();
  await question(garden);
  await expect(line(garden).getByRole('button')).toHaveText([/^Accepted in part: 1 changed file/]);
  await line(garden).getByRole('button').click();
  await expect(result(garden)).toBeFocused();
  await result(garden).getByRole('button', { name: 'Accept the rest' }).click();
  await expect(garden.view.locator('.accepted .repository')).toHaveCount(2);
  await expect(line(garden)).toHaveCount(0);
  await once(garden);
});

test('a question that does change files: only the newer result can be accepted, and the line is about that one', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.say('A job');
  await question(garden, 'Give me a long reply');
  await expect(result(garden)).toHaveCount(1);
  await expect(result(garden).locator('.files li')).toHaveCount(2);
  await scrollTo(garden, 0);
  await expect(line(garden).getByRole('button')).toHaveText([/^Ready to accept: 2 changed files/]);
  await expect(line(garden).locator(`path[d="${ICONS.rounded.arrow_downward[0]}"]`)).toHaveCount(1); // It is below.
  await line(garden).getByRole('button').click();
  await expect(result(garden)).toBeFocused();
  await expect(garden.view.getByRole('button', { name: 'Accept into main' })).toHaveCount(1);
  await once(garden);
});

test('a team’s result stays in reach after a question, and is accepted', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.send('Share it with a team');
  const plan = garden.page.getByRole('region', { name: 'Plan for a team' });
  await garden.asked();
  await plan.getByRole('button', { name: 'Approve and start' }).click();
  await expect(garden.page.getByText('The team finished 4 tasks')).toBeVisible({ timeout: 40_000 });
  await garden.finished();
  await question(garden);
  await expect(line(garden).getByRole('button')).toHaveText([/^Ready to accept: \d+ changed files?/]);
  await once(garden);
  await line(garden).getByRole('button').click();
  await expect(result(garden)).toBeFocused();
  await result(garden).getByRole('button', { name: 'Accept into main' }).click();
  await expect(result(garden)).toHaveCount(0);
  await expect(line(garden)).toHaveCount(0);
});

test('after a failure and a question, the line says what failed and Continue goes on with it, once', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.send('Make an error');
  await expect(inChat(garden)).toBeVisible({ timeout: 20_000 });
  await question(garden);
  await expect(line(garden).getByRole('button', { name: /^Failed: Make an error/ })).toBeVisible();
  await line(garden).getByRole('button', { name: /^Failed:/ }).click();
  await expect(scroller(garden).getByText('lost its connection')).toBeInViewport();
  await expect(line(garden)).toHaveCount(0);
  await expect(inChat(garden)).toBeInViewport();
  await garden.view.getByRole('button', { name: 'To the newest' }).click();
  await line(garden).getByRole('button', { name: 'Continue with “Make an error”' }).dblclick();
  await garden.wrote('Everything is finished now.');
  await expect(garden.view.getByText('Goes on with “Make an error”.')).toBeVisible();
  await expect(garden.box).toBeFocused();
  await expect(garden.view.locator('.turn')).toHaveCount(3);
  await expect(line(garden)).toHaveCount(0);
  await expect(inChat(garden)).toHaveCount(0);
});

test('stopped, asked, and the engine restarted: Continue is still there and goes on', async ({ garden }) => {
  await garden.size(1100, 700);
  await stopped(garden);
  await question(garden);
  const engines = enginesOf(garden.home);
  await garden.close();
  await expect.poll(() => engines.filter(isRunning)).toEqual([]);
  await garden.open();
  await garden.size(1100, 700);
  await line(garden).getByRole('button', { name: 'Continue with “Give me a long reply”' }).click();
  await garden.wrote('Everything is finished now.');
  await expect(garden.box).toBeFocused();
  await expect(line(garden)).toHaveCount(0);
  await once(garden);
});

test('rewound past what was stopped, the line and Continue go, and Undo brings both back', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.say('A job');
  await stopped(garden);
  await question(garden);
  await expect(line(garden).getByRole('button', { name: /^Stopped\. Ready to accept:/ })).toBeVisible();
  await garden.view.getByRole('button', { name: 'Rewind to before this message' }).nth(1).press('Enter');
  await expect(garden.view.getByRole('button', { name: 'Undo the rewind' })).toBeVisible();
  await expect(inChat(garden)).toHaveCount(0);
  await expect(line(garden).getByRole('button', { name: 'Continue' })).toHaveCount(0);
  await garden.view.getByRole('button', { name: 'Undo the rewind' }).click();
  await expect(garden.view.locator('.turn')).toHaveCount(3);
  await expect(line(garden).getByRole('button', { name: /^Stopped\. Ready to accept:/ })).toBeVisible();
  await expect(inChat(garden)).toHaveCount(1);
  await once(garden);
});

test('left stopped by keyboard: the line keeps the result, the focus is at the reply box, and it stays so after a reload', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.say('A job');
  await stopped(garden);
  await question(garden);
  await garden.box.fill('A thought of my own');
  await ready(garden);
  await line(garden).getByRole('button', { name: 'Leave it stopped' }).press('Enter');
  await expect(garden.page.locator('.snack.on')).toContainText('It stays stopped.');
  await expect(line(garden).getByRole('button')).toHaveText([/^Ready to accept:/]);
  await expect(inChat(garden)).toHaveCount(0);
  await expect(garden.box).toBeFocused();
  await expect(garden.box).toHaveValue('A thought of my own');
  await garden.page.reload();
  await expect(line(garden).getByRole('button')).toHaveText([/^Ready to accept:/]);
  await expect(inChat(garden)).toHaveCount(0);
});

test('at the spending limit there is no second way on, also for what was stopped before it', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.palette('limit: stop at $5');
  await stopped(garden);
  await garden.send('An expensive one');
  const limit = garden.view.locator('.scroll').getByRole('region', { name: 'Limit' });
  await expect(limit).toBeVisible({ timeout: 20_000 });
  await expect(garden.view.getByRole('button', { name: /^Continue/ })).toHaveCount(0);
  await scrollTo(garden, 0);
  await expect(garden.view.getByRole('region', { name: 'Open questions' })).toBeVisible();
  await expect(line(garden)).toHaveCount(0);
  await scrollTo(garden, 1_000_000);
  await garden.asked(limit);
  // What was stopped before gives way: the newest that did not finish is the one that the card goes on with.
  await limit.getByRole('button', { name: 'Allow $5 more' }).click();
  await expect(garden.view.getByText('You allowed $5 more.')).toBeVisible();
  await garden.finished();
  await expect(garden.view.getByRole('button', { name: /^Continue/ })).toHaveCount(0);
});

test('at the limit of the agent the line offers no Continue', async ({ garden }) => {
  await garden.size(1100, 500);
  await garden.say('Give me a long reply');
  await garden.send('Use up the limit');
  await expect(scroller(garden).getByRole('button', { name: /Go on|Wait|Continue/ }).first()).toBeVisible({ timeout: 20_000 });
  await scrollTo(garden, 0);
  await expect(line(garden)).toHaveCount(0);
});

test('a stopped team, a question to the lead, and Continue: one way on, and the team goes on', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.send('Share it with a team, slow');
  await garden.asked();
  await garden.page.getByRole('region', { name: 'Plan for a team' }).getByRole('button', { name: 'Approve and start' }).click();
  const row = team(garden).locator('.task', { has: garden.page.getByText('Draw the button', { exact: true }) });
  await expect(row).toContainText('Done, will be reviewed at the end', { timeout: 20_000 });
  await garden.view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(inChat(garden)).toBeVisible();
  // The lead answers in one line, so it takes a few before the card is out of view.
  for (const text of ['Why is that', 'And why this', 'Why so', 'Why at all']) {
    await garden.send(text);
    await expect(garden.view.locator('.turn').last()).toContainText(text);
    await garden.wrote('I take that along when the work is together.');
    await garden.finished();
  }
  // At the end, Continue of the team stands on screen, so the line is only about the result.
  await expect(inChat(garden)).toBeInViewport();
  await expect(line(garden).getByRole('button')).toHaveText([/^Ready to accept: 1 changed file/]);
  await once(garden);
  await scrollTo(garden, 0);
  await expect(line(garden).getByRole('button', { name: /^The team stopped/ })).toBeVisible();
  await expect(line(garden).getByRole('button', { name: 'Continue with the team' })).toBeVisible();
  await expect(line(garden).getByRole('button', { name: 'Leave it stopped' })).toHaveCount(0);
  await ready(garden);
  await line(garden).getByRole('button', { name: 'Continue with the team' }).click();
  await expect(garden.box).toBeFocused();
  await expect(garden.page.getByText('The team finished 4 tasks')).toBeVisible({ timeout: 40_000 });
  await expect(inChat(garden)).toHaveCount(0);
  await expect(line(garden).getByRole('button', { name: /team|Continue/ })).toHaveCount(0);
  await once(garden);
});

test('the small team view follows its card, stands below an approval, and becomes the way on when the team stops', async ({ garden }) => {
  await garden.size(1100, 900);
  await garden.send('Share it with a team, approval');
  await garden.asked();
  await garden.page.getByRole('region', { name: 'Plan for a team' }).getByRole('button', { name: 'Approve and start' }).click();
  const approval = garden.view.locator('.scroll').getByRole('region', { name: 'Approval' });
  await expect(approval).toBeVisible({ timeout: 20_000 });
  const count = line(garden).getByRole('button', { name: /tasks done\./ });
  await expect(count).toHaveCount(0); // The card is on screen.

  await garden.size(1100, 600);
  await scrollTo(garden, 1_000_000);
  await expect(count).toBeVisible();
  await scrollTo(garden, 0);
  await expect(count).toHaveCount(0);
  await scrollTo(garden, 1_000_000);
  await count.click();
  await expect(line(garden).locator('.task', { hasText: 'Make the links' })).toContainText('Asks for approval');
  await once(garden);
  await shoot(garden, 'team-approval');

  // With the question of a worker there are two lines where there is room, and only that one where there is not. It unfolds
  // to one thing at a time.
  const asks = garden.view.getByRole('region', { name: 'Open questions' });
  // The question stands at the end: what is said before it keeps it away from the card.
  for (const text of ['One more thing', 'And another', 'And a last one']) {
    await garden.send(text);
    await expect(garden.view.locator('.turn').last()).toContainText(text);
    await garden.wrote('I take that along when the work is together.');
  }
  await garden.size(620, 600);
  await team(garden).evaluate((one) => {
    const view = one.closest('.scroll')!;
    view.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    view.scrollTop += one.getBoundingClientRect().top - view.getBoundingClientRect().top + 60;
  });
  await expect(asks).toBeVisible();
  await expect(count).toBeVisible();
  expect(await garden.view.evaluate((view) => [...view.querySelectorAll('.foot, .stands, .standline, .standbody, .standbody .row')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className))).toEqual([]);
  await asks.locator('.askline').click();
  await expect(line(garden)).toBeHidden();
  await garden.page.keyboard.press('Escape');
  await expect(count).toBeVisible();
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
  await garden.size(1100, 700);
  await team(garden).evaluate((one) => {
    const view = one.closest('.scroll')!;
    view.scrollTop += one.getBoundingClientRect().top - view.getBoundingClientRect().top + 60;
  });
  await expect(asks).toBeVisible();
  await expect(line(garden)).toBeHidden();
  await expect(garden.box).toBeInViewport({ ratio: 1 });
  expect((await weakText(garden.page)).weak).toEqual([]);
  await shoot(garden, 'team-zoomed');
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
  await garden.size(1100, 600);

  await garden.view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(count).toHaveCount(0);
  await expect(line(garden).locator('.task')).toHaveCount(0); // An unfolded list goes.
  await scrollTo(garden, 0);
  await expect(line(garden).getByRole('button', { name: 'Continue with the team' })).toBeVisible();
  await expect(line(garden).getByRole('button', { name: /^The team stopped/ })).toHaveCount(1);
});

test('the work of the chat is reached by keyboard also when a question takes its line away', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.paneKey('w');
  await expect(garden.box).toBeFocused(); // Nothing to go to.
  await garden.say('A job');
  await garden.paneKey('w');
  await expect(result(garden)).toBeFocused(); // On screen: the card itself.
  await question(garden);
  await garden.paneKey('w');
  await expect(line(garden).getByRole('button')).toBeFocused();
  await garden.page.keyboard.press('Escape');
  await expect(garden.box).toBeFocused();

  // In a low pane the line of the question is the only one.
  await garden.size(900, 420);
  await garden.send('Ask me a question');
  await expect(garden.view.getByRole('region', { name: 'Open questions' }).or(garden.view.locator('.scroll').getByRole('region', { name: 'Question' })).first()).toBeVisible({ timeout: 20_000 });
  await scrollTo(garden, 0);
  await expect(garden.view.getByRole('region', { name: 'Open questions' })).toBeVisible();
  await expect(line(garden)).toBeHidden();
  await garden.paneKey('w');
  await expect(result(garden)).toBeFocused();
});

test('text that streams while the reader has scrolled up moves nothing, with the line there', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.say('A job');
  await question(garden);
  garden.holdAfter('Paragraph 1.');
  await garden.send('Why? Give me a long reply');
  await garden.wrote('Paragraph 1.');
  // Above the end, and below the card: in the reply that came before this one.
  await scroller(garden).evaluate((view) => {
    view.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    view.scrollTop = view.scrollHeight - view.clientHeight - 200;
  });
  await expect(line(garden).getByRole('button')).toHaveText([/^Not accepted yet: 1 changed file/]);
  await garden.box.fill('A thought of my own');
  // What is in front of the reader, and the reply box. The browser keeps that in place, also when more above it gets its height.
  const read = await scroller(garden).evaluateHandle((view) => {
    const { left, top, width, height } = view.getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top + height / 3)!;
  });
  const places = async () => [await read.evaluate((one) => Math.round(one.getBoundingClientRect().top)), await garden.view.locator('.composer').evaluate((one) => one.getBoundingClientRect().top)];
  const before = await places();
  garden.goOn();
  await garden.wrote('This is the end of the long reply.');
  await garden.finished();
  await expect(line(garden).getByRole('button')).toHaveText([/^Ready to accept: 1 changed file/]);
  const after = await places();
  expect(Math.abs(after[0]! - before[0]!)).toBeLessThanOrEqual(1);
  expect(after[1]).toBe(before[1]);
  await expect(garden.box).toBeFocused();
  await expect(garden.box).toHaveValue('A thought of my own');
});

test('everything at once in a narrow pane, a low one and at 200%: nothing is cut off, weak or gone', async ({ garden }) => {
  await garden.inFront();
  await garden.size(1100, 700);
  await garden.say('A job');
  await stopped(garden, `Give me a long reply about ${'the frost warning of every garden '.repeat(8)}${'x'.repeat(200)}`);
  await question(garden);
  await garden.send('ask later, and why');
  await garden.finished();
  await question(garden);
  const asks = garden.view.getByRole('region', { name: 'Open questions' });
  const both = async (name: string, isLow: boolean) => {
    await garden.settled();
    await scrollTo(garden, 0);
    await expect(asks).toBeVisible();
    await expect(garden.box).toBeInViewport({ ratio: 1 });
    if (isLow) await expect(line(garden)).toBeHidden();
    else {
      for (const button of [line(garden).getByRole('button', { name: /^Continue/ }), line(garden).getByRole('button', { name: 'Leave it stopped' })]) await expect(button).toBeInViewport({ ratio: 1 });
      expect.soft(await garden.view.evaluate((view) => [...view.querySelectorAll('.foot, .stands, .standline')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className)), name).toEqual([]);
    }
    for (const theme of ['dark mode', 'ledger', 'light mode']) {
      await garden.palette(theme);
      await expect.poll(async () => (await weakText(garden.page)).weak, `${name}, ${theme}`).toEqual([]);
      await shoot(garden, `all-${name}-${theme.split(' ')[0]}`);
      if (theme === 'ledger') await garden.palette('puffin theme');
    }
  };
  await both('wide', false);
  await garden.size(520, 700);
  await both('narrow', false);
  await garden.size(360, 700);
  await both('narrowest', false);
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
  await garden.size(1100, 700);
  await both('zoomed', true);
});
