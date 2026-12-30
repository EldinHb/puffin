import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Specialists: the page in Settings, and when the agent of a chat asks them.

const shots = process.env.PUFFIN_SHOTS;
const row = (garden: Puffin, name: string) => garden.view.getByRole('listitem', { name, exact: true });
const form = (garden: Puffin, name: string) => garden.view.getByRole('form', { name });
const pick = async (garden: Puffin, chip: string | RegExp, choice: string | RegExp) => {
  await garden.view.getByRole('button', { name: chip }).click();
  await garden.page.getByRole('menuitemradio', { name: choice }).click();
};

test('a specialist is changed, reset, switched off and brought back', async ({ garden }) => {
  const { page } = garden;
  await garden.palette('Specialists');
  const frontend = row(garden, 'Frontend');
  await expect(frontend).toContainText('Uses the same agent as your chat · everyday model, medium effort · can change files');

  await frontend.getByRole('button', { name: 'Edit Frontend' }).click();
  const open = form(garden, 'Edit Frontend');
  await expect(open.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await open.getByRole('textbox', { name: 'Good at' }).fill('');
  await open.getByRole('button', { name: 'Save' }).click();
  await expect(open).toContainText('Say what it is good at. Your agent chooses by that.');
  await page.keyboard.press('Escape'); // What was typed stays.
  await open.getByRole('textbox', { name: 'Good at' }).fill('Our own screens');
  await pick(garden, 'Agent: Same as your chat', 'Fake Codex');
  await pick(garden, 'Model: Everyday model', 'Fake Codex Model');
  await pick(garden, 'Effort: Medium', 'High');
  await open.getByRole('button', { name: 'Save' }).click();
  await expect(frontend.getByRole('button', { name: 'Edit Frontend' })).toBeFocused();
  await expect(frontend).toContainText('Our own screens');
  await expect(frontend).toContainText('Uses Fake Codex · Fake Codex Model, high effort · can change files · Changed by you');

  await frontend.getByRole('button', { name: 'Edit Frontend' }).click();
  await open.getByRole('button', { name: 'Reset' }).click();
  await expect(frontend).toContainText('Uses the same agent as your chat · everyday model, medium effort');
  await expect(frontend).not.toContainText('Changed by you');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(frontend).toContainText('Our own screens');

  const all = garden.view.getByRole('listitem').getByRole('switch');
  await expect(all).toHaveCount(6);
  await expect(garden.view).not.toContainText('Your agent has nobody to bring in');
  for (const one of await all.all()) {
    await one.click();
    await expect(one).toHaveAttribute('aria-checked', 'false');
  }
  await expect(garden.view).toContainText('Your agent has nobody to bring in, so it works alone.');
});

test('one of your own is made as a copy, for one project, and removed with a way back', async ({ garden }) => {
  const { page } = garden;
  await garden.palette('Specialists');
  await row(garden, 'Security').getByRole('button', { name: 'Edit Security' }).click();
  await form(garden, 'Edit Security').getByRole('button', { name: 'Copy' }).click();
  const made = form(garden, 'New specialist');
  await expect(made.getByRole('textbox', { name: 'Name' })).toHaveValue('Security 2');
  await expect(made.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await expect(form(garden, 'Edit Security')).toHaveCount(0);

  // Who builds cannot be another than who built it.
  await made.getByRole('switch', { name: 'May change files' }).click();
  await made.getByRole('button', { name: 'Save' }).click();
  await expect(made).toContainText('One that changes files cannot be “Different from who wrote the code”. Choose another agent.');
  await made.getByRole('switch', { name: 'May change files' }).click();
  await made.getByRole('textbox', { name: 'Name' }).fill('security');
  await made.getByRole('button', { name: 'Save' }).click();
  await expect(made).toContainText('There is a security for all projects already.');
  await pick(garden, 'Agent: Different from who wrote the code', 'Fake Antigravity');
  await expect(made).toContainText('Fake Antigravity only reads here too, but it stays connected to the internet.');
  await pick(garden, 'Available in: All projects', 'garden-planner');
  await made.getByRole('button', { name: 'Save' }).click();
  await expect(garden.view.getByRole('button', { name: 'New specialist' })).toBeFocused();
  const own = row(garden, 'security');
  await expect(own).toContainText('cannot change files · Only in garden-planner');

  await own.getByRole('button', { name: 'Edit security' }).click();
  await form(garden, 'Edit security').getByRole('button', { name: 'Remove' }).click();
  await expect(own).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(own).toContainText('Only in garden-planner');
});

test('two forms are open at once, and neither loses what was typed', async ({ garden }) => {
  await garden.palette('Specialists');
  await row(garden, 'Tester').getByRole('button', { name: 'Edit Tester' }).click();
  await form(garden, 'Edit Tester').getByRole('textbox', { name: 'Instructions' }).fill('Try everything twice.');
  await row(garden, 'Designer').getByRole('button', { name: 'Edit Designer' }).click();
  await expect(form(garden, 'Edit Designer').getByRole('textbox', { name: 'Name' })).toBeFocused();
  await form(garden, 'Edit Designer').getByRole('button', { name: 'Cancel' }).click();
  await expect(form(garden, 'Edit Tester').getByRole('textbox', { name: 'Instructions' })).toHaveValue('Try everything twice.');
});

test('when the agent asks specialists is chosen for new chats, for one new chat, and in a running one', async ({ garden }) => {
  const { page } = garden;
  await garden.newChat();
  await garden.view.getByRole('button', { name: 'When your agent may bring in specialists: Ask me first' }).click();
  await expect(page.getByRole('menu', { name: 'When may your agent bring in specialists?' })).toContainText('You can stop them, and you accept the result. You also choose how much they ask.');
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/choice-menu.png` });
  await page.getByRole('menuitemradio', { name: /^Alone/ }).click();
  await expect(garden.view.getByRole('button', { name: 'When your agent may bring in specialists: Alone' })).toHaveText('Works alone');
  if (shots) await page.screenshot({ path: `${shots}/choice.png` });
  await garden.say('Hello there');
  const model = garden.view.getByRole('button', { name: /^Model: / });
  await expect(model).toHaveAccessibleName(/, alone$/);
  await model.click();
  await expect(page.getByRole('menuitemradio', { name: /^Alone/ })).toBeChecked();
  await page.getByRole('menuitemradio', { name: /^By itself/ }).click();
  await expect(model).toHaveAccessibleName(/, by itself$/);

  // Only for that chat. What is usual is chosen in Settings, and then it is not worth a word.
  await garden.newChat();
  await expect(garden.view.getByRole('button', { name: 'When your agent may bring in specialists: Ask me first' })).toHaveText('Specialists');
  await garden.palette('Specialists');
  await garden.view.getByRole('button', { name: 'By itself' }).click();
  await expect(garden.view).toContainText('You also choose how much they ask. There is no spending limit unless you set one for the chat.');
  await expect(garden.view).toContainText('In a chat in Ask they ask too.');
  // Chosen by name it counts in a chat in Ask too.
  await garden.view.getByRole('button', { name: 'How much they ask: Accept edits' }).click();
  await page.getByRole('menuitemradio', { name: /^Accept edits/ }).click();
  await expect(garden.view).toContainText('Also in a chat in Ask.');
  await expect(garden.view).not.toContainText('they ask too');
  await expect(garden.view).toContainText('This is how new chats start.');
  await garden.newChat();
  await expect(garden.view.getByRole('button', { name: 'When your agent may bring in specialists: By itself' })).toHaveText('Specialists: by itself');
  await expect(garden.view.getByRole('button', { name: /^When your agent may bring in specialists/ })).toHaveAccessibleName('When your agent may bring in specialists: By itself. How much they ask: Accept edits');
  await garden.tab('Hello there').click();
  await expect(model).not.toHaveAccessibleName(/by itself/);

  // The palette has the same choice.
  await page.keyboard.press('Meta+K');
  await page.getByRole('combobox', { name: 'Find a chat or command' }).fill('Specialists: Ask me first');
  await page.keyboard.press('Enter');
  await expect(model).toHaveAccessibleName(/, ask me first$/);
});

test('all of the page can be read, and nothing is cut off: light, dark and Ledger, wide and narrow', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await garden.palette('Specialists');
  await row(garden, 'Designer').getByRole('button', { name: 'Edit Designer' }).click();
  await pick(garden, 'Agent: Same as your chat', 'Fake Codex');
  await form(garden, 'Edit Designer').getByRole('button', { name: 'Save' }).click();
  await row(garden, 'Tester').getByRole('switch').click();
  await row(garden, 'Frontend').getByRole('button', { name: 'Edit Frontend' }).click();
  const width = (name: string) => form(garden, 'Edit Frontend').getByRole('textbox', { name }).evaluate((one) => one.clientWidth);
  expect(await width('Good at')).toBe(await width('Name'));
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    for (const [width, height] of [[1440, 900], [1100, 700], [560, 700]] as const) {
      await garden.size(width, height);
      await garden.settled();
      const name = `specialists ${theme} ${width}`;
      expect.soft((await weakText(page)).weak, name).toEqual([]);
      expect.soft(await page.evaluate(() => [...document.querySelectorAll('.content[data-focus] .scroll, .promptform, .person, .when')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className)), name).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
      await form(garden, 'Edit Frontend').getByRole('button', { name: 'Save' }).scrollIntoViewIfNeeded();
      if (shots) await page.screenshot({ path: `${shots}/${name} form.png` });
    }
  }
});

/** Everything that can be read there is strong enough, and nothing sticks out. In three themes, wide and narrow. */
async function readable(garden: Puffin, what: string, look = () => Promise.resolve()) {
  const { page } = garden;
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    for (const [width, height] of [[1440, 900], [1100, 700], [560, 700]] as const) {
      await garden.size(width, height);
      await look();
      await garden.settled();
      const name = `${what} ${theme} ${width}`;
      expect.soft((await weakText(page)).weak, name).toEqual([]);
      expect.soft(await page.evaluate(() => [...document.querySelectorAll('.content[data-focus] .scroll, .look, .lookbody, .card, .planrow')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className)), name).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
    }
  }
}

const begin = async (garden: Puffin, scene: string) => {
  await garden.newChat();
  await garden.send(`Show: ${scene}`);
};
const lookLine = (garden: Puffin, name: string) => garden.view.locator('.look').filter({ has: garden.page.getByText(name, { exact: true }) });

test('a look is one line that opens to the answer, and another tab has every step', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await begin(garden, 'look');
  const designer = lookLine(garden, 'Designer');
  await expect(designer).toContainText('Designer checked this: 3 remarks');
  await expect(designer).toContainText('“Is it clear who can see the shared garden?”');
  await expect(lookLine(garden, 'Security')).toContainText('Security is checking: “Can somebody guess a link?”');

  await designer.focus();
  await page.keyboard.press('Enter');
  const body = garden.view.locator('.lookbody');
  await expect(body.locator('ol > li')).toHaveCount(3);
  await expect(body).toContainText('Why your agent asked: The words are for people who do not know the app.');
  await expect(body).toContainText(/Worked for 48 s · Fake agent, Fake Large, Low · about \$0\.21/);
  await expect(body).toContainText('Your agent chose this effort: only a few short texts. The setting gave High.');
  // Red is only for what went wrong.
  const color = (selector: string) => designer.locator(selector).first().evaluate((one) => getComputedStyle(one).color);
  expect(await color('.mark .ic')).toBe(await color('.mark'));
  await readable(garden, 'look');
  await garden.size(1440, 900);

  await body.getByRole('button', { name: 'See what it did' }).click();
  await expect(garden.tab('Designer: Is it clear who can see the shared garden?')).toHaveAttribute('aria-selected', 'true');
  await expect(garden.view).toContainText('What Designer did');
  await expect(garden.view).toContainText('I look at the code first.');
  await garden.view.getByRole('button', { name: 'See its instructions' }).click();
  await expect(garden.view).toContainText('You design for the person who uses this');
  await expect(garden.view).toContainText('Your agent chose this effort: only a few short texts.');
  await readable(garden, 'look tab');
});

test('each way that a look can go says so in words', async ({ garden }) => {
  const { page } = garden;
  await begin(garden, 'looks');
  await expect(lookLine(garden, 'Tester')).toContainText('Tester could not finish: Fake agent is at its limit. Your agent goes on without it.');
  await expect(lookLine(garden, 'Backend')).toContainText('Backend was stopped. Your agent goes on without it.');
  await expect(lookLine(garden, 'Security')).toContainText('Working');
  await expect(lookLine(garden, 'Frontend')).toContainText('Waits for its turn');
  await lookLine(garden, 'Designer').click();
  await expect(garden.view.getByRole('heading', { name: 'One button' })).toBeVisible();
  await expect(garden.view).toContainText('Fake Antigravity only reads here too, but it stays connected to the internet.');
  await lookLine(garden, 'Reviewer').click();
  const reviewer = garden.view.locator('.lookbody').last();
  await expect(reviewer).toContainText('src/share.ts and src/ui/Share.tsx changed while it looked, so what it says about those files may be old.');
  await expect(reviewer).toContainText('Fake Codex is not signed in, so an agent that built it also checks it.');
  await expect(garden.view.getByRole('button', { name: /^Stop / })).toHaveCount(0);
  await lookLine(garden, 'Security').click();
  await expect(garden.view.getByRole('button', { name: 'Stop Security' })).toBeVisible();
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/looks.png` });

  await begin(garden, 'asked again');
  await expect(lookLine(garden, 'Frontend')).toContainText('Frontend, who worked here before, is checking: “Why is it wider than the screen?”');
  await expect(lookLine(garden, 'Backend')).toContainText('Starts fresh, with its last summary');
});

