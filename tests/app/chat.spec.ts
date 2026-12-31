import { expect, test } from './driver.ts';

test('first launch: a folder, an agent, a model and an effort, and the first answer', async ({ puffin }) => {
  const { page, view } = puffin;
  await expect(view.getByRole('heading', { name: 'What should we work on?' })).toBeVisible();
  await expect(page.locator('#side')).toHaveAttribute('inert', '');
  await puffin.send('Too early');
  await expect(view.getByRole('alert')).toContainText('Choose a folder first.');
  await puffin.chooseFolder();
  await expect(view.locator('code')).toHaveText('git init');

  const choose = async (chip: string, choice: string) => {
    await view.getByRole('button', { name: chip }).click();
    await page.getByRole('menuitemradio', { name: choice }).click();
  };
  await choose('Effort: Medium', 'High');
  await expect(view.getByRole('button', { name: 'Effort: High' })).toBeVisible();
  await choose('Model: Fake Large', 'Fake Small');
  await expect(view.getByRole('button', { name: /^Effort/ })).toHaveCount(0);
  await choose('Model: Fake Small', 'Fake Large');
  await puffin.say('Fix the warning');
  await expect(view).toContainText('This was fake-large, effort high.');
  await expect(page.locator('#side')).not.toHaveAttribute('inert');
  await expect(puffin.tab('Fix the warning')).toBeVisible();

  // The work is folded, with its steps and what it used inside. The changed files are below it.
  const fold = view.getByRole('button', { name: /^Worked for/ });
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await fold.click();
  await view.getByRole('button', { name: 'Run the tests npm test' }).click();
  await expect(view.getByRole('group', { name: 'Output' })).toHaveText('43 tests passed');
  await expect(view.locator('.fold-body')).toContainText(/tokens read, .* written, about \$0\.\d\d/);
  await expect(view.getByRole('region', { name: 'Changed files' })).toContainText('src/frost/warning.test.ts');
  await expect(view.locator('.use')).toHaveText(/^(about \$0\.\d\d|under \$0\.01)$/);
});

test('an approval and a question are answered in place, and wait in the Inbox until then', async ({ garden }) => {
  const { page, view } = garden;
  await garden.send('This needs approval');
  const card = view.getByRole('region', { name: 'Approval' });
  await expect(card).toContainText('npm install date-fns');
  await expect(page.locator('.chatrow .needed')).toHaveText('Needs you');
  await expect(garden.category('Inbox, 1 waiting for you')).toBeVisible();
  await garden.waits('Approve: Run a command');
  await garden.newChat();
  await garden.palette('inbox');
  await garden.view.getByRole('button', { name: 'Open the chat' }).click();
  // An Enter too many decides nothing: the card has the focus, and none of its buttons.
  await expect(card).toBeFocused();
  await garden.asked();
  await page.keyboard.press('Enter');
  await expect(card).toBeFocused();
  await card.getByRole('button', { name: 'Allow once' }).focus();
  await page.keyboard.press('Enter');
  await expect(garden.box).toBeFocused();
  await garden.waits('Approve: Run a command', false);
  await garden.finished();
  await expect(view).toContainText('You allowed this: Run a command · npm install date-fns');
  await expect(view).toContainText('Installed. You can use it now.');

  await garden.send('Now a question');
  await garden.asked();
  await view.getByRole('button', { name: 'The whole week' }).click();
  await garden.wrote('Clear, I go with this: The whole week.');
  await garden.send('One more question');
  await view.getByRole('textbox', { name: 'Your own answer' }).fill('Only on Mondays');
  await garden.asked();
  await page.keyboard.press('Enter');
  await garden.wrote('Clear, I go with this: Only on Mondays.');
});

test('stop, continue, and go on after a failure', async ({ garden }) => {
  const { view } = garden;
  garden.holdAfter('Paragraph 1.');
  await garden.send('Give me a long reply');
  await garden.wrote('Paragraph 1.');
  await view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(view).toContainText('You stopped this.');
  await view.getByRole('button', { name: 'Continue' }).click();
  await garden.wrote('Everything is finished now.');
  await garden.finished();
  await expect(view.getByRole('button', { name: 'Continue' })).toHaveCount(0);

  await garden.send('Give me an error');
  await expect(view.getByRole('alert')).toContainText('The fake agent lost its connection. Choose Continue to go on.');
  await expect(view.getByRole('button', { name: 'Continue' })).toBeVisible();
});

