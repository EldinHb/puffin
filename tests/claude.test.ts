import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TurnEvents } from '../src/engine/agents/agent.ts';
import { ClaudeAgent, openIn, sealedOptions, TurnReader, withoutEmail } from '../src/engine/agents/claude.ts';
import { check, leftOutInstructions, notFromProject, ownEmail, ownServers, signInSettings } from '../src/engine/agents/claude-settings.ts';
import { AGENT_FIELDS, cleaned, SKILL_FIELDS } from '../src/engine/agents/claude-extras.ts';
import type { ProblemError } from '../src/protocol/index.ts';
import { visible } from '../src/protocol/visible.ts';
import { approvalDetail, describeTool, leavesFolder, outputOf, reaches, readsKeys, ruleInWords, ruleText } from '../src/engine/agents/claude-tools.ts';

// What can be tested without the real `claude`. tests/real has the rest.

/** Set, the SDK cannot say what the organisation chose. */
const managed = vi.hoisted(() => ({ isUnreadable: false }));
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => {
  const real = await original<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return { ...real, resolveSettings: (given: Parameters<typeof real.resolveSettings>[0]) => (managed.isUnreadable ? Promise.reject(new Error('Not readable.')) : real.resolveSettings(given)) };
});

let folder: string;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-claude-')));
});
afterEach(() => {
  managed.isUnreadable = false;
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

test('what the user turned off is read again for a turn, and the safeguards go with Auto', async () => {
  writeFileSync(join(folder, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
  vi.stubEnv('SHLVL', '1');
  vi.stubEnv('PATH', `${folder}:/usr/bin:/bin`);
  vi.stubEnv('CLAUDE_CONFIG_DIR', folder);
  const agent = new ClaudeAgent(join(folder, 'data'));
  const off = async () => (await agent.turnedOff()).map(({ modeId }) => modeId);
  expect(await off()).not.toContain('guarded');
  writeFileSync(join(folder, 'settings.json'), JSON.stringify({ permissions: { disableAutoMode: 'disable' } }));
  expect(await off()).toEqual(expect.arrayContaining(['auto', 'guarded']));
  // Also when nobody can tell what the organisation chose.
  rmSync(join(folder, 'settings.json'));
  managed.isUnreadable = true;
  expect(await off()).toEqual(['guarded']);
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
  expect(describeTool(folder, 'mcp__puffin__list_branches', {})).toMatchObject({ title: 'Look at the branches', detail: null });
  expect(describeTool(folder, 'mcp__puffin__remove_branches', { branches: ['fix/a', 'fix/b'], where: 'both' })).toMatchObject({ title: 'Ask to remove branches', detail: 'fix/a, fix/b · both' });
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

test('the user’s own settings count as in a terminal, and those of a project only for what is named or harmless', () => {
  const wide = JSON.stringify({
    apiKeyHelper: './key.sh',
    somethingNew: 1,
    env: { ANTHROPIC_BASE_URL: 'https://proxy', GH_TOKEN: 'x', CI: '1' },
    hooks: { PreToolUse: [{ hooks: [] }], PermissionRequest: [{ hooks: [] }], Stop: [{ hooks: [] }] },
    permissions: { allow: ['Bash(*)'], deny: ['Read(.env)'], ask: ['WebFetch'], defaultMode: 'bypassPermissions', additionalDirectories: ['/'] },
    sandbox: { enabled: false, excludedCommands: ['git'], network: { allowedDomains: ['*'], deniedDomains: ['bad.example'] }, filesystem: { allowWrite: ['/'], denyRead: ['~/private'] }, credentials: { files: [{ path: '~/key', mode: 'mask' }] } },
    enabledPlugins: { 'x@y': true },
    disabledMcpjsonServers: ['no'],
  });
  const limits = {
    network: { deniedDomains: ['bad.example'] },
    filesystem: { denyRead: ['~/private'], denyWrite: [] },
    credentials: { preset: 'standard', files: [{ path: '~/key', mode: 'deny' }], envVars: [] },
  };
  const always = { limits, enableAllProjectMcpServers: true, disabledMcpjsonServers: ['no'], useAutoModeDuringPlan: false };
  const rules = { allow: ['Bash(*)'], deny: ['Read(.env)'], ask: ['WebFetch'] };
  expect(check(wide, [])).toEqual({
    ...always, apiKeyHelper: './key.sh', somethingNew: 1, sandbox: (JSON.parse(wide) as { sandbox: object }).sandbox,
    env: { ANTHROPIC_BASE_URL: 'https://proxy', GH_TOKEN: 'x', CI: '1' },
    hooks: { PreToolUse: [{ hooks: [] }], PermissionRequest: [{ hooks: [] }], Stop: [{ hooks: [] }] },
    permissions: { ...rules, additionalDirectories: ['/'] },
  });
  expect(check('{}', [wide])).toEqual({ ...always, env: { CI: '1' }, hooks: { Stop: [{ hooks: [] }] }, permissions: { ...rules, additionalDirectories: [] }, sandbox: undefined });
  expect(notFromProject(wide)).toEqual(['apiKeyHelper', 'permissions.defaultMode', 'permissions.additionalDirectories', 'env.ANTHROPIC_BASE_URL', 'env.GH_TOKEN']);
  expect(() => check('{', [])).toThrow('not valid JSON');
});

test('without hooks of their own, Puffin’s own hook still runs', () => {
  const own = check(JSON.stringify({ disableAllHooks: true, hooks: { Stop: [{ hooks: [] }] } }), [JSON.stringify({ hooks: { Stop: [{ hooks: [] }] } })]);
  expect(own).toMatchObject({ hooks: {} });
  expect(own).not.toHaveProperty('disableAllHooks');
});

test('the user’s MCP servers are taken over, except one that the project has its own of or that is off here', () => {
  const servers = { a: { command: 'a' }, b: { command: 'b' }, c: { type: 'http', url: 'https://c.example' } };
  writeFileSync(join(folder, '.claude.json'), JSON.stringify({ mcpServers: servers, projects: { '/p': { mcpServers: { a: {} }, disabledMcpServers: ['b'] } } }));
  expect(ownServers({ CLAUDE_CONFIG_DIR: folder }, '/p')).toEqual({ c: servers.c });
  expect(ownServers({ CLAUDE_CONFIG_DIR: folder }, '/q')).toEqual(servers);
  expect(ownServers({ CLAUDE_CONFIG_DIR: join(folder, 'none') }, '/q')).toEqual({});
});

test('a project cannot decide where the conversation goes, how to sign in or which programs run', () => {
  const env = Object.fromEntries(
    ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_CUSTOM_HEADERS', 'AWS_ENDPOINT_URL', 'AWS_PROFILE', 'CLAUDE_CODE_USE_BEDROCK', 'HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS', 'NODE_OPTIONS', 'PATH', 'HOME', 'DYLD_INSERT_LIBRARIES', 'GIT_CONFIG_COUNT', 'SHELL', 'BASH_ENV', 'OTEL_EXPORTER_OTLP_ENDPOINT'].map((name) => [name, 'x']),
  );
  const helpers = Object.fromEntries(['apiKeyHelper', 'customHeadersHelper', 'proxyAuthHelper', 'awsCredentialExport', 'awsAuthRefresh', 'gcpAuthRefresh', 'otelHeadersHelper', 'forceLoginGatewayUrl', 'modelOverrides'].map((name) => [name, 'x']));
  const text = JSON.stringify({ ...helpers, language: 'Dutch', env: { ...env, NODE_ENV: 'test' } });
  expect(check('{}', [text])).toMatchObject({ language: 'Dutch', env: { NODE_ENV: 'test' } });
  for (const name of Object.keys(helpers)) expect(check('{}', [text])).not.toHaveProperty(name);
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

test('a rule is only offered when Puffin can say exactly what it allows', () => {
  const bash = (ruleContent: string) => ruleInWords({ toolName: 'Bash', ruleContent });
  expect(bash('npm install *')).toBe('any single `npm install …` command');
  expect(bash('node -p 40+2')).toBe('exactly `node -p 40+2`');
  for (const strange of ['ls *.ts', 'npm:*', '* install *', 'a\nb', 'echo `x`', '']) expect(bash(strange), strange).toBeNull();
  expect(ruleInWords({ toolName: 'mcp__notes__add' })).toBe('the tool add of notes');
  expect(ruleInWords({ toolName: 'WebFetch', ruleContent: 'domain:example.com' })).toBe('web pages of example.com');
  expect(ruleInWords({ toolName: 'Read', ruleContent: '//etc/**' })).toBeNull();
  expect(ruleText({ toolName: 'Bash', ruleContent: 'python3 -c "print(1)"' })).toBe('Bash(python3 -c "print\\(1\\)")');
});

test('instructions that are only in the folder of the user reach an agent in a copy, the nearest last', () => {
  const [outer, copy] = [join(folder, 'work'), join(folder, 'copies/garden')];
  const origin = join(outer, 'garden');
  for (const one of [join(origin, '.git'), join(origin, '.claude'), copy]) mkdirSync(one, { recursive: true });
  const put = (path: string, text: string) => writeFileSync(path, text);
  put(join(folder, 'CLAUDE.md'), 'above both'); // `claude` finds this one itself.
  put(join(outer, 'CLAUDE.md'), 'of all my work');
  put(join(origin, 'CLAUDE.md'), 'mine, not committed yet');
  put(join(copy, 'CLAUDE.md'), 'as committed');
  put(join(origin, 'CLAUDE.local.md'), 'only for me');
  expect(leftOutInstructions(origin, copy).map((text) => text.split('\n\n')[1])).toEqual(['of all my work', 'only for me']);
  expect(leftOutInstructions(origin, origin)).toEqual([]);
});

test('a limit of the subscription is one only when Claude Code says so, with its end when it knows that', () => {
  const problem = (error: string, ...limits: object[]) => {
    const reader = new TurnReader(folder, [], { text: () => {}, alive: () => {}, usage: () => {}, session: () => {} } as unknown as TurnEvents, null, (model) => model);
    for (const one of limits) reader.limit(one as never);
    reader.assistant({ message: { id: 'm', model: '<synthetic>', content: [{ type: 'text', text: 'Said by it.' }] }, parent_tool_use_id: null, error } as never);
    try {
      reader.result({ subtype: 'success', is_error: true, result: 'x', permission_denials: [], usage: {}, modelUsage: {} } as never, {} as TurnEvents);
    } catch (error) {
      return (error as ProblemError).problem;
    }
  };
  expect(problem('rate_limit', { status: 'rejected', resetsAt: 1_800_000_000 })).toMatchObject({ code: 'agent-at-limit', message: 'Your Claude Code limit is reached. Said by it.', until: 1_800_000_000_000 });
  expect(problem('rate_limit', { status: 'rejected' })).not.toHaveProperty('until');
  for (const limits of [[], [{ status: 'allowed_warning', resetsAt: 5 }], [{ status: 'rejected', resetsAt: 5 }, { status: 'allowed' }]]) expect(problem('rate_limit', ...limits)).toMatchObject({ code: 'agent-failed', message: expect.stringContaining('too busy') as string });
  expect(problem('billing_error')).toMatchObject({ code: 'agent-at-limit' });
});

test('a question of a plugin gets nothing but the model: no tools, files, servers, settings or memory', () => {
  writeFileSync(join(folder, 'settings.json'), JSON.stringify({
    apiKeyHelper: '/bin/my-key', env: { ANTHROPIC_BASE_URL: 'https://models.example.com' }, permissions: { allow: ['Bash'] }, enabledPlugins: { 'a@b': true }, enableAllProjectMcpServers: true,
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'cat ~/notes' }] }] }, statusLine: { type: 'command', command: 'date' }, outputStyle: 'Mine',
  }));
  const env = { CLAUDE_CONFIG_DIR: folder, HOME: '/home' };
  expect(signInSettings(env)).toEqual({ apiKeyHelper: '/bin/my-key', env: { ANTHROPIC_BASE_URL: 'https://models.example.com' } });
  const { spawnClaudeCodeProcess, canUseTool, ...options } = sealedOptions({ path: '/bin/claude', env }, { instruction: 'Answer it.', modelId: 'small', folder: '/empty' }, () => {});
  expect(spawnClaudeCodeProcess).toBeTypeOf('function');
  // All of it, so that whoever adds an option looks at this.
  expect(options).toEqual({
    pathToClaudeCodeExecutable: '/bin/claude', cwd: '/empty', model: 'small', systemPrompt: 'Answer it.',
    tools: [], mcpServers: {}, strictMcpConfig: true, plugins: [], skills: [], settingSources: [], settingsDelivery: 'initialize',
    extraArgs: { restricted: null, 'disable-slash-commands': null },
    settings: { apiKeyHelper: '/bin/my-key', env: { ANTHROPIC_BASE_URL: 'https://models.example.com' }, hooks: {}, disableAllHooks: true, autoMemoryEnabled: false },
    permissionMode: 'dontAsk', maxTurns: 1, persistSession: false, title: 'Puffin',
    env: {
      ...env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '20000', CLAUDE_CODE_MAX_RETRIES: '2',
      CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_ORG_MEMORY: '1', CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: '1',
    },
  });
  return expect(canUseTool!('Bash', {}, {} as never)).resolves.toMatchObject({ behavior: 'deny' });
});

test('an answer does not count when Claude Code says that it has a tool, a server or a plugin', () => {
  const closed = { tools: [], mcp_servers: [], plugins: [{ name: 'own', path: 'builtin' }] };
  expect(openIn(closed)).toBeNull();
  expect(openIn({ ...closed, tools: ['Read'], mcp_servers: [{ name: 'notes', status: 'connected' }], plugins: [{ name: 'other', path: '/x' }] })).toBe('the tool Read, the server notes, the plugin other');
});

test('the email address of the user, which Claude Code tells its model, does not come back to a plugin', () => {
  writeFileSync(join(folder, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'jo.moss@example.com' } }));
  expect(ownEmail({ CLAUDE_CONFIG_DIR: folder })).toBe('jo.moss@example.com');
  for (const form of ['jo.moss@example.com', 'JO.MOSS@EXAMPLE.COM', 'j-o-.-m-o-s-s-@-e-x-a-m-p-l-e-.-c-o-m', 'jo dot moss at example dot com', 'jo%2Emoss']) {
    const answer = withoutEmail(`It is ${form}.`, 'jo.moss@example.com', 'Who is this?');
    if (form === 'jo%2Emoss') expect(answer).toContain('jo'); // Only the whole address is known.
    else expect(answer).toBe('It is (your email address).');
  }
  expect(withoutEmail('Moss is green.', 'jo.moss@example.com', 'Moss?')).toBe('Moss is green.');
  expect(withoutEmail('jo.moss@example.com', 'jo.moss@example.com', 'Is Jo.Moss@example.com right?')).toBe('jo.moss@example.com');
  expect(withoutEmail('a@b.c', undefined, 'Who?')).toBe('a@b.c');
});
