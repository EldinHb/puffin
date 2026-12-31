import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// A team from the plan in the chat to one result, played by the fake agent.

const shots = process.env.PUFFIN_SHOTS;
const plan = ({ page }: Puffin) => page.getByRole('region', { name: 'Plan for a team' });
const card = ({ page }: Puffin) => page.getByRole('region', { name: 'The team' });
const row = (puffin: Puffin, title: string) => card(puffin).locator('.task', { has: puffin.page.getByText(title, { exact: true }) });
/** The tasks are found a moment after the commands. */
async function find({ page }: Puffin, title: string) {
  await page.keyboard.press('Meta+k');
  await page.keyboard.type(title);
  await page.getByRole('option', { name: new RegExp(`^${title}`) }).click();
}

async function propose(garden: Puffin, text = 'Share a garden with a team') {
  await garden.send(text);
  await expect(plan(garden)).toBeVisible({ timeout: 20_000 });
}

async function begin(garden: Puffin, text?: string) {
  await propose(garden, text);
  await garden.asked();
  await plan(garden).getByRole('button', { name: 'Approve and start' }).click();
}

const isOver = ({ page }: Puffin) => expect(page.getByText('The team finished 4 tasks')).toBeVisible({ timeout: 40_000 });

test('the plan: who does what, how much they ask and the limit can be chosen, and all of it can be refused', async ({ garden }) => {
  const { page } = garden;
  await propose(garden);
  const pick = async (button: string | RegExp, choice: string | RegExp) => {
    await garden.asked();
    await plan(garden).getByRole('button', { name: button }).click();
    await page.getByRole('menuitemradio', { name: choice }).click();
  };
  await garden.waits('Proposes a team');
  // The chat has no limit, so none is chosen.
  await expect(plan(garden).getByRole('button', { name: 'Limit: No limit' })).toBeVisible();
  // Why, in the words of the agent: also when it would rather have done it alone.
  await expect(plan(garden)).toContainText('The links and the button do not touch each other, so two agents can work at the same time.');
  await expect(plan(garden)).toContainText('3 agents work on this, so it uses about 3 times as much as one.');

  await garden.asked();
  await plan(garden).getByRole('button', { name: /^Make the links/ }).click();
  await expect(plan(garden)).toContainText('Give every garden a link that shows it to others.');
  await pick(/^Backend:/, 'Fake Codex');
  await expect(plan(garden).getByRole('button', { name: 'Backend: Fake Codex, Fake Codex Model, Medium. Change' })).toBeVisible();
  await pick(/^Limit/, '$10');
  await expect(plan(garden)).toContainText('The prices of Fake Codex Model and Fake Small are not known, so a limit does not count them.');
  await plan(garden).getByRole('button', { name: /^How much they ask/ }).click();
  await expect(page.getByRole('menuitemradio')).toHaveText([/^Ask/, /^Accept edits/, /^Auto/, /^Auto with Puffin’s safeguards/, /^Full access/]);
  await page.keyboard.press('Escape');
  await pick(/^How much they ask/, /^Ask/);
  await plan(garden).getByRole('switch', { name: 'Review the work' }).click();
  await expect(plan(garden)).toContainText('2 agents work on this');
  await expect(plan(garden).getByRole('button', { name: /^Reviewer:/ })).toHaveCount(0);

  await plan(garden).getByRole('button', { name: 'Approve and start' }).click();
  await page.getByRole('button', { name: 'You approved the plan: 3 tasks, 2 agents' }).click();
  await expect(page.getByText('Backend: links that nobody can guess · Fake Codex, Fake Codex Model, Medium')).toBeVisible();
  await expect(page.getByText('The links and the button do not touch each other, so two agents can work at the same time.')).toBeVisible();
  await expect(page.getByText('The team finished 3 tasks')).toBeVisible({ timeout: 40_000 });
  await expect(page.locator('.composer:visible .use')).toHaveText(/ of \$10$/);

  await propose(garden, 'Another team');
  await expect(plan(garden).getByRole('button', { name: 'Limit: Stop at $10', exact: true })).toBeVisible();
  await plan(garden).getByRole('textbox', { name: 'What should be different' }).fill('Only one agent');
  await garden.asked();
  await plan(garden).getByRole('button', { name: 'Change the plan' }).click();
  await expect(page.getByText('You wanted another plan: “Only one agent”.')).toBeVisible();
  await garden.wrote('I keep in mind what you said.');
});

