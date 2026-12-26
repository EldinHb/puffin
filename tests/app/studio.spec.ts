import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './panel-box.ts';

// An agent tries the plugin that it makes, in the real app: it reads a panel, types and clicks in it, and hears of errors.

test('an agent uses a panel of its plugin, unseen by the user and with nothing real', async ({ web, box }) => {
  const { projectId } = await box.engine('startStudio', { name: 'Tide times', from: null });
  const text = ['{"do":"open","file":"main.html"}', '{"do":"type","number":1,"text":"High at noon"}', '{"do":"click","number":2}', '{"do":"click","number":9}'].map((one) => `studio: try ${one}`).join('\n');
  await box.engine('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'plan', text });
  await web.window.getByRole('button', { name: 'Plugins', exact: true }).click();
  await web.window.getByRole('button', { name: /studio: try/ }).first().evaluate((one) => (one as HTMLElement).click());
  const answers = web.window.locator('main');
  await expect(answers).toContainText('[1] text “Something to remember”');
  await expect(answers).toContainText('[2] submit “Add”');
  await expect(answers).toContainText(/has “”\s*\[2\] submit “Add”\s*High at noon/); // The form was sent, emptied, and its text is in the list.
  await expect(answers).toContainText('There is no element with this number any more');
  await expect(web.window.locator('body')).not.toContainText('Errors of its code');
});

for (const what of ['panel', 'theme'] as const) test(`it gets one picture of the ${what}, light at the left and dark at the right`, async ({ web, box }) => {
  const { projectId } = await box.engine('startStudio', { name: 'Tide times', from: null });
  if (what === 'theme') {
    const at = join(`${web.home}-plugins`, 'tide-times', 'plugin.json');
    writeFileSync(at, JSON.stringify({ ...(JSON.parse(readFileSync(at, 'utf8')) as object), theme: { seed: '#13233d', sizes: { 'font-display': ['Georgia'] } } }));
  }
  await box.engine('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'plan', text: what === 'panel' ? 'studio: try {"do":"open","file":"main.html"}\nstudio: try {"do":"picture"}' : 'studio: try {"do":"theme"}' });
  await web.window.getByRole('button', { name: 'Plugins', exact: true }).click();
  await web.window.getByRole('button', { name: /studio: try/ }).first().evaluate((one) => (one as HTMLElement).click());
  await expect(web.window.locator('main')).toContainText('in light at the left and in dark at the right');
  await web.window.getByRole('button', { name: /^Worked for/ }).click();
  await web.window.getByText(`Look at a picture of the ${what}`).click();
  const picture = web.window.locator('main img[src^="data:image/jpeg"], main img[src^="blob:"]').first();
  await expect(picture).toBeVisible();
  if (process.env.PUFFIN_SHOTS) writeFileSync(`${process.env.PUFFIN_SHOTS}/studio-${what}.jpg`, Buffer.from((await picture.getAttribute('src'))!.split(',')[1]!, 'base64'));
  // How light each half is, from 0 to 255, and that there is something on it.
  const [left, right] = await picture.evaluate((one: HTMLImageElement) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: one.naturalWidth, height: one.naturalHeight });
    const at = canvas.getContext('2d')!;
    at.drawImage(one, 0, 0);
    const half = canvas.width / 2;
    return [0, half].map((x) => {
      const { data } = at.getImageData(x, 0, half, canvas.height);
      const all = Array.from({ length: data.length / 4 }, (_, index) => (data[index * 4]! + data[index * 4 + 1]! + data[index * 4 + 2]!) / 3);
      return { mean: all.reduce((sum, one) => sum + one, 0) / all.length, range: all.reduce((most, one) => Math.max(most, one), 0) - all.reduce((least, one) => Math.min(least, one), 255) };
    });
  }) as [{ mean: number; range: number }, { mean: number; range: number }];
  expect(left.mean).toBeGreaterThan(right.mean + 100);
  for (const { range } of [left, right]) expect(range).toBeGreaterThan(100);
});