const plan = (garden: Puffin) => garden.view.getByRole('region', { name: 'Plan for a team' });

test('the plan names specialists in stages, another can take a task, and the review can be left out', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await begin(garden, 'team plan');
  await expect(plan(garden).getByRole('heading', { level: 4 })).toHaveText(['First', 'Then, side by side', 'Then', 'At the end']);
  await expect(plan(garden)).toContainText('Designer: the flow is new');
  await expect(plan(garden)).toContainText('Reviewer: a different agent than the ones that built it');
  await expect(plan(garden)).toContainText('5 agents work on this, so it uses about 5 times as much as one. Your last three teams cost $2.10 to $5.80.');
  await expect(plan(garden).locator(':scope > .warn')).toHaveText(['Fake agent has used 91% of its week. This team may reach the limit.']);
  await readable(garden, 'plan');
  await garden.size(1440, 900);

  // Who only reads cannot build, and says so.
  await garden.asked(plan(garden));
  await plan(garden).getByRole('button', { name: /^Backend: / }).click();
  await expect(page.getByRole('menuitemradio', { name: /^Security/ })).toContainText('Only reads, and this task changes files');
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/plan-change.png` });
  await page.getByRole('menuitemradio', { name: 'Frontend' }).click();
  await expect(plan(garden)).toContainText('Frontend 2: you chose this one');

  // An agent that checks its own work: said where it is chosen.
  await plan(garden).getByRole('button', { name: /^Reviewer: / }).click();
  await page.getByRole('menuitemradio', { name: 'Fake agent', exact: true }).click();
  await expect(plan(garden)).toContainText('Fake agent built a part of this too, and now also checks it.');
  await expect(plan(garden)).toContainText('Reviewer: reads what others built');
  await plan(garden).getByRole('switch', { name: 'Review the work' }).click();
  await expect(plan(garden)).toContainText('Nobody looks at it but you');
  await expect(plan(garden).getByRole('button', { name: /^Reviewer: / })).toHaveCount(0);
  await expect(plan(garden)).toContainText('4 agents work on this');

  await plan(garden).getByRole('button', { name: 'Approve and start' }).click();
  const line = garden.view.getByRole('button', { name: 'You approved the plan: 4 tasks, 4 agents' });
  await line.click();
  await expect(garden.view.locator('.fold-body')).toContainText('Designer: the flow is new');
});

test('what the lead chose has its reason, only while the chip has exactly that, and one row goes back', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await begin(garden, 'team plan');
  const chip = plan(garden).getByRole('button', { name: /^Backend: / });
  const chosen = 'Your agent chose this model and effort: a mistake here lets strangers in. The setting gives Fake Small.';
  await expect(chip).toHaveAccessibleName('Backend: Fake agent, Fake Large, High. Change');
  await expect(chip).toHaveAccessibleDescription(chosen);
  await expect(plan(garden).locator('.chose')).toHaveText([chosen]);
  await readable(garden, 'plan-chose', () => plan(garden).locator('.chose').scrollIntoViewIfNeeded());
  await garden.size(1440, 900);

  // One click to the setting, and one back. The focus stays on the chip.
  await garden.asked(plan(garden));
  await chip.click();
  const back = page.getByRole('menuitem', { name: /^Back to the setting/ });
  await expect(back).toContainText('Fake Small');
  if (shots) await page.screenshot({ path: `${shots}/plan-chose-menu.png` });
  await page.keyboard.press('Home');
  await expect(back).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(chip).toBeFocused();
  await expect(chip).toHaveAccessibleName('Backend: Fake agent, Fake Small. Change');
  await expect(chip).toHaveAccessibleDescription('');
  await expect(plan(garden).locator('.chose')).toHaveCount(0);
  await chip.click();
  await page.getByRole('menuitem', { name: /^Back to what your agent chose/ }).click();
  await expect(chip).toHaveAccessibleDescription(chosen);

  // Another specialist starts with its own setting.
  await chip.click();
  await page.getByRole('menuitemradio', { name: 'Frontend' }).click();
  await expect(plan(garden).locator('.chose')).toHaveCount(0);
  await plan(garden).getByRole('button', { name: /^Frontend 2: / }).click();
  await expect(page.getByRole('menuitem', { name: /^Back to / })).toHaveCount(0);
  await page.getByRole('menuitemradio', { name: 'Backend' }).click();
  await expect(plan(garden).locator('.chose')).toHaveText([chosen]);

  await plan(garden).getByRole('button', { name: 'Approve and start' }).click();
  await garden.view.getByRole('button', { name: /^You approved the plan/ }).click();
  await expect(garden.view.locator('.fold-body .chose')).toHaveText([chosen.replace('gives', 'gave')]);
  if (shots) await page.screenshot({ path: `${shots}/approved-chose.png` });
});

test('a team that began by itself says where the lead went lower', async ({ garden }) => {
  await begin(garden, 'team by itself');
  await garden.view.getByRole('button', { name: /^Started by itself/ }).click();
  await expect(garden.view.locator('.fold-body .chose')).toHaveText(['Your agent chose this effort: there is little to read. The setting gave High.']);
});

test('one exact model is kept by the lead, and the form says so', async ({ garden }) => {
  await garden.palette('Specialists');
  await expect(garden.view).toContainText('For a task your agent can choose others, but more than this only in a plan that you approve.');
  await row(garden, 'Frontend').getByRole('button', { name: 'Edit Frontend' }).click();
  const open = form(garden, 'Edit Frontend');
  const words = 'Your agent keeps to this model. For a task it can only choose another effort.';
  await expect(open).not.toContainText(words);
  await pick(garden, 'Agent: Same as your chat', 'Fake Codex');
  await pick(garden, 'Model: Everyday model', 'Fake Codex Model');
  await expect(open).toContainText(words);
  await expect(open.getByRole('button', { name: 'Model: Fake Codex Model' })).toHaveAccessibleDescription(words);
});

test('a new plan takes the focus on the card itself, and never from who is typing', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await garden.send('Show: team plan');
  await expect(plan(garden)).toBeFocused({ timeout: 20_000 });
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/plan-focus.png` });
  await garden.asked(plan(garden));
  await page.keyboard.press('Enter');
  await expect(plan(garden).getByRole('button', { name: 'Approve and start' })).toBeVisible();
  // A letter after it is meant for the message box.
  await page.keyboard.type('And quick');
  await expect(garden.box).toBeFocused();
  await expect(garden.box).toHaveValue('And quick');
  await garden.box.fill('');
  await plan(garden).getByRole('button', { name: 'Without a team' }).press('Enter');
  await expect(garden.box).toBeFocused();
  await garden.finished();

  await garden.send('Show: team plan');
  await page.keyboard.type('Also');
  await expect(plan(garden)).toBeVisible({ timeout: 20_000 });
  await garden.asked(plan(garden));
  await expect(garden.box).toBeFocused();
  await expect(garden.box).toHaveValue('Also');
  // Nor when the chat is opened again.
  await garden.box.fill('');
  await page.reload();
  await expect(plan(garden)).toBeVisible();
  await garden.asked(plan(garden));
  await expect(plan(garden)).not.toBeFocused();
});