test('what was stopped stays in reach after a question: Continue goes on with it, or it is left stopped', async ({ garden }) => {
  const { view } = garden;
  const line = view.getByRole('region', { name: 'Work of this chat' });
  const inChat = view.locator('.scroll').getByRole('button', { name: 'Continue' });
  await garden.size(1100, 700);
  const longReply = async () => {
    await garden.send('Give me a long reply');
    await garden.wrote('This is the end of the long reply.');
    await garden.finished();
  };
  const stop = async () => {
    garden.holdAfter('Paragraph 1.');
    await garden.send('Give me a long reply');
    await garden.wrote('Paragraph 1.');
    await view.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(inChat).toBeVisible();
    await expect(line).toHaveCount(0); // The button is on screen itself.
    garden.goOn();
  };
  await stop();
  await longReply();
  await expect(line.getByRole('button', { name: /Stopped: Give me a long reply/ })).toBeVisible();
  await line.getByRole('button', { name: 'Continue with “Give me a long reply”' }).click();
  await garden.wrote('Everything is finished now.');
  await expect(view.getByText('Goes on with “Give me a long reply”.')).toBeVisible();
  await expect(garden.box).toBeFocused();
  await expect(line).toHaveCount(0);
  await expect(inChat).toHaveCount(0);

  await stop();
  await longReply();
  await line.getByRole('button', { name: 'Leave it stopped' }).click();
  await expect(line).toHaveCount(0);
  await expect(inChat).toHaveCount(0);
  await expect(garden.box).toBeFocused();
});

test('what was going on at a stop is not shown as done', async ({ garden }) => {
  const { view } = garden;
  await garden.send('Ask a helper for approval');
  await expect(view.getByRole('region', { name: 'Approval' })).toBeVisible(); // Its step waits for the answer.
  await view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(view).toContainText('You stopped this.');
  await view.getByRole('button', { name: /^Worked for/ }).click();
  await expect(view.locator('.steps')).toContainText('Ask the helper agent Explore (stopped)');
});

test('a message while the agent works: it waits, can be taken back, is taken along, or goes next', async ({ garden }) => {
  const { view } = garden;
  const waiting = view.getByRole('list', { name: 'Messages that wait' });
  garden.holdAfter('Paragraph 1.');
  await garden.send('Give me a long reply');
  await garden.wrote('Paragraph 1.');
  await garden.send('Also the porch');
  await expect(waiting).toContainText('Also the porch');
  await garden.box.fill('and more');
  await waiting.getByRole('button', { name: 'Take back' }).click();
  await expect(waiting).toHaveCount(0);
  await expect(garden.box).toHaveValue('Also the porch\n\nand more');
  await garden.box.press('Enter');

  // After a stop it stays, and goes when you say so. An agent with steps takes it along during its work.
  await view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(waiting).toContainText('Not sent');
  await waiting.getByRole('button', { name: 'Send now' }).click();
  await expect(waiting).toHaveCount(0);
  await expect(view.locator('.bubble').last()).toContainText('Also the porch');
  await garden.send('Hurry');
  await garden.wrote('You also wrote: “Hurry”. I take that along.');
});

