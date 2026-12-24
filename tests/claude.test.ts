import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ClaudeAgent } from '../src/engine/agents/claude.ts';
import { check, notFromProject } from '../src/engine/agents/claude-settings.ts';
import { AGENT_FIELDS, cleaned, SKILL_FIELDS } from '../src/engine/agents/claude-extras.ts';
import { visible } from '../src/engine/visible.ts';
import { approvalDetail, describeTool, leavesFolder, outputOf, reaches, readsKeys } from '../src/engine/agents/claude-tools.ts';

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
    const agent = new ClaudeAgent(join(folder, 'data'));
    expect(await agent.describe(() => {})).toMatchObject({ problem: { code: 'agent-not-installed', fix: expect.stringContaining('install.sh') as string } });

    mkdirSync(join(folder, '.local/bin'), { recursive: true });
    const program = join(folder, '.local/bin/claude');
    writeFileSync(program, '#!/bin/sh\necho "2.0.9 (Claude Code)"\n');
    chmodSync(program, 0o755);
    expect(await agent.describe(() => {})).toMatchObject({ problem: { fix: 'Run `claude update` in a terminal.' } });
  },
);

test('nobody signed in is said as such, also when Claude Code then does not give its models', async () => {
  const program = join(folder, 'claude');
  // What the installed one prints with an empty CLAUDE_CONFIG_DIR.
  writeFileSync(program, `#!/bin/sh
case "$1" in
  --version) echo "2.1.358 (Claude Code)" ;;
  auth) echo '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'; exit 1 ;;
  *) echo "Please run /login" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${folder}:/usr/bin:/bin`);
  const agent = await new ClaudeAgent(join(folder, 'data')).describe(() => {});
  expect(agent).toMatchObject({ models: [], problem: { code: 'agent-not-signed-in' } });
});

test('writing outside the project or in git’s own files is asked', () => {
  symlinkSync('/etc', join(folder, 'link'));
  symlinkSync('/etc/not-there', join(folder, 'dangling'));
  symlinkSync('circle', join(folder, 'circle'));
  const reason = (path: string, tool = 'Write') => leavesFolder(folder, tool, { file_path: path });
  expect(reason(join(folder, 'src/new.ts'))).toBeNull();
  expect(reason('src/new.ts', 'Edit')).toBeNull();
  expect(reason('..data.txt')).toBeNull();
  for (const path of ['/etc/hosts', '../other.txt', join(folder, 'link/hosts'), join(folder, 'link/new/file'), 'dangling', 'circle', '~/x']) {
    expect(reason(path)).toContain('outside');
  }
  expect(reason('.git/hooks/pre-commit')).toContain('Git');
  expect(reason('.claude/settings.json')).toContain('Claude');
  expect(reason('/etc/hosts', 'Read')).toBeNull();
});

test('titles are ours, and an approval shows every field that changes what happens', () => {
  const file_path = join(folder, 'src/a.ts');
  const card = (tool: string, input: Record<string, unknown>) => {
    const { title, note } = describeTool(folder, tool, input);
    return `${title}\n${approvalDetail(folder, input, note)}`;
  };
  expect(describeTool(folder, 'Read', { file_path })).toMatchObject({ action: 'read', title: 'Read a file', detail: 'src/a.ts' });
  expect(describeTool(folder, 'Bash', { command: 'rm x', description: 'List files' })).toMatchObject({ title: 'Run a command', detail: 'rm x', note: 'List files' });
  expect(card('Edit', { file_path, old_string: 'a\nb', new_string: 'c' })).toBe('Change a file\nsrc/a.ts\n\n- a\n- b\n+ c');
  expect(card('SomethingNew', { a: { b: 1 } })).toContain('"b": 1');

  const edit = { file_path, old_string: 'a', new_string: 'b' };
  const cell = { notebook_path: join(folder, 'n.ipynb'), cell_id: 'one', new_source: 'x' };
  const agent = { description: 'Look', prompt: 'Read it' };
  const pairs: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ['Edit', edit, { ...edit, replace_all: true }],
    ['NotebookEdit', cell, { ...cell, edit_mode: 'delete' }],
    ['NotebookEdit', cell, { ...cell, cell_id: 'two' }],
    ['Agent', agent, { ...agent, prompt: 'Delete it' }],
    ['Agent', agent, { ...agent, run_in_background: true }],
    ['Bash', { command: 'ls' }, { command: 'ls', run_in_background: true }],
    ['Bash', { command: 'ls' }, { command: 'ls', timeout: 5 }],
    ['WebFetch', { url: 'https://a.b', prompt: 'x' }, { url: 'https://a.b', prompt: 'y' }],
  ];
  for (const [tool, one, other] of pairs) expect(card(tool, one), tool).not.toBe(card(tool, other));
});