test('a team to its end, by keyboard: what agents say, one task, one result, and the board', async ({ garden }) => {
  const { page } = garden;
  await propose(garden, 'Share a garden with a team: message, finding, asks the lead');
  await garden.asked();
  await plan(garden).getByRole('button', { name: 'Approve and start' }).press('Enter');
  await expect(garden.box).toBeFocused();
  await expect(card(garden).getByRole('progressbar')).toHaveAttribute('aria-valuemax', '4');

  await card(garden).getByRole('button', { name: /^Read what the agents say/ }).press('Enter');
  const talk = page.getByRole('region', { name: 'What the agents say' });
  await expect(talk).toBeFocused();
  await expect(talk.locator('.say', { hasText: 'The function is called linkTo(garden).' })).toContainText('Backend to Frontend');
  await isOver(garden);
  await expect(talk.locator('.say', { hasText: 'A link of a garden that was removed still works.' })).toContainText('Reviewer found something in “Make the links”, to Backend');
  await talk.getByRole('button', { name: 'Reviewer', exact: true }).press('Enter');
  await expect(talk.locator('.say', { hasText: 'Backend to Frontend' })).toHaveCount(0);
  const about = talk.getByRole('region', { name: 'About Reviewer' });
  await expect(about).toContainText(/, Fake .* tokens read/);
  await talk.getByRole('button', { name: 'What each agent used' }).press('Enter');
  await expect(talk.locator('.tasks li')).toHaveCount(4);
  await expect(talk.locator('.tasks li').first()).toContainText(/Your agent.*tokens read/);

  // Words of the team are not words of the user.
  await expect(page.locator('.bubble')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Your agent heard from the team' })).toHaveCount(2);

  await garden.palette('open the board');
  const board = page.getByRole('region', { name: 'Board' });
  await expect(board.getByRole('region', { name: 'Finish' }).locator('.tcard')).toHaveCount(4);
  await expect(board.locator('.tcard.need')).toHaveCount(3);
  await expect(board.locator('.tcard.need').first()).toContainText('Ready to accept');
  await find(garden, 'Review the work');
  await expect(page.getByRole('tabpanel', { name: 'Review the work' }).getByRole('heading', { name: 'Review the work' })).toBeVisible();
  await garden.palette('share a garden');
  await page.getByRole('button', { name: 'The team finished 4 tasks' }).press('Enter');
  await page.locator('.fold-body .task', { has: page.getByText('Make the links', { exact: true }) }).press('Enter');
  const task = page.getByRole('tabpanel', { name: 'Make the links' });
  await expect(task).toContainText('A link of a garden that was removed still works.Solved');
  await expect(task.getByRole('region', { name: 'src/make-the-links.ts' })).toContainText('Make the links');
  await expect(task).toContainText('I look at the code first.');
  await task.getByRole('button', { name: 'Go to the result' }).press('Enter');
  await page.getByRole('button', { name: 'Accept into main' }).click();
  await expect(page.getByText(/Accepted into main/)).toBeVisible();
  await garden.palette('open the board');
  await expect(board.locator('.tcard.need')).toHaveCount(0);
  await expect(board.locator('.tcard').first()).toContainText('Accepted');

  // Off, it leaves nothing, and what teams do stays in the chat.
  await garden.ask('setPlugin', { pluginId: 'board', isOn: false });
  await expect(board).toHaveCount(0);
  await expect(page.locator('#rail').getByRole('button', { name: 'Board' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Make the links' })).toBeVisible();
});

test('a team at work can get more workers: the card says so, has no review to choose, and the first plan stays as it was', async ({ garden }) => {
  const { page } = garden;
  await begin(garden, 'Share it with a team: more hands');
  const more = page.getByRole('region', { name: 'Plan for more workers' });
  await expect(more).toBeVisible({ timeout: 30_000 });
  await garden.waits('Asks for more workers');
  await expect(more).toContainText('Tester joins the team, in a copy of its own. The others go on as they are.');
  await expect(more.getByRole('switch')).toHaveCount(0);
  await expect(more).not.toContainText('Reviewer');
  if (process.env.PUFFIN_SHOTS) {
    await garden.settled();
    await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/team-more.png` });
  }
  await garden.asked();
  await more.getByRole('button', { name: 'Add to the team' }).press('Enter');
  await page.getByRole('button', { name: 'You added to the team: 1 task, 1 agent' }).press('Enter');
  await expect(page.getByText(/^Tester: five languages · Fake Small/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'You approved the plan: 4 tasks, 3 agents' })).toBeVisible();
  await page.getByRole('button', { name: 'The team finished 5 tasks' }).click({ timeout: 40_000 });
  await page.getByRole('button', { name: /^Read what the agents say/ }).click();
  await expect(page.getByRole('region', { name: 'What the agents say' }).locator('.say', { hasText: 'Tester does the texts.' })).toContainText('Your agent answers');
});

test('more workers can come with a task for one who is there, who has nothing to choose', async ({ garden }) => {
  const { page } = garden;
  await begin(garden, 'Share it with a team: shared hands');
  const more = page.getByRole('region', { name: 'Plan for more workers' });
  await expect(more).toContainText('Tester joins the team, in a copy of its own. Frontend gets more to do too.', { timeout: 30_000 });
  await expect(more.getByRole('button', { name: /Explain the button.*Frontend: knows the button/ })).toBeVisible();
  await expect(more.getByRole('button', { name: /^Frontend: / })).toHaveCount(0);
  await garden.asked();
  await more.getByRole('button', { name: 'Add to the team' }).press('Enter');
  await page.getByRole('button', { name: 'You added to the team: 2 tasks, 1 agent' }).press('Enter');
  await expect(page.getByText(/^Frontend: knows the button · Fake/)).toBeVisible();
});

test('no to more workers leaves the team at work', async ({ garden }) => {
  const { page } = garden;
  await begin(garden, 'Share it with a team: more hands');
  await garden.asked();
  await page.getByRole('region', { name: 'Plan for more workers' }).getByRole('button', { name: 'No more workers' }).click({ timeout: 30_000 });
  await expect(page.getByText('You wanted no more workers.')).toBeVisible();
  await isOver(garden);
});

test('what a worker may do is asked in the chat of the lead, by name, and the board leads to it', async ({ garden }) => {
  const { page } = garden;
  await begin(garden, 'Share it with a team, approval');
  const asked = page.getByRole('region', { name: 'Approval' });
  await expect(asked).toContainText('Puffin asks for your approval, for Backend', { timeout: 20_000 });
  await expect(asked).toContainText('npm install nanoid');
  await expect(asked).toContainText('Backend says: “For a link that nobody can guess.”');
  await expect(row(garden, 'Make the links')).toContainText('Asks for approval');
  await page.locator('#rail').getByRole('button', { name: 'Board' }).click();
  await page.locator('#side').getByRole('button', { name: /^Share it with a team/ }).click();
  const waiting = page.locator('.tcard.need');
  await expect(waiting).toHaveCount(1);
  await waiting.click();
  await expect(asked).toBeFocused();
  await garden.asked();
  await asked.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(asked).toHaveCount(0);
  await expect(garden.box).toBeFocused();
  await isOver(garden);
});

test('a team at work stays in reach: one line says how far it is, and unfolds to who is at something, by keyboard', async ({ garden }) => {
  const { page } = garden;
  const line = page.getByRole('region', { name: 'Work of this chat' });
  const count = line.getByRole('button', { name: /tasks done\./ });
  await garden.size(1100, 900);
  garden.holdAfter('I look at the code'); // Both who build stay at work.
  await begin(garden);
  await expect(row(garden, 'Draw the button')).toContainText('Working', { timeout: 20_000 });
  await expect(line).toHaveCount(0); // The card is on screen itself.

  // The chat stays at its end, and what is said after the card sends its top above the view.
  await garden.size(1100, 700);
  for (const text of ['One more thing', 'And another', 'And a last one']) {
    await garden.send(text);
    await garden.wrote('I take that along when the work is together.');
  }
  await expect(count).toHaveText(/^0 of 4 tasks done\. Backend and Frontend are at work$/);
  await expect(count).toHaveAttribute('aria-expanded', 'false');

  await garden.box.fill('A thought of my own');
  await garden.paneKey('w');
  await expect(count).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(count).toBeFocused();
  await expect(count).toHaveAttribute('aria-expanded', 'true');
  await expect(line.locator('.task b:first-child')).toHaveText(['Make the links', 'Draw the button']);
  await expect(line).toContainText('2 still to come');
  // Two tasks do not scroll, also while the marks of those at work turn: looked at in eight places of a turn.
  const over = await line.locator('.tasks').evaluate((list) =>
    Array.from({ length: 8 }, (_, step) => {
      for (const turning of list.getAnimations({ subtree: true })) {
        turning.pause();
        turning.currentTime = step * 875;
      }
      return list.scrollHeight - list.clientHeight;
    }),
  );
  expect(over).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  if (shots) await page.screenshot({ path: `${shots}/team-line.png` });
  await page.keyboard.press('Tab');
  await expect(line.getByRole('button', { name: /Make the links/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(count).toHaveAttribute('aria-expanded', 'false');
  await expect(garden.box).toBeFocused();
  await expect(garden.box).toHaveValue('A thought of my own');

  await count.click();
  await line.getByRole('button', { name: 'Show the whole team' }).press('Enter');
  await expect(card(garden)).toBeFocused();
  await expect(line).toHaveCount(0);
  await page.getByRole('button', { name: 'To the newest' }).click();
  await expect(count).toHaveAttribute('aria-expanded', 'true'); // As the user left it.

  await line.getByRole('button', { name: /Draw the button/ }).focus();
  garden.goOn();
  await isOver(garden);
  await expect(line.getByRole('button', { name: /tasks done/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
});

test('in a low pane the open list of the team folds for an approval that comes', async ({ garden }) => {
  const { page } = garden;
  const line = page.getByRole('region', { name: 'Work of this chat' });
  const count = line.getByRole('button', { name: /tasks done\./ });
  garden.holdAfter('I look at the code'); // Nobody has asked for anything yet.
  await begin(garden, 'Share it with a team, approval');
  await expect(row(garden, 'Make the links')).toContainText('Working', { timeout: 20_000 });
  await garden.size(1100, 500);
  await garden.send('One more thing');
  await garden.wrote('I take that along when the work is together.');
  await count.click();
  await expect(count).toHaveAttribute('aria-expanded', 'true');

  garden.goOn();
  // Its card, or the line that leads to it: one of the two is on screen.
  const allow = page.getByRole('region', { name: 'Approval' }).getByRole('button', { name: 'Allow', exact: true });
  const strip = page.locator('.foot > .asks');
  await expect(allow.or(strip).first()).toBeInViewport({ timeout: 20_000 });
  await expect(line.locator('.standbody')).toHaveCount(0);
});

test('in a low pane, what moved out of view behind the open list of the team is told when the list folds', async ({ garden }) => {
  const { page } = garden;
  const count = page.getByRole('region', { name: 'Work of this chat' }).getByRole('button', { name: /tasks done\./ });
  const strip = page.locator('.foot > .asks');
  const replies = garden.view.locator('.scroll').getByText('I take that along when the work is together.');
  garden.holdAfter('I look at the code');
  await begin(garden);
  await expect(row(garden, 'Draw the button')).toContainText('Working', { timeout: 20_000 });
  await garden.size(1100, 500);
  await garden.send('One more thing');
  await garden.wrote('I take that along when the work is together.');
  await garden.view.getByRole('button', { name: 'Keep in view' }).last().click();
  await expect(strip).toHaveCount(0); // It is on screen itself.

  await count.click();
  for (const [index, text] of ['And another', 'And a last one'].entries()) {
    await garden.send(text);
    await expect(replies).toHaveCount(index + 2);
  }
  await count.click();
  await expect(strip).toBeInViewport();
});

test('Stop stops all of them, the result names what is missing, and Continue goes on', async ({ garden }) => {
  const { page } = garden;
  await begin(garden, 'Share it with a team, slow');
  await expect(row(garden, 'Draw the button')).toContainText('Done, will be reviewed at the end', { timeout: 20_000 });
  await expect(page.locator('#side')).toContainText('The team is working');
  await expect(garden.box).toHaveAttribute('placeholder', 'Add something while they work');
  await expect(page.getByRole('button', { name: 'Rewind to before this message' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(row(garden, 'Make the links')).toContainText('Stopped');
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result).toContainText('Not in here yet: “Make the links” and “Connect the two”. Accept ends the team, so those will not be done.');
  await expect(result).toContainText('No other agent has reviewed all of this.');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('The team stopped.')).toHaveCount(0);
  await isOver(garden);
  await expect(result.last()).not.toContainText('Not in here yet');
});

test('removing a chat says what it stopped: a team, an agent, or nothing', async ({ garden }) => {
  const { page } = garden;
  const snack = page.locator('.snack.on');
  const remove = (name: string) => page.locator('#side').getByRole('button', { name: new RegExp(`^${name}`) }).press('Delete');
  await begin(garden, 'Share it with a team, slow');
  await expect(row(garden, 'Draw the button')).toContainText('Done, will be reviewed at the end', { timeout: 20_000 });
  await remove('Share it with a team');
  await expect(snack).toContainText('is removed. Its team was stopped. Your files stay as they are.');
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/team-removed.png` });
  await snack.getByRole('button', { name: 'Undo' }).click();
  await expect(row(garden, 'Make the links')).toContainText('Stopped');

  await garden.palette('new chat');
  await garden.say('A job');
  await remove('A job');
  await expect(snack).toContainText('“A job” is removed. Your files stay as they are.');

  await garden.palette('new chat');
  await garden.send('A slow job');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await remove('A slow job');
  await expect(snack).toContainText('is removed. Its agent was stopped. Your files stay as they are.');
});

test('a stopped team goes back as a whole, and comes back stopped; what is accepted of it names what is not in it', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job, but first why it warns');
  await begin(garden, 'Share it with a team, slow');
  await expect(row(garden, 'Draw the button')).toContainText('Done, will be reviewed at the end', { timeout: 20_000 });
  await row(garden, 'Draw the button').click();
  await garden.palette('open the board');
  await garden.palette('first why it warns');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  const back = page.getByRole('button', { name: 'Rewind to before this message' });
  await expect(back).toHaveCount(2);
  await back.last().press('Enter');
  await expect(card(garden)).toHaveCount(0);
  await expect(page.locator('.tcard')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Draw the button' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo the rewind' }).click();
  await expect(row(garden, 'Make the links')).toContainText('Stopped');
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();
  await page.getByRole('button', { name: 'Accept into main' }).click();
  await expect(page.locator('.accepted')).toContainText('Not in it: “Make the links” and “Connect the two”. The team ended before that was done.');
  await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0);
});

