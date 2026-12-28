import { execFileSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test } from './driver.ts';

test('an approval looks the same in every theme, and its text can be read in light and dark', async ({ garden }) => {
  const { page, view } = garden;
  await garden.send('This needs approval');
  await expect(view.getByRole('region', { name: 'Approval' })).toBeVisible();
  await garden.palette('light mode');

  /** Everything about how the card and all that is in it looks, except the tokens it inherits and does not use. */
  const looks = () =>
    page.evaluate(() => {
      const card = document.querySelector('.approval')!;
      return [card, ...card.querySelectorAll('*')].map((element) => {
        const style = getComputedStyle(element);
        const own = [...style].filter((name) => !name.startsWith('--')).map((name) => [name, style.getPropertyValue(name)] as const);
        return Object.fromEntries([['element', element.tagName + (element.getAttribute('d') ?? '')], ...own]);
      });
    });
  // The chat may be wider or narrower in another theme, so the card gets one width.
  await page.locator('.approval').evaluate((card) => ((card as HTMLElement).style.width = '600px'));
  await page.waitForTimeout(700);
  const before = await looks();
  for (const name of ['colour rose', 'ledger']) {
    await garden.palette(name);
    await page.waitForTimeout(700);
    const now = await looks();
    const different = now.flatMap((look, index) => Object.keys(look).filter((key) => look[key] !== before[index]![key]).map((key) => `${look.element}: ${key} ${before[index]![key]} → ${look[key]}`));
    expect(different, name).toEqual([]);
  }
  for (const mode of ['dark mode', 'light mode']) {
    await garden.palette(mode);
    await garden.settled(); // Colours glide, and on a busy computer for longer.
    expect((await weakText(page)).weak, mode).toEqual([]);
  }
});

test('a long command is complete, says that there is more, and hides no character', async ({ garden }) => {
  const { page, view } = garden;
  await garden.send('A long approval');
  const card = view.getByRole('region', { name: 'Approval' });
  const more = card.getByText('There is more below. Scroll to read all of it.');
  await expect(more).toBeVisible();
  await expect(card.locator('pre')).toContainText('open report⟨U+202E⟩fdp.sh');
  await expect(card.locator('mark')).toHaveText('⟨U+202E⟩');
  await card.getByRole('group', { name: 'What will happen' }).focus();
  await page.keyboard.press('End');
  await expect(more).toHaveCount(0);
  await expect(card.locator('mark')).toBeInViewport();
});

/** A repository with two commits. Its remote has the first, and maybe one that is not here. */
function makeRepository(folder: string, { isAhead = false } = {}) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8' }).trim();
  const commit = (title: string) => git('commit', '-q', '--allow-empty', '-m', title);
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://secret@example.com/garden-planner.git');
  commit('Plan the garden');
  const first = git('rev-parse', 'HEAD');
  if (isAhead) commit('Somebody else’s work');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('reset', '-q', '--hard', first);
  commit('Use the day of the garden');
  return git('rev-parse', 'HEAD');
}

test('a push names the address, the branch and the commits', async ({ garden }) => {
  const { view } = garden;
  const commit = makeRepository(join(garden.home, 'garden-planner'));
  writeFileSync(join(garden.home, 'garden-planner/.git/hooks/pre-push'), '#!/bin/sh\nnpm test\n', { mode: 0o755 });
  await garden.turnOnSandbox();
  await garden.send('Now push it');
  const card = view.getByRole('region', { name: 'Approval' });
  await expect(card.getByRole('heading')).toHaveText('Push to a remote');
  for (const part of ['To: https://•••@example.com/garden-planner.git', 'Branch: main', commit, 'Commits that are added (1):', 'Use the day of the garden', 'The pre-push hook of this project does NOT run.']) {
    await expect(card.locator('pre')).toContainText(part);
  }
  await expect(card).not.toContainText('secret');
  await garden.asked();
  await card.getByRole('button', { name: 'Don’t allow' }).click();
  await expect(view).toContainText('You did not allow this: Push to a remote');
  await expect(view).not.toContainText(commit);
  await view.getByRole('button', { name: /^You did not allow this/ }).click();
  await expect(view.locator('.answered pre')).toContainText(commit);
  await expect(view).toContainText('The user did not allow this push.');
});