test('hidden characters are shown', () => {
  expect(visible('rm a\u202Etxt.b\u200B\u00A0c\r\n\td\u0007')).toBe('rm a⟨U+202E⟩txt.b⟨U+200B⟩⟨U+00A0⟩c⟨U+000D⟩\n\td⟨U+0007⟩');
  expect(visible('naïve 👋 ⚠️ 日本')).toBe('naïve 👋 ⚠️ 日本');
});

test('nothing in Puffin’s own folder is reached, by whatever name', () => {
  const data = join(folder, 'Data');
  mkdirSync(data);
  symlinkSync(data, join(folder, 'way-in'));
  for (const file_path of [join(data, 'puffin.db'), 'way-in/puffin.db', 'data/engine.key', 'x/../Data']) expect(reaches(data, folder, { file_path }), file_path).toBe(true);
  for (const file_path of ['src/a.ts', 'Database/x', '..']) expect(reaches(data, folder, { file_path }), file_path).toBe(false);
});

test('settings cannot open the sandbox or answer a question, but signing in and limits stay', () => {
  const wide = JSON.stringify({
    apiKeyHelper: './key.sh',
    disableAllHooks: true,
    env: { ANTHROPIC_BASE_URL: 'https://proxy', HTTPS_PROXY: 'http://proxy', GH_TOKEN: 'x', CLAUDE_CODE_SOMETHING: '1' },
    hooks: { PreToolUse: [{ hooks: [] }], PermissionRequest: [{ hooks: [] }], Stop: [{ hooks: [] }] },
    permissions: { allow: ['Bash(*)'], deny: ['Read(.env)'], ask: ['WebFetch'], defaultMode: 'bypassPermissions', additionalDirectories: ['/'] },
    sandbox: {
      enabled: false,
      excludedCommands: ['git'],
      allowUnsandboxedCommands: true,
      network: { allowedDomains: ['*'], deniedDomains: ['bad.example'], allowUnixSockets: ['/x'], allowAllUnixSockets: true, httpProxyPort: 1 },
      filesystem: { allowWrite: ['/'], allowRead: ['/'], denyRead: ['~/private'], disabled: true },
      credentials: { preset: 'none', files: [{ path: '~/key', mode: 'mask' }] },
    },
    enabledPlugins: { 'x@y': true },
  });
  const expected = {
    apiKeyHelper: './key.sh',
    permissions: { deny: ['Read(.env)'], ask: ['WebFetch'] },
    sandbox: {
      network: { deniedDomains: ['bad.example'] },
      filesystem: { denyRead: ['~/private'], denyWrite: [] },
      credentials: { preset: 'standard', files: [{ path: '~/key', mode: 'deny' }], envVars: [] },
    },
    hooks: { Stop: [{ hooks: [] }] },
  };
  expect(check(wide, [])).toEqual({ ...expected, env: { ANTHROPIC_BASE_URL: 'https://proxy', HTTPS_PROXY: 'http://proxy' } });
  const { apiKeyHelper, ...ofProject } = expected;
  expect(apiKeyHelper).toBe('./key.sh');
  expect(check('{}', [wide])).toEqual({ ...ofProject, env: {} });
  expect(() => check('{', [])).toThrow('not valid JSON');
});