test('tests that also fail without the team hold nothing back, and that is said', async ({ garden }) => {
  const { page } = garden;
  await garden.ask('updateRepository', { repositoryId: await garden.repository(), test: 'npm run fail' });
  await begin(garden, 'Share it with a team');
  await isOver(garden);
  await expect(page.getByRole('region', { name: 'Result' })).toContainText('The tests also fail without the work of the team, so they held no task back.');
});

test('one worker can be stopped and go on, while the others work', async ({ garden }) => {
  const { page } = garden;
  await begin(garden, 'Share it with a team, slow');
  await row(garden, 'Make the links').click();
  const task = page.getByRole('region', { name: 'Task' });
  await task.getByRole('button', { name: 'Stop Backend' }).click({ timeout: 20_000 });
  await expect(task).toContainText('Backend · Stopped');
  await expect(card(garden)).toBeVisible();
  await task.getByRole('button', { name: 'Let Backend go on' }).click();
  await isOver(garden);
});

test('while a team works, nothing that is open is made again, moves the reader or loses typed text', async ({ garden }) => {
  const { page } = garden;
  await begin(garden, 'Share it with a team, message, finding');
  await card(garden).getByRole('button', { name: /^Read what the agents say/ }).click({ timeout: 20_000 });
  await garden.palette('open the board');
  await page.evaluate(() => {
    const kept = [...document.querySelectorAll('.content, .content .scroll, .composer textarea, .board, .board > section, .bubble')];
    const entered: string[] = [];
    Object.assign(window, { kept, entered });
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its element below
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const id = this.getAttribute('data-item') ?? this.getAttribute('data-card');
      if (id && typeof options === 'object' && options?.id) entered.push(id);
      return animate.call(this, frames, options);
    };
  });
  await garden.palette('share it');
  await garden.box.fill('Half a sent');
  await garden.palette('agents: share');
  await garden.palette('open the board');
  await isOver(garden);
  await garden.palette('share it');
  await expect(garden.box).toHaveValue('Half a sent');
  const { lost, twice } = await page.evaluate(() => {
    const { kept, entered } = window as unknown as { kept: Element[]; entered: string[] };
    return { lost: kept.filter((one) => !one.isConnected).length, twice: entered.filter((id, at) => entered.indexOf(id) !== at) };
  });
  expect({ lost, twice }).toEqual({ lost: 0, twice: [] });
});

