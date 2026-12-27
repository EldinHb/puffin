import type { Locator } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

const item = ({ page }: Puffin, name: string | RegExp) => page.getByRole('menu').getByRole('button', { name }).or(page.getByRole('menu').locator('button', { hasText: name })).first();
const several = (view: Locator) => view.getByRole('button', { name: '2 repositories' });

test('a second repository from the folder choice of a new chat: only for this chat, or for the project', async ({ puffin }) => {
  puffin.makeGit('garden-planner', 'greenhouse-api');
  await puffin.chooseFolder();
  const { view, page } = puffin;
  await expect(view.locator('.repositories')).toHaveCount(0); // With one there is nothing extra.
  await puffin.answerFolderDialog('greenhouse-api');
  await view.getByRole('button', { name: 'Project: garden-planner' }).click();
  // A long path does not stick out of the menu.
  expect(await page.getByRole('menu').evaluate((menu) => menu.scrollWidth - menu.clientWidth)).toBe(0);
  await item(puffin, 'Add a repository').click();
  await expect(several(view)).toBeVisible();

  // The new folder is asked about by itself, and can be left out again.
  await expect(view.locator('.trust')).toContainText('greenhouse-api');
  await puffin.asked();
  await view.getByRole('button', { name: 'Leave it out' }).click();
  await expect(several(view)).toHaveCount(0);
  await expect(puffin.box).toBeFocused();

  // By name, and now the folder is known.
  await puffin.palette('add a repo');
  await item(puffin, 'greenhouse-api').click();
  await puffin.asked();
  await view.getByRole('button', { name: 'Trust this folder' }).click();
  await expect(view.locator('.trust')).toHaveCount(0);
  await several(view).click();
  await item(puffin, 'greenhouse-api').click();
  await item(puffin, 'Only read').click();
  await puffin.say('A job for both');
  await expect(several(view)).toHaveAttribute('data-tip', 'This chat works in garden-planner and greenhouse-api (only read)');
  await several(view).click();
  await expect(page.getByRole('menu')).toContainText('Only read');
  await expect(page.getByRole('menu')).toContainText('from the next message on');
  await item(puffin, 'Use these for every new chat in garden-planner').click();
  await expect(page.getByRole('menu')).toHaveCount(0);

  await puffin.newChat();
  await expect(several(puffin.view)).toBeVisible();
  await expect(puffin.view.getByRole('button', { name: 'Project: garden-planner' })).toBeVisible();
});

test('a running chat gets another repository from its own menu, by keyboard', async ({ puffin }) => {
  puffin.makeGit('garden-planner', 'greenhouse-api');
  await puffin.chooseFolder();
  await puffin.repository('greenhouse-api');
  await puffin.say('A job');
  const { view, page } = puffin;
  await expect(view.locator('.repositories')).toHaveCount(0);
  await view.getByRole('button', { name: /^Model:/ }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu', { name: 'Add a repository' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(several(view)).toBeVisible();
  await puffin.asked();
  await view.getByRole('button', { name: 'Trust this folder' }).click();
  await expect(view.locator('.trust')).toHaveCount(0);
  await puffin.say('Both now');
  await expect(view.getByRole('region', { name: 'Result' }).locator('.repository > h4')).toHaveText(['garden-planner', 'greenhouse-api']);
});

test('a repository that the agent may only read from now on leaves the result, and the chat says so', async ({ puffin }) => {
  await puffin.chooseTwo();
  await puffin.say('A job for both');
  const { view, page } = puffin;
  const result = view.getByRole('region', { name: 'Result' });
  await expect(result.locator('.repository > h4')).toHaveText(['garden-planner', 'greenhouse-api']);
  await several(view).click();
  await item(puffin, 'greenhouse-api').click();
  // The choices stand below each other, also the one without a check.
  const starts = await page.getByRole('menu').locator('button > span:not(.ic)').evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().left)));
  expect(starts).toHaveLength(2);
  expect(starts[0]).toBe(starts[1]);
  await expect(item(puffin, 'Only read')).toContainText('What it changed there leaves the result with the next message');
  await item(puffin, 'Only read').click();
  await puffin.say('One more thing');
  await expect(view.getByText('What changed in greenhouse-api is not in the newer result, because the agent may only read there now.')).toBeVisible();
  await expect(result.locator('.repository > h4')).toHaveText(['garden-planner']);
});