test('in a plan without one of the agents, another maker does its part and the menu says why', async ({ garden }) => {
  await begin(garden, 'team plan without codex');
  await expect(plan(garden).getByRole('button', { name: /^Reviewer: Fake Antigravity/ })).toBeVisible();
  await garden.asked(plan(garden));
  await plan(garden).getByRole('button', { name: /^Reviewer: / }).click();
  await expect(garden.page.getByRole('menuitemradio', { name: /^Fake Codex/ })).toContainText('Nobody is signed in to Fake Codex.');
  await expect(garden.page.getByRole('menuitemradio', { name: /^Fake Antigravity/ })).toContainText('it stays connected to the internet');
  await garden.page.keyboard.press('Escape');
  await readable(garden, 'plan-agent-missing');
});

test('a team that began by itself is one line, and a task whose agent is at its limit offers another', async ({ garden }) => {
  test.setTimeout(90_000);
  await begin(garden, 'team at a limit');
  const card = garden.view.getByRole('region', { name: 'The team' });
  await garden.view.getByRole('button', { name: 'Started by itself: 5 tasks, 5 agents' }).click();
  await expect(garden.view.locator('.fold-body')).toContainText('Frontend: three states and the keyboard · Fake Codex, Fake Codex Model');
  await garden.view.getByRole('button', { name: 'Started by itself: 5 tasks, 5 agents' }).click();
  await expect(card).toContainText(/Frontend · Waits until .*\d\d:\d\d, Fake Codex is at its limit/);
  await expect(card).toContainText('The others go on.');
  await expect(card.getByRole('heading')).toHaveText('1 of 5 tasks done');
  await expect(card).toContainText('Designer · Done, will be reviewed at the end');
  await readable(garden, 'at-limit');
  await garden.size(1440, 900);

  await card.getByRole('button', { name: /^Build the dialog/ }).click();
  await expect(garden.view.getByRole('region', { name: 'Task' }).getByRole('button', { name: 'Let Fake agent do it' })).toBeVisible();
  await garden.tab('Show: team at a limit').click();
  await card.getByRole('button', { name: 'Let Fake agent do it' }).press('Enter');
  await expect(card.getByRole('button', { name: 'Let Fake agent do it' })).toHaveCount(0);
  await expect(card).not.toContainText('at its limit');
  await expect(card.getByRole('button', { name: /^Build the dialog/ })).toBeFocused();
  await expect(card).toContainText(/Frontend · (Working|Being|Waits for its turn|Done)/);

  // What the agents say has a block about the one that is chosen.
  await card.getByRole('button', { name: /^Read what the agents say/ }).click();
  await garden.view.getByRole('button', { name: 'Designer', exact: true }).click();
  const about = garden.view.getByRole('region', { name: 'About Designer' });
  await expect(about).toContainText(/Designer · .+Fake agent, Fake Large, High/);
  await about.getByRole('button', { name: 'See its instructions' }).click();
  await expect(about.getByRole('button', { name: 'Hide its instructions' })).toHaveAttribute('aria-expanded', 'true');
  await readable(garden, 'agents-say');
});

