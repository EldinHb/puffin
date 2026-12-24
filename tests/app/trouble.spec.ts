import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './driver.ts';

// When something breaks: in the window, in an agent, or in the engine.

test('a fault in one tab leaves the rest of the window alone, and can be tried again', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Alpha');
  await garden.newChat();
  await garden.box.fill('half a thought');
  await garden.paneKey('|');
  /** From here on, following the size of such an element breaks. Whatever holds it does that when it opens. */
  const breakOn = (selector: string | null) =>
    page.evaluate((wanted) => {
      const all = globalThis as unknown as { Working?: typeof ResizeObserver; ResizeObserver: typeof ResizeObserver };
      const Working = (all.Working ??= all.ResizeObserver);
      all.ResizeObserver = class extends Working {
        override observe(element: Element) {
          if (wanted && element.matches(wanted)) throw new Error('broken on purpose');
          super.observe(element);
        }
      };
    }, selector);
  await breakOn('.chat > .scroll');
  await garden.tab('Alpha').click();
  await garden.paneKey('x');
  await page.locator('#side').getByRole('button', { name: 'Alpha', exact: true }).click();
  await expect(garden.view).toContainText('Something went wrong in this tab.');
  await expect(garden.tab('New chat')).toBeVisible();
  await expect(page.locator('.composer textarea').first()).toHaveValue('half a thought');
  await breakOn(null);
  await garden.view.getByRole('button', { name: 'Try again' }).click();
  await expect(garden.view).toContainText('You asked: “Alpha”');

  // The same for the row of tabs of one pane.
  await breakOn('.tabs');
  await garden.newChat();
  await expect(page.locator('.pane.focus').getByRole('button', { name: 'Show the tabs again' })).toBeVisible();
  await expect(garden.box).toBeVisible();
  await breakOn(null);
  await page.locator('.pane.focus').getByRole('button', { name: 'Show the tabs again' }).click();
  await expect(garden.tab('Alpha')).toBeVisible();
  garden.errors.length = 0;
});

test('a fault in the layout itself: the user goes on without a restart', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Alpha');
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its text below
    const own = String.prototype.localeCompare;
    // Panes are put in order with this, as soon as there are two.
    String.prototype.localeCompare = function (other: string) {
      if (/^\d+$/.test(other)) throw new Error('broken on purpose');
      return own.call(this, other);
    };
  });
  await garden.paneKey('|');
  await expect(page.locator('#work')).toContainText('Something went wrong with the panes.');
  await expect(page.locator('#side')).toBeVisible();
  await page.getByRole('button', { name: 'Show everything in one pane' }).click();
  await expect(page.locator('.pane')).toHaveCount(1);
  await expect(garden.tab('Alpha')).toBeVisible();
  garden.errors.length = 0;
});

test('an agent that cannot be used keeps saying why, also after Enter, and the message stays', async ({ garden }) => {
  await garden.app.close();
  garden.endEngine();
  writeFileSync(join(garden.home, 'signed-out'), '');
  await garden.open();
  await garden.send('Hello');
  await garden.page.waitForTimeout(300);
  await expect(garden.view.getByRole('alert')).toHaveText(/Nobody is signed in to the fake agent\. Sign in in a terminal\./);
  await expect(garden.box).toHaveValue('Hello');
  rmSync(join(garden.home, 'signed-out'));
  await expect(garden.view.getByRole('alert')).toHaveCount(0, { timeout: 8000 });
  await garden.box.press('Enter');
  await garden.finished();
});