test('text streams without jumping, stays at the end, and never pulls the reader down', async ({ garden }) => {
  const { page, view } = garden;
  await garden.send('Give me a long reply');
  await expect(view.getByRole('heading', { name: 'A long reply' })).toBeVisible();
  // Every drawn frame until the end: the height, the distance to the end, and whether finished blocks stay the same.
  // An observer of sizes runs after the app's own, just before the frame is painted.
  const seen = await view.evaluate(async (panel) => {
    const scroll = panel.querySelector('.scroll')!;
    const heading = panel.querySelector('.md h1')!;
    let height = 0;
    const result = { changes: 0, mostShrunk: 0, farthest: 0, isSame: true };
    const sizes = new ResizeObserver(() => {
      result.changes++;
      const now = scroll.scrollHeight;
      result.mostShrunk = Math.max(result.mostShrunk, height - now);
      result.farthest = Math.max(result.farthest, now - scroll.scrollTop - scroll.clientHeight);
      height = now;
    });
    sizes.observe(panel.querySelector('.col')!);
    while (panel.querySelector('.busy')) {
      await new Promise(requestAnimationFrame);
      result.isSame &&= heading.isConnected;
    }
    await new Promise(requestAnimationFrame);
    sizes.disconnect();
    return result;
  });
  console.log('streaming', seen);
  expect(seen.changes).toBeGreaterThan(20);
  expect(seen).toMatchObject({ mostShrunk: 0, isSame: true });
  expect(seen.farthest).toBeLessThanOrEqual(1);

  // Now the reader scrolls up while more text comes.
  await garden.send('Give me another long reply');
  await garden.wrote('Paragraph 2.');
  const box = (await view.getByRole('region', { name: 'Chat' }).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(200);
  const top = () => view.locator('.scroll').evaluate((element) => element.scrollTop);
  const before = await top();
  await garden.wrote('Paragraph 12.');
  expect(await top()).toBe(before);
  await page.mouse.wheel(0, 100_000);
  await garden.finished();
  const left = await view.locator('.scroll').evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
  expect(left).toBeLessThanOrEqual(1);

  // One step up counts too, as from a key or the scrollbar, also right after the marks of a busy agent went away.
  await view.locator('.scroll').evaluate((element) => (element.scrollTop -= 300));
  const reading = await top();
  await garden.size(1440, 800);
  await garden.size(1440, 900);
  expect(await top()).toBe(reading);
});

test('agent text never becomes HTML, and a link opens only after a click, beside the chat or in the own browser', async ({ garden }) => {
  const { app, page, view } = garden;
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { opened: string[] }).opened = opened;
    shell.openExternal = (address) => {
      opened.push(address);
      return Promise.resolve();
    };
  });
  const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
  const evil = '<img src=x onload="window.hacked=1"> <iframe src="https://a.b"></iframe> [ok](https://example.com/page) ![p](https://example.com/p.png) [bad](javascript:window.hacked=1) [file](file:///etc/passwd)';
  await garden.say(evil);
  const reply = view.locator('.md').last();
  await expect(reply).toContainText('<img src=x');
  await expect(reply.locator('img, iframe, script, object')).toHaveCount(0);
  expect(await page.evaluate('window.hacked')).toBeUndefined();
  expect(await opened()).toEqual([]);
  const link = reply.getByRole('link', { name: 'ok' });
  await link.click({ modifiers: ['Meta'] });
  await expect.poll(opened).toEqual(['https://example.com/page']);
  await expect(garden.page.getByRole('tab', { name: /example\.com/ })).toHaveCount(0);
  for (const name of ['bad', 'file']) await expect(reply.getByRole('link', { name })).toHaveCount(0);
  await page.evaluate(() => (globalThis as unknown as { puffin: { openLink(address: string): Promise<void> } }).puffin.openLink('file:///etc/passwd'));
  expect(await opened()).toHaveLength(1);
});

test('code is coloured and can be copied', async ({ garden }) => {
  const { page, view } = garden;
  await garden.say('Give me a long reply');
  // The clipboard of whoever runs this is left alone.
  await page.evaluate(() => {
    navigator.clipboard.writeText = (text) => {
      (globalThis as unknown as { copied: string }).copied = text;
      return Promise.resolve();
    };
  });
  const code = view.locator('.md').filter({ hasText: 'dayIn' }).first();
  await expect(code.locator('pre [class^="c-"]').first()).toBeAttached();
  const [button, text] = [await code.getByRole('button', { name: /copy/i }).boundingBox(), await code.locator('pre').boundingBox()];
  expect(button!.x).toBeGreaterThanOrEqual(text!.x + text!.width); // Code that scrolls does not go under it.
  await code.getByRole('button', { name: /copy/i }).click();
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { copied: string }).copied)).toContain('export function dayIn(timeZone: string, now: Date) {\n  return');
  expect(await page.evaluate(() => navigator.permissions.query({ name: 'clipboard-write' as PermissionName }).then(({ state }) => state))).toBe('granted');
});
