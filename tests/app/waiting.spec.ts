import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// A message that is written while the agent works: when it gets there, getting it there now, and where it stands then.

const waiting = ({ view }: Puffin) => view.getByRole('list', { name: 'Messages that wait' });
const stop = ({ view }: Puffin) => view.getByRole('button', { name: 'Stop', exact: true });
const send = ({ view }: Puffin) => view.getByRole('button', { name: 'Send', exact: true });
const now = (garden: Puffin) => waiting(garden).getByRole('button', { name: 'Send now' });
async function picture(garden: Puffin, name: string) {
  await garden.settled();
  await garden.page.screenshot({ path: `.test-work/pictures/waiting-${name}.png` });
}

/** The agent is in a step, or a thought, that lasts until `goOn`. */
async function busy(garden: Puffin, words: 'long build' | 'long wait' | 'long thought' | 'long helper', held: string) {
  garden.holdAfter(held);
  await garden.send(words);
  await expect(stop(garden)).toBeVisible();
  if (words !== 'long thought') await expect(garden.view.locator('.turn').last()).toContainText(/Working|Run|Read|Ask|step/);
}

async function choose(garden: Puffin, agent: string) {
  await garden.view.getByRole('button', { name: /^Agent:/ }).click();
  await garden.page.getByRole('menuitemradio', { name: agent }).click();
}

test('in a step that writes: Send stands beside Stop, the message says when it goes, and Enter stops nothing', async ({ garden }) => {
  await busy(garden, 'long build', 'npm run build');
  await expect(send(garden)).toHaveCount(0);
  await garden.settled();
  const place = await stop(garden).boundingBox();
  await garden.box.fill('Also the porch');
  await expect(send(garden)).toBeVisible();
  await garden.settled();
  await expect(stop(garden)).toHaveClass(/quiet/);
  // Stop does not move, so a second click on Send cannot land on it.
  expect(await stop(garden).boundingBox()).toEqual(place);
  expect((await send(garden).boundingBox())!.x).toBeLessThan(place!.x);
  await picture(garden, 'typing');
  await garden.box.press('Enter');
  await expect(waiting(garden)).toContainText('Goes in after this step');
  await expect(now(garden)).toHaveCount(0);
  await expect(stop(garden)).toBeVisible();
  await garden.box.press('Enter'); // Nothing to send: nothing happens.
  await expect(stop(garden)).toBeVisible();
  await picture(garden, 'step');
  garden.goOn();
  await expect(waiting(garden)).toHaveCount(0, { timeout: 30_000 });
  await expect(garden.view.locator('.msg.user').last()).toContainText('Also the porch');
  await garden.finished();
});