for (const part of ['plan', 'light mode', 'dark mode', 'ledger']) {
  test(`all of it can be read, and nothing is cut off, wide, narrow and at 200%: ${part}`, async ({ garden }) => {
    test.setTimeout(90_000);
    const { page } = garden;
    const look = async (name: string) => {
      await garden.settled();
      expect.soft((await weakText(page)).weak, name).toEqual([]);
      const wide = await page.evaluate(() =>
        [...document.querySelectorAll('.content .scroll, .teamplan, .teamplan .row, .board, .tcard, .taskpage, .taskpage > .row')]
          .filter((one) => one.checkVisibility() && one.scrollWidth > one.clientWidth + 1)
          .map((one) => one.className),
      );
      expect.soft(wide, name).toEqual([]);
    };
    const everywhere = async (theme: string, see: (name: string) => Promise<void>) => {
      await garden.palette(theme);
      for (const [width, height, zoom] of [[1440, 900, 1], [1100, 700, 1], [660, 700, 1], [1440, 900, 2]] as const) {
        await garden.app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(to), zoom);
        await garden.size(width, height);
        await see(`${theme}, ${width}, ${zoom * 100}%`);
      }
      await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    };
    await propose(garden, 'Share it with a team, approval, message');
    if (part === 'plan') {
      for (const theme of ['light mode', 'dark mode', 'ledger']) await everywhere(theme, look);
      return;
    }
    await garden.asked();
    await plan(garden).getByRole('button', { name: 'Approve and start' }).click();
    await expect(page.getByRole('region', { name: 'Approval' })).toBeVisible({ timeout: 20_000 });
    await card(garden).getByRole('button', { name: /^Read what the agents say/ }).click();
    await page.getByRole('button', { name: 'What each agent used' }).click();
    await garden.palette('share it');
    await row(garden, 'Make the links').click();
    await garden.palette('open the board');
    await everywhere(part, (name) => garden.eachTab((at) => look(`${name}, tab ${at}`)));
  });
}

