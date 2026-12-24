import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ClaudeAgent } from '../src/engine/agents/claude.ts';
import { describeTool, leavesFolder, outputOf } from '../src/engine/agents/claude-tools.ts';

// What can be tested without the real `claude`. tests/real has the rest.

let folder: string;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-claude-')));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

test.skipIf(existsSync('/opt/homebrew/bin/claude') || existsSync('/usr/local/bin/claude'))(
  'a missing or old Claude Code gives a problem that names the command to run',
  async () => {
    vi.stubEnv('SHLVL', '1');
    vi.stubEnv('PATH', '/usr/bin:/bin');
    vi.stubEnv('HOME', folder);
    const agent = new ClaudeAgent(join(folder, 'trust.json'));
    expect(await agent.describe()).toMatchObject({ problem: { code: 'agent-not-installed', fix: expect.stringContaining('install.sh') as string } });

    mkdirSync(join(folder, '.local/bin'), { recursive: true });
    const program = join(folder, '.local/bin/claude');
    writeFileSync(program, '#!/bin/sh\necho "2.0.9 (Claude Code)"\n');
    chmodSync(program, 0o755);
    expect(await agent.describe()).toMatchObject({ problem: { fix: 'Run `claude update` in a terminal.' } });
  },
);

test('writing outside the project or in git’s own files is asked', () => {
  symlinkSync('/etc', join(folder, 'link'));
  const reason = (path: string, tool = 'Write') => leavesFolder(folder, tool, { file_path: path });
  expect(reason(join(folder, 'src/new.ts'))).toBeNull();
  expect(reason('src/new.ts', 'Edit')).toBeNull();
  expect(reason('..data.txt')).toBeNull();
  for (const path of ['/etc/hosts', '../other.txt', join(folder, 'link/hosts'), join(folder, 'link/new/file')]) {
    expect(reason(path)).toContain('outside');
  }
  expect(reason('.git/hooks/pre-commit')).toContain('Git');
  expect(reason('/etc/hosts', 'Read')).toBeNull();
});

test('steps have readable titles, and an approval shows all of the change', () => {
  const file_path = join(folder, 'src/a.ts');
  expect(describeTool(folder, 'Read', { file_path })).toMatchObject({ action: 'read', title: 'Read a file', detail: 'src/a.ts' });
  expect(describeTool(folder, 'Edit', { file_path, old_string: 'a\nb', new_string: 'c' }).full).toBe('src/a.ts\n\n- a\n- b\n+ c');
  expect(describeTool(folder, 'Bash', { command: 'ls', description: 'List files' })).toMatchObject({ title: 'List files', detail: 'ls' });
  expect(describeTool(folder, 'Bash', { command: 'ls', dangerouslyDisableSandbox: true }).title).toContain('outside the sandbox');
  expect(describeTool(folder, 'SomethingNew', {})).toMatchObject({ title: 'SomethingNew' });
});

test('output is text, and very long output is cut', () => {
  expect(outputOf('')).toBeNull();
  expect(outputOf([{ type: 'text', text: 'one' }, { type: 'image' }])).toBe('one\n[image]');
  expect(outputOf('x'.repeat(30_000))).toMatch(/10000 more characters$/);
});
