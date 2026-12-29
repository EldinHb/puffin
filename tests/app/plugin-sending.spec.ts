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

test('a panel asks an agent after a yes, or after a click when the user wants no question', async ({ web, box }) => {
  const manifest = { id: 'asker', name: 'Asker', description: '', version: '1', api: 1, needs: '1.4', permissions: ['agents:ask'] };
  const hash = await box.agree({ 'plugin.json': JSON.stringify(manifest), 'panel.html': '<!doctype html><body><p>x</p>' });
  const { panelId } = await box.ask('open', { pluginId: 'asker', hash, file: 'panel.html', projectId: web.p, chatId: null });
  await box.ask('place', { panelId, at: { x: 0, y: 0, width: 300, height: 300 } });
  await expect.poll(() => box.inside('asker', 'typeof puffin').catch(() => '')).toBe('object');
  const ask = (times = 1, text = 'Moss?') => box.inside('asker', `(async () => { const all = []; for (let n = 0; n < ${times}; n++) { const one = await puffin.call('puffin', 'ask', { text: '${text}' }); all.push(one.ok ? 'answered' : one.problem.code); } return all; })()`);
  const done = async () => (await box.engine('listDone', {})).all.filter(({ what }) => what === 'ask').length;

  // The user is not in it.
  expect(await ask()).toEqual(['no-access']);
  await box.engine('setPluginAsksFirst', { pluginId: 'asker', hash, asksFirst: false });
  await box.inside('asker', 'document.body.click(); 0');
  expect(await ask()).toEqual(['no-access']);
  await box.click('asker');
  await expect.poll(() => ask(2)).toEqual(['answered', 'no-access']);
  expect(await done()).toBe(1);

  // One that is at work ends with its panel.
  await box.click('asker');
  await pause(300);
  await box.inside('asker', `void puffin.call('puffin', 'ask', { text: 'slow' }); 0`);
  await pause(500);
  await box.ask('close', { panelId });
  await expect.poll(done).toBe(2);
});