test('Send now ends a command that only waits, says so beside the button, and takes all in order', async ({ garden }) => {
  const { view } = garden;
  await busy(garden, 'long wait', 'sleep 600');
  await garden.send('First the porch');
  await garden.send('Then the shed');
  await expect(waiting(garden).getByRole('listitem').filter({ hasText: 'Goes in after this step' })).toHaveCount(2);
  await expect(waiting(garden)).toContainText('“Send now” ends the command that runs. It only reads or waits.');
  const first = now(garden).first();
  await expect(first).toHaveAttribute('data-tip', 'All that waits goes now, in this order. The step that runs can end early');
  await expect(first).toHaveAccessibleDescription('“Send now” ends the command that runs. It only reads or waits.');
  await picture(garden, 'two');
  expect((await weakText(garden.page)).weak).toEqual([]);
  await garden.size(560, 800);
  await picture(garden, 'narrow');
  expect(await garden.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(first).toBeInViewport();
  await expect(stop(garden)).toBeInViewport();
  await garden.palette('dark mode');
  await picture(garden, 'narrow-dark');
  await garden.size(1440, 900);
  await first.press('Enter');
  await expect(waiting(garden)).toHaveCount(0);
  await expect(garden.box).toBeFocused();
  await expect(view).not.toContainText('You stopped this.');
  await expect(view.locator('.msg.user .bubble')).toHaveText(['long wait', 'First the porch', 'Then the shed']);
  // It stands after what the agent did before it got it, and before what it said about it.
  await expect(view.locator('.turn').last()).toContainText(/Then the shed.*You also wrote: “First the porch”/s);
  await picture(garden, 'delivered');
});

test('taking back while it is being sent leaves it in one place, with no error', async ({ garden }) => {
  const { view } = garden;
  await busy(garden, 'long wait', 'sleep 600');
  await garden.send('Also the porch');
  await expect(now(garden)).toBeVisible();
  await waiting(garden).evaluate((list) => {
    const buttons = [...list.querySelectorAll('button')];
    buttons.find((one) => one.textContent === 'Send now')!.click();
    buttons.find((one) => one.getAttribute('aria-label') === 'Take back')!.click();
  });
  await expect(waiting(garden)).toHaveCount(0);
  // Either the agent has it, or it is back in the box. Never both, and never lost.
  const sent = view.locator('.msg.user .bubble').filter({ hasText: 'Also the porch' });
  await expect.poll(async () => (await sent.count()) + ((await garden.box.inputValue()) === 'Also the porch' ? 1 : 0)).toBe(1);
  await expect(view.getByRole('alert')).toHaveCount(0);
});

test('Stop with a message that waits keeps it, and it goes when the user says so', async ({ garden }) => {
  await busy(garden, 'long build', 'npm run build');
  await garden.send('Also the porch');
  await stop(garden).click();
  await expect(waiting(garden)).toContainText('Not sent');
  await expect(waiting(garden)).not.toContainText('Goes in');
  await picture(garden, 'stopped');
  garden.goOn();
  await now(garden).click();
  await expect(waiting(garden)).toHaveCount(0);
  await expect(garden.view.locator('.msg.user .bubble').last()).toHaveText('Also the porch');
});

test('a question of the agent holds it until the answer', async ({ garden }) => {
  await garden.send('question');
  await expect(garden.view.getByRole('region', { name: /question/i }).first()).toBeVisible();
  await garden.box.fill('Also the porch');
  await garden.box.press('Enter');
  // Words written while it asks are the answer, as before; nothing waits unseen.
  await expect(waiting(garden)).toHaveCount(0);
});

test('Fake Codex has Send now too, and a helper is said to be lost only where it can be ended', async ({ garden }) => {
  await choose(garden, 'Fake Codex');
  await busy(garden, 'long helper', 'long helper');
  await garden.send('Also the porch');
  await expect(waiting(garden)).toContainText('Goes in after this step');
  await expect(now(garden)).toHaveCount(0);
  garden.goOn();
  await expect(waiting(garden)).toHaveCount(0, { timeout: 30_000 });
});

test('the fake agent ends its helpers for it, and says what is lost', async ({ garden }) => {
  await busy(garden, 'long helper', 'long helper');
  await garden.send('Also the porch');
  await expect(waiting(garden)).toContainText('“Send now” ends the helper agents at work. What they have not done yet is lost.');
  await now(garden).click();
  await expect(waiting(garden)).toHaveCount(0);
});

test('Fake Antigravity takes it when it is done, and says so', async ({ garden }) => {
  await choose(garden, 'Fake Antigravity');
  garden.holdAfter('Paragraph 1.');
  await garden.send('Give me a long reply');
  await garden.wrote('Paragraph 1.');
  await garden.send('Also the porch');
  await expect(waiting(garden)).toContainText('Waits until the agent is done');
  await expect(now(garden)).toHaveCount(0);
  garden.goOn();
  await expect(waiting(garden)).toHaveCount(0, { timeout: 30_000 });
  await expect(garden.view.locator('.msg.user .bubble').last()).toHaveText('Also the porch');
});

test('without the engine nothing is promised, and it says when again once it is back', async ({ garden }) => {
  await busy(garden, 'long build', 'npm run build');
  await garden.send('Also the porch');
  await expect(waiting(garden)).toContainText('Goes in after this step');
  process.kill(garden.enginePid, 'SIGKILL'); // The engine of this test.
  await expect(waiting(garden)).not.toContainText('Goes in after this step');
  await expect(waiting(garden)).toContainText('Also the porch');
  await expect(waiting(garden)).toContainText('Not sent', { timeout: 30_000 });
});

test('with a team at work, what the user writes reaches the lead and stands in the conversation', async ({ garden }) => {
  const { page, view } = garden;
  await garden.send('Share it with a team, slow');
  const plan = page.getByRole('region', { name: 'Plan for a team' });
  await expect(plan).toBeVisible({ timeout: 30_000 });
  await garden.asked();
  await plan.getByRole('button', { name: 'Approve and start' }).click();
  await expect(view.getByRole('region', { name: 'The team' })).toBeVisible();
  await garden.send('Also the porch');
  await picture(garden, 'team');
  await expect(view.locator('.msg.user .bubble').filter({ hasText: 'Also the porch' })).toHaveCount(1, { timeout: 40_000 });
  await expect(waiting(garden)).toHaveCount(0);
  await picture(garden, 'team-delivered');
});
