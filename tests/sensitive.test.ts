import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import type { Host } from '../src/plugin-api/index.ts';
import { keyIn, sensitiveIn } from '../src/plugins/git/sensitive.ts';
import { git, gitIn, project } from './worktree-client.ts';

const host = { git: (top: string, args: string[]) => Promise.resolve(gitIn(top, ...args)) } as unknown as Host;
async function found(files: Record<string, string>, env = {}) {
  const before = git('rev-parse', 'HEAD');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  git('add', '-Af');
  git('commit', '-qm', 'x');
  return sensitiveIn(host, project, before, git('rev-parse', 'HEAD'), env);
}

test('places that start something, and files for keys, are found', async () => {
  for (const path of ['.github/workflows/ci.yml', '.husky/pre-commit', 'sub/CLAUDE.md', '.vscode/tasks.json', '.npmrc', '.env.local', 'cert.pem', '.gitattributes', 'Jenkinsfile']) expect(await found({ [path]: `${path}\n` }), path).toContain(path);
  expect(await found({ 'package.json': '{\n  "postinstall": "x"\n}\n' })).toContain('installs the project');
  expect(await found({ 'src/hook.ts': 'x\n', 'sub/package.json': '{\n  "test": "x"\n}\n', 'docs/keys.md': 'How keys work.\n' })).toBeNull();
});

test('a key is found, also when a line tries to look like the head of a diff', async () => {
  const key = `ghp_${'a1'.repeat(16)}`;
  expect(await found({ 'a.txt': `${key}\n` })).toContain('looks like a key');
  expect(await found({ 'b.txt': `++ b/x\n++ ${key}\n` })).toContain('looks like a key');
  expect(await found({ 'c.txt': 'my-own-value-1\n' }, { MY_TOKEN: 'my-own-value-1' })).toBe('the value of MY_TOKEN on your computer');
  expect(keyIn(Buffer.from('my-own-value-1').toString('base64'), { MY_TOKEN: 'my-own-value-1' })).toContain('MY_TOKEN');
  for (const text of ['PASSWORD=mice-and-cheese', 'Authorization: Bearer abcdefgh12345678', 'https://ada:mice-and-cheese@example.com']) expect(keyIn(text, {}), text).toContain('looks like a key');
  expect(keyIn('The token is read once, and the key of the map stays.', {})).toBeNull();
  expect(keyIn('Nothing special, /usr/bin and 12345678.', { SSH_KEY: '/usr/bin', A_TOKEN: '12345678' })).toBeNull();
});
