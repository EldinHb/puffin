import { expect } from '@playwright/test';
import { FULL_ACCESS } from '../../src/plugins/schedules/contract.ts';
import { test, type RealApp } from './app.ts';
import { bash } from './scripted-model.ts';

// Scheduled runs with the real `claude` and a scripted model, so it is free.

const call = async <T>(real: RealApp, name: string, params: unknown) => (await real.ask('callPlugin', { pluginId: 'schedules', name, params })).value as T;

test('a run works in a copy of its own; only Full access pushes without a question, and that has to be agreed to', async ({ real }) => {
  await real.openScripted([[bash('echo "exports.two = 2;" > two.js && git add -A && git commit -qm "Two"')], [bash('git push origin HEAD:refs/heads/from-a-run')]]);
  const { projectId } = await real.ask('addProject', { folder: real.project });
  const { id: repositoryId, brings } = real.repository(projectId);
  await real.ask('trustRepository', { repositoryId, brings });
  const written = { name: 'Two', text: 'Go.', projectId, ...real.agent, limit: null, when: { kind: 'days', days: [1], time: '09:00' } };
  const { scheduleId } = await call<{ scheduleId: string }>(real, 'save', { ...written, modeId: 'edits' });
  const run = async () => {
    ({ chatId: real.chatId } = await call<{ chatId: string }>(real, 'runNow', { scheduleId }));
    await expect.poll(() => real.state.chats.has(real.chatId)).toBe(true);
    const asked = await real.answerAll((item) => !item.detail.includes('push'));
    await real.until('Ready to accept');
    return asked.map(({ detail }) => detail).filter((detail) => detail.includes('push'));
  };

  expect(await run()).toHaveLength(1);
  expect(real.pushed()).toBe('');
  expect(real.chat.chat).toMatchObject({ modeId: 'edits', schedule: { id: scheduleId, name: 'Two' } });
  expect(real.git('log', '--format=%s', '-1').trim()).toBe('Two');

  await expect(call(real, 'save', { ...written, scheduleId, modeId: 'full' })).rejects.toThrow(FULL_ACCESS);
  await call(real, 'save', { ...written, scheduleId, modeId: 'full', agreesToFull: true });
  expect(await run()).toEqual([]);
  expect(real.pushed()).toContain('from-a-run');
  // The mode of the schedule is not that of the next chat.
  expect(real.described!.defaultModeId).not.toBe('full');
});
