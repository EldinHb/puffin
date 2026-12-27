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

test('in files a value that is as random as a real one is found, and what code is full of is not', async () => {
  const random = 'q7Lp2vXz9KdR4mWs';
  const real = [
    `headers: { Authorization: "Bearer ${random}" }`, `curl -H 'authorization: bearer ${random}'`, `password: "${random}"`, `const apiKey = '${random}';`, `{ "client_secret": "${random}" }`, `DB_PASSWORD=${random}`, `  db-password: ${random}`, `export MY_TOKEN=${random}`, `:token => "${random}"`,
    'DATABASE_URL=postgres://ada:mice-and-cheese@db.internal/garden',
  ];
  for (const [index, line] of real.entries()) expect(await found({ [`real-${index}.ts`]: `${line}\n` }), line).toContain('looks like a key');
  const noise = [
    "password: 'secret'", "password: 'correct-horse-battery'", 'token: string;', 'const token = await readTokenFromStore2(name);', 'headers: { Authorization: `Bearer ${token}` }', 'Authorization: Bearer <your-token-here-123>', "password: 'test-Password-12345'", 'const secret = process.env.CLIENT_SECRET_2024;',
    'API_KEY=your-api-key-goes-here1', 'PASSWORD=changeme1234567890', "const tokenPath = 'src/auth/token/v2';", "'password.reset.title': 'account.password.reset2',", 'The bearer of this letter may enter.', '<input type="password" name="password1" autocomplete="current-password">', "secretName: 'garden-database-credentials-2'", 'maxTokens: 200000,', 'https://example.com/a:b',
  ];
  expect(await found({ 'noise.ts': `${noise.join('\n')}\n` })).toBeNull();
  for (const line of noise) expect(await found({ 'one.ts': `${line}\n` }), line).toBeNull();
});