test('answered approvals take one line at every width; several in a row are one, and a refusal stays on its own', async ({ garden }) => {
  const { page, view } = garden;
  const card = view.getByRole('region', { name: 'Approval' });
  const lines = view.locator('.answered');
  const isOneLine = async () => {
    for (const line of await view.locator('.answered .line').all()) expect((await line.boundingBox())!.height).toBeLessThan(34);
    expect(await page.evaluate(() => [...document.querySelectorAll('.answered')].every((one) => one.scrollWidth <= one.clientWidth + 1))).toBe(true);
  };
  const answer = async (name: string) => {
    const text = await card.locator('pre').textContent();
    await garden.asked();
    await card.getByRole('button', { name, exact: true }).click();
    await expect(card.locator('pre').filter({ hasText: text! })).toHaveCount(0);
  };
  await garden.send('Three approvals');
  await answer('Allow');
  await expect(lines).toHaveText([/^ ?You allowed this: Run a command/]);
  await isOneLine();
  await answer('Allow');
  await expect(lines).toHaveText([/You allowed 2 commands$/]);
  await answer('Allow');
  await garden.finished();
  await expect(lines).toHaveText([/You allowed 3 commands$/]);

  await lines.getByRole('button').press('Enter');
  await expect(lines.locator('li')).toHaveCount(3);
  await expect(lines.locator('li').last()).toContainText('cat > notes.txt <<EOF …');
  await lines.locator('li').last().getByRole('button').click();
  await expect(lines.getByRole('group', { name: 'What it was' })).toHaveText('cat > notes.txt <<EOF\nThe day of the garden\nEOF');

  await garden.send('Three approvals again');
  for (const name of ['Allow', 'Don’t allow', 'Allow']) await answer(name);
  await garden.finished();
  await expect(lines).toHaveText([/3 commands/, /You allowed this/, /You did not allow this: Run a command · … npm run build/, /You allowed this/]);
  await view.getByRole('button', { name: /^You did not allow this/ }).click();
  await expect(lines.getByRole('group', { name: 'What it was' }).last()).toHaveText('cd /Users/someone/Projects/garden-planner/packages/website && npm run build');
  await garden.size(700, 700);
  await garden.paneKey('|');
  await garden.settled();
  await isOneLine();
});

test('a second click after a yes does not allow the next command, which came in the same place', async ({ garden }) => {
  const { page, view } = garden;
  const card = view.getByRole('region', { name: 'Approval' });
  await garden.send('Three approvals');
  await expect(card).toBeVisible();
  await garden.settled();
  await page.waitForTimeout(450);
  const first = await card.locator('pre').textContent();
  // Wherever the next one comes, the pointer is on its yes as soon as it is there.
  await page.evaluate(() => {
    const press = (button: Element, detail: number) => {
      for (const type of ['mousedown', 'mouseup', 'click']) button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail }));
    };
    const old = document.querySelector('.approval .yes')!;
    const watcher = new MutationObserver(() => {
      const now = document.querySelector('.approval .yes');
      if (!now || now === old) return;
      watcher.disconnect();
      press(now, 1);
      document.body.dataset.pressed = 'yes';
    });
    watcher.observe(document.body, { childList: true, subtree: true });
    press(old, 1);
  });
  await expect(page.locator('body[data-pressed]')).toHaveCount(1);
  await page.waitForTimeout(500);
  await expect(card).toBeVisible();
  await expect(card.locator('pre')).not.toHaveText(first!);
  await expect(view.locator('.answered')).toHaveCount(1);
  await garden.asked();
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(view.locator('.answered')).toHaveText([/You allowed 2 commands$/]);
});

test('a push with force names what the remote loses', async ({ garden }) => {
  makeRepository(join(garden.home, 'garden-planner'), { isAhead: true });
  await garden.turnOnSandbox();
  await garden.send('Push with force');
  const card = garden.view.getByRole('region', { name: 'Approval' });
  await expect(card.getByRole('heading')).toHaveText('Overwrite a branch on the remote');
  await expect(card.locator('pre')).toContainText('Somebody else’s work');
  await expect(card).toContainText('Puffin asks this, because this is a push with force.');
});

test('without a checkpoint the user decides whether the agent goes on', async ({ garden }) => {
  const { view } = garden;
  const folder = join(garden.home, 'garden-planner');
  makeRepository(folder);
  writeFileSync(join(folder, 'new.txt'), 'x');
  const objects = join(folder, '.git/objects');
  chmodSync(objects, 0o500);
  try {
    await garden.send('Hello');
    const card = view.getByRole('region', { name: 'Approval' });
    await expect(card.getByRole('heading')).toHaveText('Go on without a checkpoint');
    await expect(card.locator('pre')).toContainText('Puffin could not save the folder as it is now.');
    await expect(card).toContainText('you cannot get back what the agent changes');
    await garden.asked();
    await card.getByRole('button', { name: 'Don’t allow' }).click();
    await expect(view.getByRole('alert')).toContainText('The agent did not start, because there is no checkpoint.');
    await view.getByRole('button', { name: 'Continue' }).click();
    await garden.asked();
    await card.getByRole('button', { name: 'Allow', exact: true }).click();
    await garden.finished();
    await expect(view).toContainText('You asked: “Hello”.');
  } finally {
    chmodSync(objects, 0o700);
  }
});