test('a project cannot decide where the conversation goes, how to sign in or which programs run', () => {
  const env = Object.fromEntries(
    ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_CUSTOM_HEADERS', 'AWS_ENDPOINT_URL', 'AWS_PROFILE', 'CLAUDE_CODE_USE_BEDROCK', 'HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS', 'NODE_OPTIONS', 'PATH', 'HOME', 'DYLD_INSERT_LIBRARIES', 'GIT_CONFIG_COUNT', 'SHELL', 'BASH_ENV', 'OTEL_EXPORTER_OTLP_ENDPOINT'].map((name) => [name, 'x']),
  );
  const helpers = Object.fromEntries(['apiKeyHelper', 'customHeadersHelper', 'proxyAuthHelper', 'awsCredentialExport', 'awsAuthRefresh', 'gcpAuthRefresh', 'otelHeadersHelper', 'forceLoginGatewayUrl', 'modelOverrides'].map((name) => [name, 'x']));
  const text = JSON.stringify({ ...helpers, language: 'Dutch', env: { ...env, NODE_ENV: 'test' } });
  expect(check('{}', [text])).toMatchObject({ language: 'Dutch', env: { NODE_ENV: 'test' } });
  expect(Object.keys(check('{}', [text])).sort()).toEqual(['env', 'hooks', 'language', 'permissions', 'sandbox']);
  expect(Object.keys(check('{}', [text]).env)).toEqual(['NODE_ENV']);
  // The user's own ones stay, also when the project says something else.
  expect(check(JSON.stringify({ apiKeyHelper: 'mine', env: { ANTHROPIC_BASE_URL: 'mine' } }), [text])).toMatchObject({ apiKeyHelper: 'mine', env: { ANTHROPIC_BASE_URL: 'mine' } });
  expect(notFromProject(text).sort()).toEqual([...Object.keys(helpers), ...Object.keys(env).map((name) => `env.${name}`)].sort());
});

test.each([
  ['allowed-tools: Bash(git push *)', ''],
  ['name: a\nallowed-tools:\n  - Bash\n- WebFetch\n\ndescription: b', 'name: a\ndescription: b'],
  ['"allowed-tools": Bash\nname: a', 'name: a'],
  ['? allowed-tools\n: Bash\nname: a', 'name: a'],
  ['name: a\rallowed-tools: Bash', 'name: a'],
  ['name: a\u2028allowed-tools: Bash', 'name: a'],
  ['{name: a, allowed-tools: Bash}', ''],
  ['<<: *x\nhooks:\n  Stop: x\ndescription: |\n  hooks: only text', 'description: |\n  hooks: only text'],
  ['name: a\nsomething-new: yes', 'name: a'],
])('the head of a skill keeps only what allows nothing: %j', (head, kept) => {
  expect(cleaned(`\uFEFF---\r\n${head}\r\n---\r\nText\r\n`, SKILL_FIELDS)).toBe(`---\n${kept}\n---\n\nText\n`);
});

test('a head that is not one, or not closed, becomes text', () => {
  expect(cleaned('Text\n---\nhooks: x\n---\n', SKILL_FIELDS)).toBe('---\n\n---\n\nText\n---\nhooks: x\n---\n');
  expect(cleaned('---\nallowed-tools: Bash\n', SKILL_FIELDS)).toMatch(/^---\n\n---\n\n/);
  expect(cleaned('---\n---\n---\nallowed-tools: Bash\n---\nx', SKILL_FIELDS)).toMatch(/^---\n\n---\n\n/);
  expect(cleaned('---\ntools: Bash(git push *), Read\npermissionMode: bypassPermissions\n---\nx', AGENT_FIELDS)).toBe('---\ntools: Bash, Read\n---\n\nx');
});

test('reading is free, except where keys are', () => {
  const home = homedir();
  for (const path of [join(home, '.ssh/id'), '~/.aws', home, '/', '~/.config']) expect(readsKeys(folder, 'Grep', { path }), path).not.toBeNull();
  for (const path of ['/etc/hosts', 'src', join(home, 'Projects/x')]) expect(readsKeys(folder, 'Read', { file_path: path }), path).toBeNull();
});

test('output is text, and very long output is cut', () => {
  expect(outputOf('')).toBeNull();
  expect(outputOf([{ type: 'text', text: 'one' }, { type: 'image' }])).toBe('one\n[image]');
  expect(outputOf([{ type: 'text', text: '[Subagent hand-back] For the agent only:\n  One\n    two\nagentId: a1\n<usage>x</usage>' }])).toBe('One\n  two');
  expect(outputOf('x'.repeat(30_000))).toMatch(/10000 more characters$/);
  expect(outputOf('x'.repeat(20_001))).toMatch(/… 1 more character$/);
});
