import { expect, test } from './panel-box.ts';

// An agent tries the plugin that it makes, in the real app: it reads a panel, types and clicks in it, and hears of errors.

test('an agent uses a panel of its plugin, unseen by the user and with nothing real', async ({ web, box }) => {
  const { projectId } = await box.engine('startStudio', { name: 'Tide times', from: null });
  const text = ['{"do":"open","file":"main.html"}', '{"do":"type","number":1,"text":"High at noon"}', '{"do":"click","number":2}', '{"do":"click","number":9}'].map((one) => `studio: try ${one}`).join('\n');
  await box.engine('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: 'plan', text });
  await web.window.getByRole('button', { name: /studio: try/ }).first().click();
  const answers = web.window.locator('main');
  await expect(answers).toContainText('[1] text “Something to remember”');
  await expect(answers).toContainText('[2] submit “Add”');
  await expect(answers).toContainText('High at noon');
  await expect(answers).toContainText('There is no element with this number any more');
  await expect(web.window.locator('body')).not.toContainText('Errors of its code');
});