test('the agent asks for a repository: one yes gives it and trusts its folder', async ({ puffin }) => {
  puffin.makeGit('garden-planner', 'greenhouse-api');
  mkdirSync(join(puffin.home, 'greenhouse-api/.claude'), { recursive: true });
  writeFileSync(join(puffin.home, 'greenhouse-api/.claude/settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
  await puffin.chooseFolder();
  const { view } = puffin;
  await puffin.send('A job in another repository, only read');
  const card = view.getByRole('region', { name: 'Repository' });
  await expect(card.getByRole('heading')).toHaveText('Let the agent read greenhouse-api too?');
  await expect(card).toContainText('The agent says: “The API that gives the time zone is there.”');
  await expect(card).toContainText('.claude/settings.json');
  await puffin.waits('Asks for a repository');
  await puffin.asked();
  await card.getByRole('checkbox', { name: 'Also for new chats in garden-planner' }).check();
  await card.getByRole('button', { name: 'Only read' }).click();
  await expect(view.getByText('You added greenhouse-api, only to read, also for new chats in this project.')).toBeVisible();
  await expect(puffin.box).toBeFocused();
  await puffin.finished();
  await expect(several(view)).toBeVisible();

  await puffin.newChat();
  await expect(several(puffin.view)).toBeVisible();
  await expect(puffin.view.locator('.trust')).toHaveCount(0);
});

test('Settings, Projects: what is in a project, how it fits together, and what each repository needs', async ({ puffin }) => {
  await puffin.chooseTwo();
  await puffin.palette('projects');
  const { view, page } = puffin;
  const project = view.getByRole('region', { name: 'Project garden-planner' });
  const notes = project.getByRole('textbox', { name: 'How they fit together' });
  await notes.fill('The API gives the time zone.');
  await notes.press('Enter');
  await project.getByRole('group', { name: 'What agents may do in greenhouse-api' }).getByRole('button', { name: 'Only read' }).click();
  const own = view.getByRole('region', { name: 'greenhouse-api', exact: true });
  const command = own.getByRole('textbox', { name: 'Test command of greenhouse-api' });
  await command.fill('npm test');
  await own.getByRole('textbox', { name: 'Setup command' }).fill('npm ci'); // Leaving a field saves it too.
  const files = own.getByRole('textbox', { name: 'Files to copy' });
  await files.fill('../secret');
  await files.press('Enter');
  await expect(page.locator('.snack')).toContainText('is not a file inside the folder');
  await expect(files).toHaveValue('../secret'); // What you typed is still there.
  await files.fill('.env, config/local.json');
  await files.press('Enter');
  await expect(files).toHaveValue('.env, config/local.json');
  await project.getByRole('textbox', { name: 'Name of the project' }).fill('Garden');
  await page.keyboard.press('Enter');
  await expect(view.getByRole('region', { name: 'Project Garden' })).toBeVisible();

  await puffin.app.close();
  await puffin.open();
  const kept = puffin.view.getByRole('region', { name: 'greenhouse-api', exact: true });
  await expect(kept.getByRole('textbox', { name: 'Test command' })).toHaveValue('npm test');
  await expect(kept.getByRole('textbox', { name: 'Setup command' })).toHaveValue('npm ci');
  await expect(kept.getByRole('textbox', { name: 'Files to copy' })).toHaveValue('.env, config/local.json');
  const garden = puffin.view.getByRole('region', { name: 'Project Garden' });
  await expect(garden.getByRole('textbox', { name: 'How they fit together' })).toHaveValue('The API gives the time zone.');
  await expect(garden.getByRole('button', { name: 'Only read', pressed: true })).toHaveCount(1);
  await garden.getByRole('button', { name: 'Take greenhouse-api out of this project' }).click();
  await expect(garden).toHaveCount(0);
  // Alone again, so the way to another one is with the repository.
  await puffin.view.getByRole('button', { name: 'Add a repository to Garden' }).click();
  await item(puffin, 'greenhouse-api').click();
  await expect(garden).toBeVisible();
});

test('at its limit a chat stops and asks; you allow more, or stop there', async ({ garden }) => {
  const { view, page } = garden;
  await expect(view.getByRole('button', { name: /^Spending limit/ })).toHaveCount(0); // There is none, unless you want one.
  await garden.palette('new chats');
  const own = garden.view.getByRole('group', { name: 'Spending limit for new chats' });
  await expect(own.getByRole('button', { name: 'No limit' })).toHaveAttribute('aria-pressed', 'true');
  await own.getByRole('button', { name: '$5', exact: true }).press('Enter');
  await garden.newChat();
  await expect(view.getByRole('button', { name: 'Spending limit: Stop at $5' })).toBeVisible();
  await garden.send('An expensive one');
  const card = view.getByRole('region', { name: 'Limit' });
  await expect(card.getByRole('heading', { name: 'Stopped at the $5 limit' })).toBeVisible();
  await expect(card).toContainText('This chat used about $6.01. The work so far is kept.');
  await garden.waits('Stopped at its limit');
  await expect(view.getByRole('button', { name: 'Continue' })).toHaveCount(0); // The card is the way on.
  await expect(view.getByText('You stopped this.')).toHaveCount(0);
  await garden.asked();
  await card.getByRole('button', { name: 'Allow $5 more' }).click();
  await expect(view.getByText('You allowed $5 more.')).toBeVisible();
  await garden.finished();
  await expect(view.locator('.use')).toHaveText(/of \$10$/);

  await garden.send('An expensive one again');
  await garden.asked();
  await card.getByRole('button', { name: 'Stop here' }).click();
  await expect(view.getByText('You stopped it here. The work so far is kept.')).toBeVisible();
  await view.locator('.use').click();
  await expect(page.getByRole('menu').locator('button', { hasText: '$5' })).toContainText('This chat already used more.');
  await item(garden, 'No limit').click();
  await expect(view.locator('.use')).toHaveText(/^about \$1\d/);
  await expect(view.getByText('It stopped here. This chat has no limit any more.')).toBeVisible();

  // The next chat starts with the limit from the settings.
  await garden.newChat();
  await expect(garden.view.getByRole('button', { name: 'Spending limit: Stop at $5' })).toBeVisible();
});

test('no limit can be chosen at the limit, in the menu of the cost, and while the agent works', async ({ garden }) => {
  const { view } = garden;
  const card = view.getByRole('region', { name: 'Limit' });
  const cost = view.locator('.use');
  await garden.palette('limit: stop at $5');
  await garden.send('An expensive one');
  await garden.asked();
  await card.getByRole('button', { name: 'Go on without a limit' }).press('Enter');
  await expect(view.getByText('You took the limit away.')).toBeVisible();
  await garden.wrote('Everything is finished now.');
  await expect(cost).toHaveText(/^about \$/);

  // While the agent works. What comes after it is not stopped either.
  await cost.click();
  await item(garden, '$10').click();
  await expect(cost).toHaveText(/of \$10$/);
  garden.holdAfter('Paragraph 1.');
  await garden.send('Give me a long reply');
  await garden.wrote('Paragraph 1.');
  await expect(view.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await cost.click();
  await item(garden, 'No limit').click();
  await expect(cost).toHaveText(/^about \$/);
  garden.goOn();
  await garden.wrote('This is the end of the long reply.');
  await garden.finished();
  await garden.send('An expensive one');
  await expect(cost).toHaveText(/^about \$1[1-9]/);
  await garden.finished();
  await expect(card).toHaveCount(0);

  // The menu is an answer too, when the chat waits at its limit.
  await garden.newChat();
  await garden.palette('limit: stop at $2');
  await garden.send('An expensive one');
  await expect(card).toBeVisible();
  await cost.click();
  await item(garden, 'No limit').click();
  await expect(view.getByText('You took the limit away.')).toBeVisible();
  await garden.wrote('Everything is finished now.');
  await garden.finished();
  await garden.waits('Stopped at its limit', false);
});

test('an agent that answers late joins the open menu, and nothing in it moves', async ({ garden }) => {
  await garden.app.close();
  garden.endEngine();
  writeFileSync(join(garden.home, 'late'), '');
  await garden.open();
  await garden.newChat();
  await garden.view.getByRole('button', { name: 'Agent: Fake agent' }).press('Enter');
  const choices = garden.page.getByRole('menu', { name: 'Agent' }).getByRole('menuitemradio');
  await expect(choices).toHaveText([/^Fake agent/]);
  await garden.settled();
  const before = await choices.first().boundingBox();
  rmSync(join(garden.home, 'late'));
  await expect(choices).toHaveText([/^Fake agent/, /^Fake Codex/, /^Fake Antigravity/]);
  await expect(choices.first()).toBeFocused();
  expect(await choices.first().boundingBox()).toEqual(before);
  await garden.page.keyboard.press('ArrowDown');
  await garden.page.keyboard.press('Enter');
  await expect(garden.view.getByRole('button', { name: 'Agent: Fake Codex' })).toBeVisible();
});

test('each agent has its own models, modes, warnings and limit', async ({ garden }) => {
  const { view, page } = garden;
  const choose = async (from: string, to: string) => {
    await view.getByRole('button', { name: `Agent: ${from}` }).click();
    await item(garden, to).click();
  };
  await garden.palette('limit: stop at $5');
  await expect(view.getByRole('button', { name: 'Spending limit: Stop at $5' })).toBeVisible();
  await choose('Fake agent', 'Fake Codex');
  await expect(view.getByRole('button', { name: 'Model: Fake Codex Model' })).toBeVisible();
  await expect(view.getByRole('button', { name: 'Mode: Workspace' })).toBeVisible();
  await view.getByRole('button', { name: 'Spending limit: No limit' }).click();
  await expect(page.getByRole('menu')).toContainText('Puffin does not know what Fake Codex Model costs, so a limit does not work.');
  await page.keyboard.press('Escape');

  await choose('Fake Codex', 'Fake Antigravity');
  await expect(view.getByText('Puffin was not tested with this version.')).toBeVisible();
  await expect(view.getByRole('button', { name: 'Spending limit: Stop at $5' })).toBeVisible();
  garden.holdAfter('This is');
  await garden.send('long');
  await garden.wrote('This is');
  await garden.send('One more thing');
  await expect(view.getByText('Waits until the agent is done')).toBeVisible();
  garden.goOn();
  await garden.newChat();
  await expect(garden.view.getByRole('button', { name: 'Agent: Fake Antigravity' })).toBeVisible();
  await expect(garden.view.getByText('Puffin was not tested')).toHaveCount(0); // Read once.
});

test('a chat that works in the folder itself says so once', async ({ garden }) => {
  const { view } = garden;
  await garden.say('Hello');
  const why = view.getByText('Puffin cannot', { exact: false }).or(view.getByText('there is nothing to accept'));
  await expect(why).toHaveCount(1);
  await garden.say('Hello again');
  await expect(why).toHaveCount(1);
  await expect(view.getByRole('button', { name: /Accept into|Rewind/ })).toHaveCount(0);
});

test('all of it can be read, and nothing is cut off: light, dark and Ledger, both sizes, narrow and at 200%', async ({ puffin }) => {
  test.setTimeout(90_000);
  const { page } = puffin;
  puffin.makeGit('zone-names');
  await puffin.chooseTwo();
  await puffin.palette('projects');
  await puffin.paneKey('|');
  await puffin.send('A job in another repository');
  await expect(puffin.view.getByRole('region', { name: 'Repository' }).or(puffin.view.getByText('Worked for'))).toBeVisible();
  await puffin.finished();
  await puffin.palette('limit: stop at $5');
  await puffin.send('An expensive one');
  await expect(puffin.view.getByRole('region', { name: 'Limit' })).toBeVisible();

  const look = async (what: string) => {
    await puffin.settled();
    expect((await weakText(page)).weak, what).toEqual([]);
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll('.content:not(.behind, .away) :is(.scroll, .projects section, .projects li, .card, .composer, .chips > *, .chip > span, button:not(.rowbtn))')]
        .filter((one) => one.scrollWidth > one.clientWidth + 1 && one.clientWidth > 0)
        .map((one) => `${one.className} “${one.textContent.slice(0, 30)}” ${one.scrollWidth} > ${one.clientWidth}`),
    );
    expect(wide, what).toEqual([]);
  };
  for (const mode of ['dark mode', 'light mode']) {
    await puffin.palette(mode);
    await puffin.size(1440, 900);
    await look(`${mode}, large`);
    await puffin.size(1100, 700);
    await look(`${mode}, small`);
  }
  // A number alone does not say of what.
  const chip = puffin.view.locator('.repositories');
  for (const width of [1440, 1100, 900, 820, 720]) {
    await puffin.size(width, 700);
    expect(await chip.innerText(), `at ${width}`).toMatch(/^2\s+(repositories|repos)$/);
    await look(`at ${width}`);
  }
  await puffin.palette('Ledger');
  await look('Ledger');
  await puffin.size(820, 700);
  await look('narrow');
  await puffin.size(1440, 900);
  for (let step = 0; step < 12; step++) await page.keyboard.press('Meta+=');
  await look('as large as it goes');
});

test('what stands beside Send fits in a pane of any width, also with Stop and a long name of a model', async ({ puffin }) => {
  await puffin.chooseTwo();
  await puffin.paneKey('|');
  await puffin.say('An expensive one');
  await puffin.palette('limit: stop at $25');
  const fits = async (what: string) => {
    await puffin.settled();
    const wrong = await puffin.view.locator('.composer').evaluate((box) => {
      const [chips, send] = [box.querySelector('.chips')!, box.querySelector('.send')!];
      const cut = [...chips.querySelectorAll('.chip:not(.model) > span')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent);
      const model = chips.querySelector('.model > span')!;
      return [...cut, ...(chips.scrollWidth > chips.clientWidth + 1 || chips.getBoundingClientRect().right > send.getBoundingClientRect().left ? ['too wide'] : []), ...(model.clientWidth > 0 && model.clientWidth < Math.min(60, model.scrollWidth) ? ['the model cannot be read'] : [])];
    });
    expect(wrong, what).toEqual([]);
  };
  const all = [1440, 1300, 1200, 1100, 1000, 900, 840, 820, 780, 720];
  puffin.holdAfter('Paragraph 1.');
  await puffin.send('Give me a long reply');
  await puffin.wrote('Paragraph 1.');
  await puffin.box.fill('And this');
  await expect(puffin.view.locator('.composer .send')).toHaveCount(2);
  for (const width of all) {
    await puffin.size(width, 700);
    await fits(`with Stop, at ${width}`);
  }
  await puffin.view.locator('.model > span').evaluate((one) => (one.firstChild!.textContent = 'GPT-5.5 Codex Max'));
  for (const width of all) {
    await puffin.size(width, 700);
    await fits(`with a long name, at ${width}`);
  }
  await puffin.box.fill('');
  puffin.goOn();
  await puffin.wrote('This is the end of the long reply.');
  await puffin.finished();
});