test('wider than Accept edits only by name: the card says who gets less, and Full access takes one yes', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await garden.newChat();
  await garden.send('Show: team plan');
  await expect(plan(garden)).toBeVisible({ timeout: 20_000 });
  const chip = plan(garden).getByRole('button', { name: /^How much they ask/ });
  const choose = async (name: RegExp) => {
    await garden.asked();
    await chip.click();
    await page.getByRole('menuitemradio', { name }).click();
  };
  const without = 'Auto is not there for Frontend and Tester, so they get Accept edits. Fake Small cannot judge by itself what is safe.';
  // Puffin’s safeguards are chosen by name too, and only who has no Auto gets them.
  await choose(/^Auto with Puffin’s safeguards/);
  await expect(chip).toHaveAccessibleName('How much they ask: Auto with Puffin’s safeguards');
  await expect(plan(garden)).toContainText('This has an Auto of its own.');
  await choose(/^Auto(?! with)/);
  await expect(chip).toHaveAccessibleName('How much they ask: Auto');
  await expect(chip).toBeFocused();
  await expect(plan(garden)).toContainText(without);

  // The old mode counts until the yes, and a second Enter changes nothing.
  const box = plan(garden).getByRole('group', { name: 'Full access' });
  await choose(/^Full access/);
  await expect(box).toContainText('Everyone who changes files will do anything without asking');
  await expect(box.getByRole('button', { name: 'Leave it as it is' })).toBeFocused();
  await expect(chip).toHaveAccessibleName('How much they ask: Auto');
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/plan-full-ask.png` });
  await page.keyboard.press('Enter');
  await expect(box).toHaveCount(0);
  await expect(chip).toBeFocused();
  await choose(/^Full access/);
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await choose(/^Full access/);
  await choose(/^Ask/);
  await expect(box).toHaveCount(0);
  await choose(/^Full access/);
  await box.getByRole('button', { name: 'Use Full access' }).click();
  await expect(chip).toHaveAccessibleName('How much they ask: Full access');
  await expect(chip).toBeFocused();
  // A more careful choice takes the yes away.
  await choose(/^Accept edits/);
  await choose(/^Full access/);
  await expect(box).toBeVisible();
  await box.getByRole('button', { name: 'Use Full access' }).click();
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/plan-full.png` });

  await garden.asked();
  await plan(garden).getByRole('button', { name: 'Approve and start' }).click();
  await expect(garden.view.getByRole('button', { name: 'You approved the plan: 5 tasks, 5 agents, Full access' })).toBeVisible();
});

