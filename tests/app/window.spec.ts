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
  await expect(page.getByText('Nothing found.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog')).toHaveCount(0);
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
  await goTo('Allow');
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