test('what was not answered says why: you stopped it, or the engine did', async ({ garden }) => {
  await garden.send('I need an approval');
  await expect(garden.view.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await garden.view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(garden.view.locator('.answered')).toContainText('Not answered, because you stopped the agent');
  await garden.send('Ask me a question');
  await expect(garden.view.getByText('Which days should the warning cover?')).toBeVisible();
  await garden.view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(garden.view).toContainText('Which days should the warning cover? Not answered, because you stopped the agent.');
  await garden.send('Another approval');
  await expect(garden.view.getByRole('button', { name: 'Allow once' })).toBeVisible();
  process.kill(garden.enginePid, 'SIGKILL');
  await expect(garden.view.locator('.answered').last()).toContainText('Not answered, because the engine stopped', { timeout: 15_000 });
  await expect(garden.view).not.toContainText('in time');
});

test('when the engine does not respond, a message stays visible and the window says so', async ({ garden }) => {
  await garden.say('Hello');
  const { page } = garden;
  const engine = garden.enginePid;
  process.kill(engine, 'SIGSTOP');
  try {
    await garden.send('Are you there?');
    await expect(garden.view.locator('.waiting')).toContainText('Are you there?');
    await expect(garden.view.locator('.waiting')).toContainText('Sending');
    await expect(page.locator('.connection')).toContainText('The engine does not answer.', { timeout: 14_000 });
    await garden.newChat();
    await garden.send('And here?');
    await expect(garden.box).toHaveValue('And here?');
  } finally {
    process.kill(engine, 'SIGCONT');
  }
  await expect(garden.view.locator('.bubble')).toHaveText('And here?');
  await expect(page.locator('.connection')).toHaveCount(0);
  await garden.tab('Hello').click();
  await expect(garden.view.locator('.bubble').last()).toHaveText('Are you there?');
  await expect(garden.view.locator('.bubble')).toHaveCount(2);
  await expect(garden.view.locator('.waiting')).toHaveCount(0);
});

test('a new chat opens while the first message of another one is still on its way', async ({ garden }) => {
  const engine = garden.enginePid;
  process.kill(engine, 'SIGSTOP');
  try {
    await garden.send('First');
    await expect(garden.view).toContainText('Sending');
    await garden.paneKey('c');
    await expect(garden.page.getByRole('tab')).toHaveCount(2);
    await expect(garden.box).toHaveValue('');
    await garden.box.fill('Second');
    await garden.paneKey('c'); // This one is new, so there is no third.
    await expect(garden.page.getByRole('tab')).toHaveCount(2);
    await expect(garden.box).toHaveValue('Second');
  } finally {
    process.kill(engine, 'SIGCONT');
  }
  await expect(garden.tab('First')).toBeVisible();
  await expect(garden.box).toHaveValue('Second');
  await garden.tab('First').click();
  await garden.finished();
  await expect(garden.view.locator('.bubble')).toHaveText('First');
});

test('a message that a dying engine never read arrives by itself, once, also when the app quit meanwhile', async ({ garden }) => {
  await garden.say('Hello');
  process.kill(garden.enginePid, 'SIGSTOP');
  await garden.send('First');
  await garden.send('Second');
  await expect(garden.view.locator('.waiting li')).toHaveCount(2);
  process.kill(garden.enginePid, 'SIGKILL');
  await expect(garden.view.locator('.bubble')).toHaveText(['Hello', 'First', 'Second'], { timeout: 15_000 });
  await expect(garden.box).toHaveValue('');
  await expect(garden.view.locator('.waiting')).toHaveCount(0);
  await garden.finished();

  // A chat that was starting, in a tab that the user went on typing in.
  await garden.newChat();
  const engine = garden.enginePid;
  process.kill(engine, 'SIGSTOP');
  await garden.send('A new start');
  await expect(garden.view.locator('.waiting')).toContainText('A new start');
  await garden.box.fill('And then this');
  await garden.app.close();
  process.kill(engine, 'SIGKILL');
  await garden.open();
  await expect(garden.view.locator('.bubble')).toHaveText('A new start', { timeout: 15_000 });
  await expect(garden.box).toHaveValue('And then this');
  await expect(garden.page.locator('#side').getByRole('button', { name: 'A new start', exact: true })).toHaveCount(1);
});

test('stopping says so at once, also when what the agent does takes a moment to end', async ({ garden }) => {
  garden.holdAfter('This is');
  await garden.send('long');
  await garden.wrote('This is');
  process.kill(garden.enginePid, 'SIGSTOP');
  await garden.view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(garden.view.locator('.busy')).toHaveText('Stopping');
  process.kill(garden.enginePid, 'SIGCONT');
  await expect(garden.view).toContainText('You stopped this.');
  await garden.view.getByRole('button', { name: 'Continue' }).click();
  await expect(garden.view.locator('.busy')).not.toHaveText('Stopping'); // Only that turn was.
});

test('a message whose chat is gone comes in a new chat, and a tab closed while its chat starts leaves the chat', async ({ garden }) => {
  await garden.say('Hello');
  const { page } = garden;
  const engine = garden.enginePid;
  process.kill(engine, 'SIGSTOP');
  try {
    await garden.palette('Remove this chat');
    await garden.send('Too late');
    await garden.newChat();
    await garden.send('Goes on');
    await garden.paneKey('x');
    await expect(page.locator('.snack')).not.toHaveClass(/on/);
  } finally {
    process.kill(engine, 'SIGCONT');
  }
  await expect(page.locator('#side').getByRole('button', { name: 'Goes on', exact: true })).toHaveCount(1);
  await expect(garden.box).toHaveValue('Too late');
});
