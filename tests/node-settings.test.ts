import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { withoutDebugger } from '../src/engine/agents/program.ts';
import { withoutNodeSettings } from '../src/system/node-settings.ts';

// The engine runs without the settings of Node in the user's environment, and the programs of the user with them.

const room = realpathSync(mkdtempSync(join(tmpdir(), 'puffin-node-')));
const umask = process.umask();
afterEach(() => {
  vi.unstubAllEnvs();
  process.umask(umask);
});
process.on('exit', () => rmSync(room, { recursive: true, force: true }));

const OF_USER = { NODE_OPTIONS: '--max-old-space-size=4096 --inspect', NODE_DEBUG: 'http' };

/** As the engine finds its environment, and what it then gives to the programs of the user. */
async function given(shell: string, level?: string) {
  const started = withoutNodeSettings({ ...OF_USER, OTHER: 'yes' });
  for (const name of Object.keys(OF_USER)) vi.stubEnv(name, undefined);
  for (const [name, value] of Object.entries(started)) vi.stubEnv(name, value);
  vi.stubEnv('SHLVL', level);
  vi.stubEnv('SHELL', shell);
  vi.resetModules();
  const { takeNodeSettings } = (await import('../src/system/node-settings.ts'));
  const { shellEnv } = (await import('../src/engine/shell-env.ts'));
  takeNodeSettings();
  return { started, env: await shellEnv() };
}

const script = (name: string, text: string) => {
  writeFileSync(join(room, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  return join(room, name);
};
const PASSES = 'exec /bin/sh -c "$2"';

for (const [when, shell, level] of [
  ['Puffin was started from a terminal', '/bin/sh', '1'],
  ['their shell is read', script('passes', PASSES), undefined],
  ['their shell cannot be read', script('fails', 'exit 1'), undefined],
] as const) {
  test(`the engine has no settings of Node, and the programs of the user have theirs, when ${when}`, async () => {
    const { started, env } = await given(shell, level);
    expect(Object.keys(started).sort()).toEqual(['OTHER', 'PUFFIN_NODE_SETTINGS']);
    expect(env).toMatchObject({ ...OF_USER, OTHER: 'yes' });
    expect(env).not.toHaveProperty('PUFFIN_NODE_SETTINGS');
    for (const name of [...Object.keys(OF_USER), 'PUFFIN_NODE_SETTINGS']) expect(process.env).not.toHaveProperty(name);
  });
}

test('what the profile of the user sets goes before what Puffin was opened with', async () => {
  const { env } = await given(script('sets', `export NODE_OPTIONS=--from-the-profile\n${PASSES}`));
  expect(env).toMatchObject({ NODE_OPTIONS: '--from-the-profile', NODE_DEBUG: 'http' });
});

test.each([
  ['--max-old-space-size=4096 --inspect', '--max-old-space-size=4096'],
  ['--inspect-brk=127.0.0.1:0  --no-warnings', '--no-warnings'],
  ['"--inspect-wait=[::1]:9229" --require "./a b.js"', '--require "./a b.js"'],
  ['--inspect-port 9230 --inspect-publish-uid=http --debug-port=1 --title=--inspect-me', '--title=--inspect-me'],
  ['--inspect', undefined],
  [undefined, undefined],
])('an agent does not get what opens a debugger: %s', (options, kept) => {
  expect(withoutDebugger({ A: '1', ...(options !== undefined && { NODE_OPTIONS: options }) })).toEqual({ A: '1', ...(kept !== undefined && { NODE_OPTIONS: kept }) });
});
