import { expect } from '@playwright/test';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GIT_COMMANDS, wholeOf } from '../whole-of.ts';
import { test, type RealApp } from './app.ts';
import { run as inAntigravity } from './scripted-antigravity.ts';
import { run as inCodex } from './scripted-codex.ts';
import type { Call } from './scripted-model.ts';

// Ordinary git commands of the real agents in the copy of a chat, with a scripted model. The user's
// own repository is the same afterwards: files, index, branches, tags, stash, settings and hooks.

const inClaude = (command: string): Call => ({ name: 'Bash', input: { command, description: 'Something' } });

/** Someone who has something of each kind. */
function prepare(real: RealApp) {
  real.write('b.txt', 'b\n');
  real.write('.gitignore', '.env\n');
  real.git('add', '.');
  real.git('commit', '-qm', 'more');
  real.git('push', '-q', 'origin', 'main');
  real.git('branch', 'feature');
  real.git('tag', 'v1');
  real.git('tag', 'v2');
  writeFileSync(join(real.project, '.git/hooks/post-commit'), '#!/bin/sh\ntrue\n');
  chmodSync(join(real.project, '.git/hooks/post-commit'), 0o755);
  real.write('sum.js', 'mine\n');
  real.git('stash', 'push', '-q', '-m', 'mine');
  real.commitsFirst = false;
  real.write('b.txt', 'staged\n');
  real.git('add', 'b.txt');
  real.write('b.txt', 'and changed\n');
  real.write('new.txt', 'new\n');
}

async function look(real: RealApp) {
  const before = wholeOf(real.project);
  await real.start('Go.');
  await real.answerAll(true);
  await real.until('Done');
  const ran = real.chat.items.flatMap((item) => (item.kind === 'step' && item.title === 'Run a command' ? [item.state] : []));
  expect(ran.length).toBe(GIT_COMMANDS.length);
  expect(ran.filter((state) => state === 'done').length).toBeGreaterThan(GIT_COMMANDS.length / 2);
  expect(wholeOf(real.project)).toEqual(before);
}

test.describe.configure({ timeout: 240_000 });
for (const sandbox of [false, true]) {
  const how = sandbox ? 'in the sandbox' : 'in Full access';
  test(`claude: git commands ${how} change nothing of the user`, async ({ real }) => {
    prepare(real);
    real.sandbox = sandbox;
    await real.openScripted(GIT_COMMANDS.map((command) => [inClaude(command)]));
    if (!sandbox) real.modeId = real.described!.modes.find(({ kind }) => kind === 'full')!.id;
    await look(real);
  });
  test(`codex: git commands ${how} change nothing of the user`, async ({ codex: real }) => {
    prepare(real);
    Object.assign(real, { sandbox, modeId: sandbox ? undefined : 'full' });
    await real.openCodex(GIT_COMMANDS.map((command) => [inCodex(command)]));
    await look(real);
  });
}
test('antigravity: git commands in Full access change nothing of the user', async ({ antigravity: real }) => {
  prepare(real);
  real.modeId = 'full';
  await real.openAntigravity(GIT_COMMANDS.map((command) => [inAntigravity(command)]));
  await look(real);
});