test('the words of the agent are marked as such', async ({ garden }) => {
  await garden.send('Something with an approval');
  await expect(garden.view.getByRole('region', { name: 'Approval' })).toContainText('The agent says: “I need this to compare dates.”');
});

test('a network address is allowed once or for the project, and the settings take it back', async ({ garden }) => {
  const { page, view } = garden;
  const card = view.getByRole('region', { name: 'Approval' });
  await garden.send('Use the network');
  await expect(card).toContainText('every command in this project can use it without a question, until you take it back');
  await garden.asked();
  await card.getByRole('button', { name: 'Allow once' }).click();
  await garden.finished();
  await expect(view).toContainText('You allowed this: Connect to a network address · registry.npmjs.org');

  await garden.send('The network again');
  await garden.asked();
  await card.getByRole('button', { name: 'Allow for this project' }).click();
  await expect(view).toContainText('You allowed this for the project: Connect to a network address');
  await expect(view.getByText('I can reach it.')).toHaveCount(2);
  await garden.send('And the network again');
  await expect(view.getByText('I can reach it.')).toHaveCount(3);
  await expect(card).toHaveCount(0);

  await garden.palette('Projects');
  const project = view.getByRole('region', { name: 'garden-planner' });
  await expect(project).toContainText('registry.npmjs.org');
  await project.getByRole('button', { name: 'Take back registry.npmjs.org' }).press('Enter');
  await expect(project).not.toContainText('registry.npmjs.org');
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  await garden.tab('Use the network').click();
  await garden.send('The network, once more');
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
});

test('always allow says exactly what it allows, and the settings take it back', async ({ garden }) => {
  const { view } = garden;
  const card = view.getByRole('region', { name: 'Approval' });
  await garden.send('Ask for approval, long');
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: 'Always allow' })).toHaveCount(0); // Only where the engine offers it.
  await garden.asked();
  await card.getByRole('button', { name: 'Don’t allow' }).click();
  await garden.finished();

  await garden.send('Ask for approval');
  await expect(card).toContainText('“Always allow” covers any single npm install … command, in this project');
  await expect(card.getByRole('button')).toHaveText(['Don’t allow', 'Allow once', 'Always allow', 'Allow, and switch this chat to Auto']);
  await garden.asked();
  await card.getByRole('button', { name: 'Always allow' }).press('Enter');
  await expect(view).toContainText('You always allow this in the project: Run a command · npm install date-fns');
  await expect(view.getByText('Installed. You can use it now.')).toBeVisible();
  await garden.finished();
  await garden.send('Ask for approval again');
  await expect(view.getByText('Installed. You can use it now.')).toHaveCount(2);
  await expect(card).toHaveCount(0);

  await garden.palette('settings projects');
  const project = view.getByRole('region', { name: 'garden-planner' });
  await garden.size(700, 600);
  await expect.poll(() => project.locator('.rule').evaluate((rule) => rule.scrollWidth <= rule.clientWidth)).toBe(true); // Every word can be read.
  await project.getByRole('button', { name: /^Take back any single npm install/ }).press('Enter');
  await expect(project).not.toContainText('npm install');
  await garden.tab('Ask for approval, long').click();
  await garden.send('Ask for approval once more');
  await expect(card.getByRole('button', { name: 'Always allow' })).toBeVisible();
});

test('a helper agent is named at its steps and at what it asks', async ({ garden }) => {
  const { view } = garden;
  await garden.send('Ask a helper for approval');
  await expect(view.getByRole('region', { name: 'Approval' })).toContainText('Puffin asks for your approval, for the helper agent Explore');
  await garden.asked();
  await view.getByRole('button', { name: 'Allow', exact: true }).click();
  await garden.finished();
  await view.getByRole('button', { name: /^Worked for/ }).click();
  const steps = view.locator('.steps li');
  await expect(steps).toHaveText([/^Ask the helper agent Explore“Find the time zone”/, /^Explore: Search the code/, /^Explore: Read a file/]);
  const first = steps.first().getByRole('button');
  await expect(view).not.toContainText('It is set in src/garden.ts.');
  await first.press('Enter');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(steps.first()).toContainText('Find where the time zone is set.');
  await expect(steps.first().getByRole('group', { name: 'Output' })).toHaveText('It is set in src/garden.ts.');
});