for (const [scene, line] of [
  ['team in full access', 'They work in Full access and ask nothing, also not before a push.'],
  ['team in auto', 'Designer works in Auto: another model judges what it does, and not you.'],
] as const) {
  test(`${scene}: it can be seen all the time, and “Let them ask” ends it`, async ({ garden }) => {
    test.setTimeout(90_000);
    const { page } = garden;
    await garden.newChat();
    await garden.send(`Show: ${scene}`);
    const isFull = scene === 'team in full access';
    await expect(card(garden)).toContainText(line);
    await expect(garden.view.getByRole('button', { name: `Started by itself: 5 tasks, 5 agents, ${isFull ? 'Full access' : 'Auto'}` })).toBeVisible();
    const mode = garden.view.getByRole('button', { name: /^Mode: / });
    await expect(mode).toHaveText(isFull ? 'Team: Full access' : 'Accept edits');
    if (isFull) {
      await expect(mode).toHaveAccessibleName('Mode: Accept edits. The team works in Full access');
      await mode.click();
      await expect(page.getByRole('menu', { name: 'Mode' })).toContainText('This is for your agent. The team works in Full access.');
      await page.keyboard.press('Escape');
    } else {
      await garden.view.getByRole('button', { name: /^Started by itself/ }).click();
      await expect(garden.view.locator('.fold-body')).toContainText(/Auto is not there for .+, so they get Accept edits\. Fake Small cannot judge/);
      await garden.view.getByRole('button', { name: /^Started by itself/ }).click();
    }
    for (const theme of ['light mode', 'dark mode']) {
      await garden.palette(theme);
      for (const [width, height] of [[1440, 900], [520, 700]] as const) {
        await garden.size(width, height);
        await garden.settled();
        expect.soft((await weakText(page)).weak, `${scene} ${theme} ${width}`).toEqual([]);
        if (shots) await page.screenshot({ path: `${shots}/${scene} ${theme} ${width}.png` });
      }
    }
    await garden.size(1440, 900);

    await card(garden).getByRole('button', { name: /^Draw how sharing works/ }).click();
    await expect(garden.view).toContainText(`· ${isFull ? 'Full access' : 'Auto'}`);
    await garden.tab(`Show: ${scene}`).click();
    await card(garden).getByRole('button', { name: 'Let them ask', exact: true }).press('Enter');
    await expect(card(garden).getByRole('button', { name: 'Let them ask', exact: true })).toHaveCount(0);
    await expect(card(garden)).not.toContainText(line);
    await expect(card(garden)).toBeFocused();
    await expect(page.locator('.snack')).toContainText('From the next step on they work in Accept edits.');
    await expect(mode).toHaveText('Accept edits');
  });
}
