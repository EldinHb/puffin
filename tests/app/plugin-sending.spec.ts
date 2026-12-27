import { pause } from './browsing.ts';
import { expect, test, type Box } from './panel-box.ts';

// What a panel sends in the name of the user. There is no key here, so nothing leaves this computer: what may go gets as far
// as "no-key", and the rest is refused before that.

const MANIFEST = { id: 'sender', name: 'Sender', description: '', version: '1', api: 1, needs: '1.1', permissions: [{ right: 'network', hosts: ['api.example.com'] }], keys: [{ id: 'main', host: 'api.example.com', header: 'X-Key' }] };
const send = (box: Box, times = 1, method = 'POST') =>
  box.inside('sender', `Promise.all(Array.from({ length: ${times} }, () => puffin.call('puffin', 'fetch', { key: 'main', url: '/', method: '${method}' }))).then((all) => all.map((one) => one.ok ? 'sent' : one.problem.code))`);

test('each click or key of the user in a panel is good for one request that sends something', async ({ web, box }) => {
  const hash = await box.agree({ 'plugin.json': JSON.stringify(MANIFEST), 'panel.html': '<!doctype html><body><p>x</p>' });
  const { panelId } = await box.ask('open', { pluginId: 'sender', hash, file: 'panel.html', projectId: web.p, chatId: null });
  await box.ask('place', { panelId, at: { x: 0, y: 0, width: 300, height: 300 } });
  await expect.poll(() => box.inside('sender', 'typeof puffin').catch(() => '')).toBe('object');
  const key = (isHeld: boolean) =>
    web.app.evaluate(({ webContents }, isHeld) => {
      const page = webContents.getAllWebContents().find((one) => one.getURL().startsWith('puffin-panel://sender/'))!;
      page.sendInputEvent({ type: 'keyDown', keyCode: 'a', modifiers: isHeld ? ['isautorepeat'] : [] });
    }, isHeld);

  expect(await send(box)).toEqual(['no-access']);
  expect(await send(box, 2, 'GET')).toEqual(['no-key', 'no-key']);
  // A click that the page makes itself is none.
  await box.inside('sender', 'document.body.click(); 0');
  expect(await send(box)).toEqual(['no-access']);

  await box.click('sender');
  await expect.poll(() => send(box, 3)).toEqual(['no-key', 'no-access', 'no-access']);
  expect(await send(box)).toEqual(['no-access']);
  await key(false);
  await expect.poll(() => send(box)).toEqual(['no-key']);
  for (let count = 0; count < 5; count++) await key(true);
  await pause(300);
  expect(await send(box)).toEqual(['no-access']);

  await box.click('sender');
  await pause(5200);
  expect(await send(box)).toEqual(['no-access']);
});
