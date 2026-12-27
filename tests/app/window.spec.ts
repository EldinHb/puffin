import { expect, test } from './driver.ts';

// The sidebar, the palette, and doing everything with the keyboard.

test('rename and remove a chat, and take the removal back', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Hello');
  await garden.box.fill('unsent');
  const side = page.locator('#side');
  await side.getByRole('button', { name: 'Hello', exact: true }).focus();
  await page.keyboard.press('F2');
  const title = side.getByRole('textbox', { name: 'Title of this chat' });
  await title.fill('Greetings');
  await title.press('Enter');
  await expect(garden.tab('Greetings')).toBeVisible();
  await side.getByRole('button', { name: 'More for Greetings' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await title.fill('Not this');
  await title.press('Escape');
  await expect(side.getByRole('button', { name: 'Greetings', exact: true })).toBeVisible();

  await side.getByRole('button', { name: 'More for Greetings' }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await expect(side).toContainText('No chats yet');
  await expect(garden.tab('Greetings')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(garden.tab('Greetings')).toBeVisible();
  await expect(garden.view).toContainText('You asked: “Hello”');
  await expect(garden.box).toHaveValue('unsent');
});

test('closing a message you did not send can be undone', async ({ garden }) => {
  await garden.box.fill('a long thought');
  await garden.paneKey('x');
  await expect(garden.box).toHaveValue('');
  await garden.page.getByRole('button', { name: 'Undo' }).click();
  await expect(garden.box).toHaveValue('a long thought');
});

test('the palette finds chats, settings and commands, and shows their pane keys', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Water the tomatoes');
  await garden.newChat();
  await page.keyboard.press('Meta+k');
  const chosen = page.getByRole('option', { selected: true });
  await expect(page.getByRole('listbox')).toContainText('Recent');
  await page.keyboard.type('tomato');
  await expect(chosen).toContainText('Water the tomatoes');
  await expect(chosen.locator('mark')).toHaveText('tomato');
  await page.keyboard.press('Enter');
  await expect(garden.box).toBeFocused();
  await expect(garden.view).toContainText('Water the tomatoes');

  await page.keyboard.press('Meta+k');
  await page.keyboard.type('split rihgt');
  await expect(chosen).toContainText('Split right');
  await expect(chosen).toContainText('Control B');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pane')).toHaveCount(2);
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('qqqq');
  await expect(page.getByRole('option')).toHaveText(/^Search for “qqqq” in files/);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog')).toHaveCount(0);
});

test('after the palette the caret is where it was, so you can go on typing', async ({ garden }) => {
  const { page } = garden;
  await garden.box.pressSequentially('Water the beds');
  for (let step = 0; step < 4; step++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Meta+k');
  await page.keyboard.press('Escape');
  await page.keyboard.type('new ');
  await expect(garden.box).toHaveValue('Water the new beds');
  await garden.palette('dark mode');
  await page.keyboard.type('and old ');
  await expect(garden.box).toHaveValue('Water the new and old beds');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Meta+k');
  await page.keyboard.press('Escape');
  await page.keyboard.type('All ');
  await expect(garden.box).toHaveValue('All beds'); // What was selected still is.
});

test('a command that cannot be done now says why, and Enter does nothing else', async ({ garden }) => {
  const { page } = garden;
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('actual size');
  await expect(page.locator('.pal-none')).toHaveText('This is the actual size.');
  await page.keyboard.press('Escape');
  const palette = page.getByRole('dialog', { name: 'Find anything' });
  // It stays open when it refuses.
  for (let at = 0; at < 12 && !(await palette.isVisible()); at++) await garden.palette('zoom in');
  await expect(page.locator('.pal-none')).toHaveText('This is as large as it goes.');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tab')).toHaveCount(1); // It opened “Kept files”: “zoom” looks like “room”.
});

test('from first launch to an answer with only the keyboard, and the focus can always be seen', async ({ puffin }) => {
  const { page, view } = puffin;
  await puffin.answerFolderDialog('garden-planner');
  /** What has the focus, and whether something around it shows that. */
  const focus = () =>
    page.evaluate(() => {
      const element = document.activeElement as HTMLElement;
      const isDrawn = (one: Element, pseudo?: string) => {
        const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(one, pseudo);
        return (outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2) || boxShadow !== 'none';
      };
      const around = element.closest('.composer, .pal-box, label') ?? element;
      const { width, height } = element.getBoundingClientRect();
      return {
        name: element.getAttribute('aria-label') ?? element.textContent.trim().slice(0, 40),
        isVisible: isDrawn(element) || isDrawn(around) || isDrawn(element, '::after'),
        hasSize: width > 0 && height > 0,
      };
    });
  /** Presses Tab until something with this name has the focus, and looks at every stop on the way. */
  const goTo = async (name: string | RegExp) => {
    for (let presses = 0; presses < 40; presses++) {
      const now = await focus();
      if (presses > 0) expect(now, `focus on “${now.name}”`).toMatchObject({ isVisible: true, hasSize: true });
      if (typeof name === 'string' ? now.name === name : name.test(now.name)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Tab never reached ${String(name)}`);
  };

  await expect(puffin.box).toBeFocused();
  await goTo('Choose a folder');
  await page.keyboard.press('Enter');
  await expect(view.getByRole('button', { name: 'Project: garden-planner' })).toBeVisible();
  await puffin.asked();
  await goTo('Trust this folder');
  await page.keyboard.press('Enter');
  await expect(puffin.box).toBeFocused();
  await goTo('Effort: Medium');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(view.getByRole('button', { name: 'Effort: Low' })).toBeFocused();
  await goTo('Message');
  await page.keyboard.type('This needs approval');
  await page.keyboard.press('Enter');
  await expect(view.getByRole('region', { name: 'Approval' })).toBeVisible();
  await puffin.asked();
  await goTo('Allow once');
  await page.keyboard.press('Enter');
  await expect(view).toContainText('Installed. You can use it now.');
  await puffin.finished();

  // All the way round the window: every stop can be seen, and it comes back to where it began.
  await goTo('Message');
  const names: string[] = [];
  for (let stops = 0; stops < 40; stops++) {
    await page.keyboard.press('Tab');
    const now = await focus();
    expect(now, `focus on “${now.name}”`).toMatchObject({ isVisible: true, hasSize: true });
    if (now.name === 'Message') break;
    names.push(now.name);
  }
  for (const wanted of ['Projects and chats', 'New chat', 'This needs approval', 'Chat']) expect(names).toContain(wanted);
  await page.keyboard.press('F6');
  await expect(page.locator('#rail button[tabindex="0"]')).toBeFocused();
});

test('a removed chat comes back with the keyboard alone: Command Z, F6 to Undo, or the palette', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Keep');
  await garden.newChat();
  await garden.say('Victim');
  const row = page.locator('#side').getByRole('button', { name: 'Victim', exact: true });
  const remove = async () => {
    await row.focus();
    await page.keyboard.press('Delete');
    await expect(row).toHaveCount(0);
  };
  await remove();
  await page.keyboard.press('Meta+z');
  await expect(row).toBeVisible();

  await remove();
  const undo = page.getByRole('button', { name: 'Undo' });
  for (let press = 0; press < 4 && !(await undo.evaluate((one) => one === document.activeElement)); press++) await page.keyboard.press('F6');
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row).toBeVisible();

  // While text is being edited, Command Z belongs to the text.
  await remove();
  await garden.tab('Keep').click();
  await garden.box.fill('words');
  await page.keyboard.press('Meta+z');
  await page.waitForTimeout(300);
  await expect(row).toHaveCount(0);
  await garden.palette('undo');
  await expect(row).toBeVisible();
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('undo');
  await expect(page.getByRole('option', { name: /Bring back/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('after a rename the focus is on the chat again', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Hello');
  const row = (name: string) => page.locator('#side').getByRole('button', { name, exact: true });
  await row('Hello').focus();
  await page.keyboard.press('F2');
  await page.keyboard.type('Greetings');
  await page.keyboard.press('Enter');
  await expect(row('Greetings')).toBeFocused();
  await page.keyboard.press('F2');
  await page.keyboard.press('Escape');
  await expect(row('Greetings')).toBeFocused();
});

test('folders with the same name show where they are', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Hello');
  await garden.answerFolderDialog('work/garden-planner');
  await garden.palette('open a folder');
  const heads = page.locator('#side section > h3');
  await expect(heads).toHaveCount(2);
  await expect(heads.nth(1)).toHaveText('garden-plannerwork');
  await expect(heads.nth(0)).not.toHaveText('garden-planner');
});

test('the key that starts the pane keys can be changed, but not to one that is taken', async ({ garden }) => {
  const { page } = garden;
  await garden.palette('keyboard');
  const change = garden.view.getByRole('button', { name: /^Change/ });
  await change.click();
  await page.keyboard.press('Meta+k');
  await expect(garden.view.getByRole('alert')).toContainText('Command K is taken: Find anything.');
  await page.keyboard.press('x');
  await expect(garden.view.getByRole('alert')).toContainText('Control');
  await page.keyboard.press('Control+Space');
  await expect(garden.view).toContainText('Control Space');
  await page.keyboard.press('Control+b');
  await expect(page.locator('.keystrip')).toHaveCount(0);
  await page.keyboard.press('Control+Space');
  await expect(page.locator('.keystrip')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('split right');
  await expect(page.getByRole('option', { selected: true })).toContainText('Control Space');
  await page.keyboard.press('Escape');
  await garden.view.getByRole('button', { name: 'Use Control B again' }).click();
  await page.keyboard.press('Control+b');
  await expect(page.locator('.keystrip')).toBeVisible();
});

test('older models are one step further away', async ({ garden }) => {
  const { page } = garden;
  await garden.view.getByRole('button', { name: /^Model:/ }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Fake Mini 2' })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'Fake Mini 1' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'More models' }).click();
  await page.getByRole('menuitemradio', { name: 'Fake Mini 1' }).click();
  await expect(garden.view.getByRole('button', { name: 'Model: Fake Mini 1' })).toBeVisible();
  await garden.view.getByRole('button', { name: /^Model:/ }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Fake Mini 1' })).toBeChecked();
});

test('the cost beside the reply box never turns into another unit', async ({ garden }) => {
  await garden.say('Hello');
  const units = await garden.page.evaluateHandle(() => {
    const seen = new Set<string>();
    const read = () => {
      const text = document.querySelector('.use')?.textContent;
      if (text) seen.add(text.includes('$') ? 'dollars' : 'tokens');
    };
    read();
    new MutationObserver(read).observe(document.getElementById('work')!, { subtree: true, childList: true, characterData: true });
    return seen;
  });
  await garden.view.getByRole('button', { name: /^Model:/ }).click();
  await garden.page.getByRole('menuitemradio', { name: 'Fake Small' }).click();
  await garden.say('Again');
  expect(await units.evaluate((seen) => [...seen])).toEqual(['dollars']);
});

test('keys pressed in the first moment of the window go where they belong, not into the page behind the palette', async ({ garden }) => {
  const { page } = garden;
  await page.addInitScript(() => {
    // The first thing that gets the focus is in the tab, at the end of the start. This is right after that, before anything else is drawn.
    addEventListener('focusin', () => queueMicrotask(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true }));
      queueMicrotask(() => ((globalThis as { focused?: string | null }).focused = document.activeElement!.getAttribute('aria-label')));
    }), { once: true });
  });
  await page.reload();
  await expect(page.getByRole('dialog', { name: 'Find anything' })).toBeVisible();
  expect(await page.evaluate(() => (globalThis as { focused?: string | null }).focused)).toBe('Find a chat or command');
});