test('how much they ask stands below “By itself”: in a new chat, in a running one, and in Settings', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  const specialists = garden.view.getByRole('button', { name: /^When your agent may bring in specialists/ });
  const box = garden.view.getByRole('group', { name: 'Full access' });
  const row = page.getByRole('menuitem', { name: /^How much they ask/ });
  const choose = async (chip: typeof specialists, mode: RegExp) => {
    await chip.click();
    await row.click();
    await page.getByRole('menuitemradio', { name: mode }).click();
  };
  await garden.newChat();
  await specialists.click();
  await expect(row).toHaveCount(0);
  await page.getByRole('menuitemradio', { name: /^By itself/ }).click();
  await specialists.click();
  await expect(row).toContainText('How much they ask: Accept edits');
  await page.keyboard.press('Escape');

  await choose(specialists, /^Full access/);
  await expect(box).toContainText('When your agent starts a team by itself in this chat, everyone who changes files will do anything');
  await expect(box.getByRole('button', { name: 'Leave it as it is' })).toBeFocused();
  await expect(specialists).toHaveText('Specialists: by itself');
  await page.keyboard.press('Enter');
  await expect(box).toHaveCount(0);
  await expect(specialists).toBeFocused();
  await choose(specialists, /^Full access/);
  await box.getByRole('button', { name: 'Use Full access' }).click();
  await expect(specialists).toHaveText('Specialists: by itself, Full access');
  await expect(specialists).toBeFocused();
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/new-chat-full.png` });
  // It does not come back by itself.
  await specialists.click();
  await page.getByRole('menuitemradio', { name: /^Alone/ }).click();
  await specialists.click();
  await page.getByRole('menuitemradio', { name: /^By itself/ }).click();
  await expect(specialists).toHaveText('Specialists: by itself');
  await choose(specialists, /^Auto(?! with)/);
  await expect(specialists).toHaveText('Specialists: by itself, Auto');

  await garden.say('Hello there');
  const model = garden.view.getByRole('button', { name: /^Model: / });
  await expect(model).toHaveAccessibleName(/, by itself, team: Auto$/);
  await choose(model, /^Full access/);
  // Sending closes the box, and what was chosen before counts.
  await expect(box).toBeVisible();
  await garden.say('And more');
  await expect(box).toHaveCount(0);
  await expect(model).toHaveAccessibleName(/, team: Auto$/);
  await choose(model, /^Full access/);
  await box.getByRole('button', { name: 'Use Full access' }).click();
  await expect(model).toHaveAccessibleName(/, by itself, team: Full access$/);
  await expect(model).toBeFocused();
  await garden.settled();
  // Neither the model nor what the team does is cut.
  expect(await model.locator('span').evaluateAll((all) => all.every((one) => one.scrollWidth <= one.clientWidth + 1))).toBe(true);
  if (shots) await page.screenshot({ path: `${shots}/running-full.png` });
  await choose(model, /^Accept edits/);
  await expect(model).not.toHaveAccessibleName(/team:/);

  await garden.palette('Specialists');
  await garden.view.getByRole('button', { name: 'By itself' }).click();
  const chip = garden.view.getByRole('button', { name: /^How much they ask/ });
  await expect(chip).toHaveAccessibleName('How much they ask: Accept edits');
  await chip.click();
  await page.getByRole('menuitemradio', { name: /^Full access/ }).click();
  await expect(box).toContainText('in a new chat');
  await expect(box.getByRole('button', { name: 'Leave it as it is' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(chip).toBeFocused();
  await expect(chip).toHaveAccessibleName('How much they ask: Accept edits');
  await chip.click();
  await page.getByRole('menuitemradio', { name: /^Full access/ }).click();
  await box.getByRole('button', { name: 'Use Full access' }).click();
  await expect(chip).toHaveAccessibleName('How much they ask: Full access');
  await expect(chip).toBeFocused();
  for (const theme of ['light mode', 'dark mode']) {
    await garden.palette(theme);
    for (const [width, height] of [[1440, 900], [520, 700]] as const) {
      await garden.size(width, height);
      await garden.settled();
      expect.soft((await weakText(page)).weak, `settings ${theme} ${width}`).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/settings-full ${theme} ${width}.png` });
    }
  }
  await garden.size(1440, 900);
  await garden.view.getByRole('button', { name: 'Ask me first' }).click();
  await garden.view.getByRole('button', { name: 'By itself' }).click();
  await expect(chip).toHaveAccessibleName('How much they ask: Accept edits');
});
