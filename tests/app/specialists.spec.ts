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
  await expect(frontend).toContainText('Agent like the chat, everyday model, Medium · May change files');

  await frontend.getByRole('button', { name: 'Edit Frontend' }).click();
  const open = form(garden, 'Edit Frontend');
  await expect(open.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await open.getByRole('textbox', { name: 'Good at' }).fill('');
  await open.getByRole('button', { name: 'Save' }).click();
  await expect(open).toContainText('Say what it is good at. The lead chooses by that.');
  await page.keyboard.press('Escape'); // What was typed stays.
  await open.getByRole('textbox', { name: 'Good at' }).fill('Our own screens');
  await pick(garden, 'Agent: Like the chat', 'Fake Codex');
  await pick(garden, 'Model: Everyday model', 'Fake Codex Model');
  await pick(garden, 'Effort: Medium', 'High');
  await open.getByRole('button', { name: 'Save' }).click();
  await expect(frontend.getByRole('button', { name: 'Edit Frontend' })).toBeFocused();
  await expect(frontend).toContainText('Our own screens');
  await expect(frontend).toContainText('Fake Codex, Fake Codex Model, High · May change files · Changed by you');

  await frontend.getByRole('button', { name: 'Edit Frontend' }).click();
  await open.getByRole('button', { name: 'Reset' }).click();
  await expect(frontend).toContainText('Agent like the chat, everyday model, Medium');
  await expect(frontend).not.toContainText('Changed by you');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(frontend).toContainText('Our own screens');

  const all = garden.view.getByRole('listitem').getByRole('switch');
  await expect(all).toHaveCount(6);
  await expect(garden.view).not.toContainText('The lead has nobody to ask');
  for (const one of await all.all()) {
    await one.click();
    await expect(one).toHaveAttribute('aria-checked', 'false');
  }
  await expect(garden.view).toContainText('The lead has nobody to ask, so it works alone.');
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
  await expect(made).toContainText('Who builds cannot be “another than who built it”. Choose another agent.');
  await made.getByRole('switch', { name: 'May change files' }).click();
  await made.getByRole('textbox', { name: 'Name' }).fill('security');
  await made.getByRole('button', { name: 'Save' }).click();
  await expect(made).toContainText('There is a security for all projects already.');
  await pick(garden, 'Offered in: All projects', 'garden-planner');
  await made.getByRole('button', { name: 'Save' }).click();
  await expect(garden.view.getByRole('button', { name: 'New specialist' })).toBeFocused();
  const own = row(garden, 'security');
  await expect(own).toContainText('Only reads · Only in garden-planner');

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
  await pick(garden, 'With specialists: Ask me first', /^Alone/);
  await expect(garden.view.getByRole('button', { name: 'With specialists: Alone' })).toHaveText('Works alone');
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
  await expect(garden.view.getByRole('button', { name: 'With specialists: Ask me first' })).toHaveText('Specialists');
  await garden.palette('Specialists');
  await garden.view.getByRole('button', { name: 'By itself' }).click();
  await expect(garden.view).toContainText('Approvals and Accept stay yours.');
  await garden.newChat();
  await expect(garden.view.getByRole('button', { name: 'With specialists: By itself' })).toHaveText('Specialists: by itself');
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
  await pick(garden, 'Agent: Like the chat', 'Fake Codex');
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
  await expect(designer).toContainText('Designer looked: 3 remarks');
  await expect(designer).toContainText('“Is it clear who can see the shared garden?”');
  await expect(lookLine(garden, 'Security')).toContainText('Security looks: “Can somebody guess a link?”');

  await designer.focus();
  await page.keyboard.press('Enter');
  const body = garden.view.locator('.lookbody');
  await expect(body.locator('ol > li')).toHaveCount(3);
  await expect(body).toContainText('Why the lead asked: The words are for people who do not know the app.');
  await expect(body).toContainText(/Worked for 48 s · Fake agent, Fake Large, High · about \$0\.21/);
  await readable(garden, 'look');
  await garden.size(1440, 900);

  await body.getByRole('button', { name: 'Read along' }).click();
  await expect(garden.tab('Designer: Is it clear who can see the shared garden?')).toHaveAttribute('aria-selected', 'true');
  await expect(garden.view).toContainText('What Designer did');
  await expect(garden.view).toContainText('I look at the code first.');
  await garden.view.getByRole('button', { name: 'See its instructions' }).click();
  await expect(garden.view).toContainText('You design for the person who uses this');
  await readable(garden, 'look tab');
});

test('each way that a look can go says so in words', async ({ garden }) => {
  const { page } = garden;
  await begin(garden, 'looks');
  await expect(lookLine(garden, 'Tester')).toContainText('Tester could not finish: Fake agent is at its limit. The lead goes on without it.');
  await expect(lookLine(garden, 'Backend')).toContainText('Backend was stopped. The lead goes on without it.');
  await expect(lookLine(garden, 'Security')).toContainText('Working');
  await expect(lookLine(garden, 'Frontend')).toContainText('Waits for its turn');
  await lookLine(garden, 'Designer').click();
  await expect(garden.view.getByRole('heading', { name: 'One button' })).toBeVisible();
  await lookLine(garden, 'Reviewer').click();
  const reviewer = garden.view.locator('.lookbody').last();
  await expect(reviewer).toContainText('src/share.ts and src/ui/Share.tsx changed while it looked, so what it says about those files may be old.');
  await expect(reviewer).toContainText('Fake Codex is not signed in, so the same maker checks its own work.');
  await expect(garden.view.getByRole('button', { name: /^Stop / })).toHaveCount(0);
  await lookLine(garden, 'Security').click();
  await expect(garden.view.getByRole('button', { name: 'Stop Security' })).toBeVisible();
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/looks.png` });

  await begin(garden, 'asked again');
  await expect(lookLine(garden, 'Frontend')).toContainText('Frontend, who worked here before, looks: “Why is it wider than the screen?”');
  await expect(lookLine(garden, 'Backend')).toContainText('Starts fresh, with its last summary');
});
