import { expect, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { GitHubStandIn, type Pull, type Repo } from '../github.ts';
import { test, type RealApp } from './app.ts';
import { standInsOf } from './closed.ts';
import { bash, type Asked, type Call } from './scripted-model.ts';

// The branches of a chat through the window, on real copies: real git, bare repositories beside it as the remotes, a script in
// place of the model and a stand-in for GitHub. After each step the folder of the user is as it was, but for what the step is for.

const COMMIT = 'mcp__puffin__propose_commit_message';
const PULL = 'mcp__puffin__propose_pull_request';

/** In a chat of its own with one or two copies. "MAKE heat.js 20 fix/heat": the agent writes that number into the file, and proposes this name for a branch. In both repositories with "BOTH". */
const scriptIn = (copies: string) => ({ text, tools }: Asked): Call[] | string => {
  const at = text.lastIndexOf('MAKE ');
  const [, file, value, branch, both] = /^MAKE (\S+) (\d+) ([\w/-]+)( BOTH)?/.exec(text.slice(at))!;
  const done = text.slice(at).split('"type":"tool_result"').length - 1;
  if (tools.includes(PULL)) return text.slice(at).includes(`"name":"${PULL}"`) ? 'Proposed.' : [{ name: PULL, input: { title: `Set ${file}`, text: 'It was wrong.' } }];
  const write = (to: string) => bash(`echo 'exports.value = ${value};' > ${to}`);
  if (done === 0) return both ? copiesIn(copies).map((copy) => write(join(copy, file!))) : [write(file!)];
  return done === 1 && tools.includes(COMMIT) && !both ? [{ name: COMMIT, input: { message: `Set ${file} to ${value}`, branch } }] : 'Done with it.';
};

const copiesIn = (folder: string) => readdirSync(folder).flatMap((chat) => readdirSync(join(folder, chat)).map((name) => join(folder, chat, name))).filter((one) => existsSync(join(one, '.git')));

const git = (folder: string, ...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: 'pipe' }).trimEnd();
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** All that is of the user in a repository: files, index, stash, settings, where they are, and each branch. */
function ofUser(folder: string) {
  const files = (at: string): string[] => readdirSync(at, { withFileTypes: true }).flatMap((one) => (one.name === '.git' ? [] : one.isDirectory() ? files(join(at, one.name)) : [join(at, one.name)]));
  return {
    files: Object.fromEntries(files(folder).map((path) => [relative(folder, path), `${lstatSync(path).mode} ${hash(path)}`])),
    index: hash(join(folder, '.git/index')),
    head: readFileSync(join(folder, '.git/HEAD'), 'utf8'),
    stash: git(folder, 'stash', 'list', '--format=%H %gs'),
    settings: readFileSync(join(folder, '.git/config'), 'utf8'),
    branches: Object.fromEntries(git(folder, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads', 'refs/tags').split('\n').map((line) => line.split(' ') as [string, string])),
  };
}

class Garden {
  page!: Page;
  github!: GitHubStandIn;
  repo!: Repo;
  /** Somebody else's folder of the same repository. */
  readonly other: string;
  private before = new Map<string, ReturnType<typeof ofUser>>();

  constructor(readonly real: RealApp) {
    this.other = join(real.home, 'other');
  }

  get project() {
    return this.real.project;
  }

  async open(folders = [this.project]) {
    const { home, project } = this.real;
    mkdirSync(join(home, 'xdg/git'), { recursive: true }); // Git reads this beside the settings of the user, which stay as they are.
    await this.real.openScripted(scriptIn(`${this.real.data}-copies`), {}, { XDG_CONFIG_HOME: join(home, 'xdg') });
    this.github = await GitHubStandIn.start(standInsOf(home));
    this.github.settings = ['--file', join(home, 'xdg/git/config')];
    for (const [at, folder] of folders.entries()) {
      const name = at ? 'garden/web' : 'garden/greenhouse';
      const repo = this.github.add(home, name);
      if (!at) this.repo = repo;
      git(folder, 'push', '-q', repo.git, 'main');
      if (folder === project) git(folder, 'remote', 'remove', 'origin');
      git(folder, 'remote', 'add', 'origin', `git@github.com:${name}.git`);
      // As after a clone.
      git(folder, 'update-ref', 'refs/remotes/origin/main', 'main');
      git(folder, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
      this.busy(folder);
    }
    git(home, 'clone', '-q', '-b', 'main', this.repo.git, this.other);
    for (const [name, value] of [['user.name', 'Noor'], ['user.email', 'noor@localhost']] as const) git(this.other, 'config', name, value);
    const projects = [];
    for (const folder of folders.toReversed()) projects.unshift(await this.real.ask('addProject', { folder }));
    const all = projects.map(({ projectId }) => this.real.repository(projectId));
    for (const { id, brings } of all) await this.real.ask('trustRepository', { repositoryId: id, brings });
    if (all.length > 1) await this.real.ask('updateProject', { projectId: projects[0]!.projectId, repositories: all.map(({ id }) => ({ repositoryId: id, access: 'change' as const })) });
    this.page = await this.real.app!.firstWindow();
    await this.page.reload();
    for (const folder of folders) this.before.set(folder, ofUser(folder));
  }

  /** The user is in the middle of something: a stash, staged changes, changes that are not staged, and a new file. */
  private busy(folder: string) {
    writeFileSync(join(folder, 'notes.txt'), 'one\n');
    writeFileSync(join(folder, 'plan.txt'), 'one\n');
    git(folder, 'add', '.');
    git(folder, 'commit', '-qm', 'Notes');
    git(folder, 'push', '-q', this.gitOf(folder), 'main');
    git(folder, 'update-ref', 'refs/remotes/origin/main', 'main');
    writeFileSync(join(folder, 'notes.txt'), 'stashed\n');
    git(folder, 'stash', '-q');
    writeFileSync(join(folder, 'plan.txt'), 'staged\n');
    git(folder, 'add', 'plan.txt');
    writeFileSync(join(folder, 'plan.txt'), 'staged, and then changed\n');
    writeFileSync(join(folder, 'notes.txt'), 'not staged\n');
    writeFileSync(join(folder, 'mine.txt'), 'new\n');
  }

  gitOf = (folder: string) => this.github.repos.get(folder === this.project ? 'garden/greenhouse' : 'garden/web')!.git;

  /** Everything is as at the last look, but for these branches. */
  same(what: string, moved: string[] = [], folder = this.project) {
    const now = ofUser(folder);
    const but = (one: ReturnType<typeof ofUser>) => ({ ...one, branches: Object.fromEntries(Object.entries(one.branches).filter(([name]) => !moved.includes(name))) });
    expect(but(now), what).toEqual(but(this.before.get(folder)!));
    for (const name of moved) expect(now.branches[name], `${what}: ${name} moved`).not.toBe(this.before.get(folder)!.branches[name]);
    this.before.set(folder, now);
  }

  /** The first push of a branch notes in the settings of git where it goes, as `git push -u` does, and nothing else. */
  noted(branch: string) {
    const before = this.before.get(this.project)!;
    before.settings += `[branch "${branch}"]\n\tremote = origin\n\tmerge = refs/heads/${branch}\n`;
  }

  /** What the user did themselves. */
  mine(does: () => void, folder = this.project) {
    does();
    this.before.set(folder, ofUser(folder));
  }

  get view(): Locator {
    return this.page.locator('.content[data-focus]');
  }
  get chip(): Locator {
    return this.page.locator('.branchchip');
  }
  get list(): Locator {
    return this.page.getByRole('dialog', { name: 'Your next message goes on with' });
  }
  get panel(): Locator {
    return this.page.getByRole('region', { name: 'Branches of this chat' });
  }
  get name(): Locator {
    return this.view.getByRole('textbox', { name: 'New branch' });
  }
  card = (name: string, of?: string) => (of ? this.panel.getByRole('region', { name: of, exact: true }) : this.panel).getByRole('region', { name, exact: true });

  async look(name: string) {
    if (process.env.PUFFIN_SHOTS) await this.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/real branches ${name}.png` });
  }

  /** After what stands there has stood there long enough to be read. */
  async press(name: string, where = this.view) {
    const button = where.getByRole('button', { name, exact: true }).last();
    await expect(button).toBeVisible({ timeout: 30_000 });
    await this.page.waitForTimeout(600);
    await button.click();
  }

  /** Another message, until its result can be accepted with this button. */
  async make(what: string, button: string) {
    const box = this.view.getByRole('textbox', { name: 'Message' });
    await box.fill(`MAKE ${what}`);
    await box.press('Enter');
    await expect(this.view.locator('.bubble').last()).toHaveText(`MAKE ${what}`, { timeout: 30_000 }); // It waits until the chat stands where it goes on.
    await expect(this.view.getByRole('button', { name: button, exact: true })).toBeVisible({ timeout: 40_000 });
  }

  async accepted(name: string) {
    await expect(this.view.locator('.accepted').last()).toContainText(name, { timeout: 30_000 });
    await expect(this.view.getByRole('textbox', { name: 'New branch' })).toHaveCount(0);
  }

  async choose(name: string) {
    await this.chip.click();
    await this.list.locator('.pick', { hasText: name }).click();
  }

  /** The panel, with the chat in view after it. */
  async openPanel() {
    await this.choose('Branches of this chat');
    await expect(this.panel).toBeVisible();
  }
  async toChat() {
    await this.page.locator('#side [data-chat]').first().click();
    await expect(this.view.getByRole('textbox', { name: 'Message' })).toBeVisible();
  }

  /** The first work of the chat is on a new branch, and from there in a pull request. */
  async withPull(): Promise<Pull> {
    await this.make('heat.js 20 fix/heat', 'Accept into a new branch');
    await this.press('Accept into a new branch');
    await this.accepted('fix/heat');
    await this.press('Make a pull request');
    await this.press('Look at it', this.view.locator('.proposal'));
    await this.press('Open pull request');
    await expect(this.view).toContainText('The pull request is open', { timeout: 20_000 });
    await this.toChat();
    return this.repo.pulls.at(-1)!;
  }

  /** Somebody else commits this on a branch, and pushes. */
  theyPush(branch: string, file: string, text: string) {
    git(this.other, 'fetch', '-q');
    git(this.other, 'switch', '-q', '-C', branch, `origin/${branch}`);
    writeFileSync(join(this.other, file), text);
    git(this.other, 'add', '.');
    git(this.other, 'commit', '-qm', `Noor changes ${file}`);
    git(this.other, 'push', '-q', 'origin', branch);
  }

  /** The user commits this on a branch that is not open. */
  iCommit(branch: string, file: string, text: string) {
    const place = join(this.real.home, 'mine');
    git(this.project, 'worktree', 'add', '-q', place, branch);
    writeFileSync(join(place, file), text);
    git(place, 'add', '.');
    git(place, 'commit', '-qm', `I change ${file}`);
    git(this.project, 'worktree', 'remove', place);
  }

  tip = (branch: string) => git(this.project, 'rev-parse', branch);
  there = (branch: string) => git(this.repo.git, 'rev-parse', branch);
  has = (at: string, file: string) => git(this.project, 'ls-tree', '--name-only', at, file) === file;
}

async function inGarden(real: RealApp, folders: string[] | undefined, does: (garden: Garden) => Promise<void>) {
  test.setTimeout(240_000);
  const garden = new Garden(real);
  try {
    await garden.open(folders);
    await does(garden);
  } catch (error) {
    await garden.look(`failed ${test.info().title.slice(0, 40)}`);
    throw error;
  } finally {
    garden.github?.stop();
  }
}

test('results go to the branch of the chat, something separate does not have them, and what builds on it cannot leave', async ({ real }) => {
  await inGarden(real, undefined, async (garden) => {
    const { project } = garden;
    const main = garden.tip('main');

    await garden.make('heat.js 20 fix/heat', 'Accept into a new branch');
    await expect(garden.name).toHaveValue('fix/heat');
    garden.same('a result');
    await garden.press('Accept into a new branch');
    await garden.accepted('Accepted into the new branch fix/heat');
    garden.same('accepted into a new branch', ['fix/heat']);
    expect(git(project, 'show', 'fix/heat:heat.js')).toBe('exports.value = 20;');
    expect(garden.tip('fix/heat~1')).toBe(main);
    await expect(garden.chip).toContainText('fix/heat');

    await garden.make('heat.js 21 other/name', 'Accept into fix/heat');
    await garden.look('second result');
    await garden.press('Accept into fix/heat');
    await garden.accepted('Accepted into fix/heat');
    garden.same('accepted into that branch', ['fix/heat']);
    expect(garden.tip('fix/heat~2')).toBe(main);

    // Something separate begins at main again.
    await garden.choose('Start something separate');
    await expect(garden.chip).toContainText('New branch, from main');
    garden.same('something separate');
    await garden.make('map.js 1 try/map', 'Accept into a new branch');
    await expect(garden.name).toHaveValue('try/map');
    await garden.press('Accept into a new branch');
    await garden.accepted('Accepted into the new branch try/map');
    garden.same('a second branch', ['try/map']);
    expect(garden.tip('try/map~1')).toBe(main);
    expect(garden.has('try/map', 'heat.js')).toBe(false);

    // Back to the first, undone, and back again.
    await garden.choose('fix/heat');
    await expect(garden.page.locator('.snack')).toContainText('Your next message goes on with fix/heat');
    await expect(garden.chip).toContainText('fix/heat');
    await garden.page.locator('.snack').getByRole('button', { name: /^Undo/ }).click();
    await expect(garden.chip).toContainText('try/map');
    await garden.choose('fix/heat');
    await expect(garden.chip).toContainText('fix/heat');
    garden.same('there and back');

    // This work needs what is on fix/heat.
    await garden.make('heat.js 22 fix/warmer', 'Accept into fix/heat');
    await garden.choose('try/map');
    await expect(garden.list.getByRole('alert')).toContainText('This work needs fix/heat');
    await garden.look('refused');
    garden.same('refused');
    await garden.press('Accept it into a new branch', garden.list);
    await expect(garden.name).toHaveValue('fix/warmer');
    await expect(garden.name).toBeFocused();
    await expect(garden.view.locator('.result').last()).toContainText('It has the commits of fix/heat too.');
    await garden.press('Accept into a new branch');
    await garden.accepted('Accepted into the new branch fix/warmer');
    garden.same('builds on it', ['fix/warmer']);
    expect(garden.tip('fix/warmer~1')).toBe(garden.tip('fix/heat'));
    expect(git(project, 'show', 'fix/warmer:heat.js')).toBe('exports.value = 22;');

    await garden.openPanel();
    for (const name of ['fix/heat', 'try/map', 'fix/warmer']) await expect(garden.card(name)).toBeVisible();
    await expect(garden.card('fix/warmer')).toContainText('Goes on here');
    await garden.look('three');
    garden.same('all of it');
  });
});

test('accepted commits go to the pull request, also those that the user made, and after the merge nothing more does', async ({ real }) => {
  await inGarden(real, undefined, async (garden) => {
    const { project } = garden;
    const pull = await garden.withPull();
    garden.noted('fix/heat');
    garden.same('a pull request', ['fix/heat']);
    expect(garden.there('fix/heat')).toBe(garden.tip('fix/heat'));

    await garden.make('heat.js 21 x/y', 'Accept into fix/heat');
    await garden.press('Accept into fix/heat');
    await garden.accepted('Accepted into fix/heat');
    await garden.press(`Push it to pull request ${pull.number}`);
    const asks = garden.page.getByRole('dialog', { name: `Push 1 commit to pull request ${pull.number}?` });
    await expect(asks).toContainText('Set heat.js to 21');
    expect(garden.there('fix/heat')).toBe(garden.tip('fix/heat~1'));
    await garden.press('Push', asks);
    await expect.poll(() => garden.there('fix/heat')).toBe(garden.tip('fix/heat'));
    garden.same('pushed', ['fix/heat']);

    // Of the user, on top of what the chat made.
    garden.mine(() => garden.iCommit('fix/heat', 'water.js', 'mine\n'));
    await garden.openPanel();
    const card = garden.card('fix/heat');
    await expect(card).toContainText('1 commit not pushed yet', { timeout: 20_000 });
    await expect(card).toContainText('I change water.js');
    await expect(card).toContainText('This commit was not made in this chat.');
    await garden.look('commits of the user');
    await garden.press(`Push it to pull request ${pull.number}`, card);
    await expect.poll(() => garden.there('fix/heat')).toBe(garden.tip('fix/heat'));
    await expect(card).not.toContainText('not pushed yet');
    garden.same('commits of the user pushed');

    // Merged on GitHub, with a real merge.
    git(garden.other, 'fetch', '-q');
    git(garden.other, 'merge', '-q', '--no-ff', '-m', 'Merge', 'origin/fix/heat');
    git(garden.other, 'push', '-q', 'origin', 'main');
    pull.state = 'MERGED';
    await garden.page.reload();
    await expect(card).toContainText('Merged. Start something separate for new work', { timeout: 20_000 });
    await garden.look('merged');
    const changed = garden.page.getByRole('region', { name: 'What changed in fix/heat' });
    await garden.press('What changed', card);
    await expect(changed).toContainText('2 files changed');
    await expect(changed).toContainText('compared with main');
    // The same when main here has the merge too.
    garden.mine(() => {
      git(project, 'fetch', '-q', garden.repo.git, 'main:refs/remotes/origin/main');
    });
    await garden.page.reload();
    await expect(changed).toContainText('2 files changed');
    await expect(changed).toContainText('water.js');
    await garden.look('what changed after the merge');
    garden.same('looked');

    // New work cannot go there, and begins at main.
    await garden.toChat();
    await garden.make('roof.js 1 fix/roof', 'Go on from main');
    await garden.look('result after the merge');
    await garden.press('Go on from main');
    await expect(garden.name).toHaveValue('fix/roof', { timeout: 30_000 });
    await garden.press('Accept into a new branch');
    await garden.accepted('Accepted into the new branch fix/roof');
    garden.same('after the merge', ['fix/roof']);
    expect(garden.has('fix/roof', 'roof.js')).toBe(true);

    // The user cleans up, and takes one away that the chat is on.
    garden.mine(() => git(project, 'branch', '-qD', 'fix/heat', 'fix/roof'));
    await garden.openPanel();
    await expect(garden.card('fix/roof')).toContainText('Not on this computer any more', { timeout: 20_000 });
    await expect(garden.card('fix/heat')).toContainText('Merged, so nothing more goes into it');
    await garden.look('gone');
    garden.same('gone');
  });
});

test('a pull request that somebody opened by hand gets the work, and what the user merged themselves takes nothing more', async ({ real }) => {
  await inGarden(real, undefined, async (garden) => {
    const { project, repo } = garden;
    await garden.make('heat.js 20 fix/heat', 'Accept into a new branch');
    await garden.press('Accept into a new branch');
    await garden.accepted('fix/heat');
    await garden.make('heat.js 21 x/y', 'Accept into fix/heat');
    await garden.press('Accept into fix/heat');
    await garden.accepted('Accepted into fix/heat');
    garden.same('two results', ['fix/heat']);

    // The agent writes one, and before the click there is one, with the first commit.
    await garden.openPanel();
    await garden.press('Make a pull request', garden.card('fix/heat'));
    await garden.press('Look at it', garden.view.locator('.proposal'));
    const title = garden.view.getByRole('textbox', { name: 'Title' });
    await title.fill('My own title');
    git(project, 'push', '-q', repo.git, 'fix/heat~1:refs/heads/fix/heat');
    const byHand: Pull = { number: 50, title: 'By hand', body: '', state: 'OPEN', head: 'fix/heat', headOid: garden.tip('fix/heat~1'), base: 'main', from: 'garden/greenhouse', draft: false, author: 'noor', reviews: [] };
    repo.pulls.push(byHand);
    await garden.press('Open pull request');
    await expect(garden.view).toContainText('Pull request 50 of fix/heat is open already. Nothing was sent', { timeout: 20_000 });
    expect(garden.there('fix/heat')).toBe(garden.tip('fix/heat~1'));
    expect(repo.pulls).toHaveLength(1);
    await expect(garden.view.getByRole('button', { name: 'Open pull request' })).toHaveCount(0);
    await expect(title).toHaveValue('My own title');
    // It was pushed from elsewhere, so nothing here knows what is there, and the window does not say that it does.
    await expect(garden.view).toContainText('Puffin cannot see here what is in it. To be sure, run git push on fix/heat.');
    git(project, 'update-ref', 'refs/remotes/origin/fix/heat', 'fix/heat~1'); // As after a fetch.
    await garden.chip.click(); // It looks again.
    await garden.page.keyboard.press('Escape');
    await garden.page.getByRole('tab', { name: 'Pull request to open' }).click();
    await garden.look('opened by hand');
    await garden.press('Push it to pull request 50');
    const asks = garden.page.getByRole('dialog', { name: 'Push 1 commit to pull request 50?' });
    await expect(asks).toContainText('Set heat.js to 21');
    await garden.press('Push', asks);
    await expect.poll(() => garden.there('fix/heat')).toBe(garden.tip('fix/heat'));
    await expect(garden.view).toContainText('It has this work now.');
    expect(repo.pulls[0]!.title).toBe('By hand');
    await garden.press('Put away');

    // Something separate, that the user merges themselves.
    await garden.toChat();
    await garden.choose('Start something separate');
    await garden.make('map.js 1 try/map', 'Accept into a new branch');
    await garden.press('Accept into a new branch');
    await garden.accepted('try/map');
    garden.mine(() => git(project, 'merge', '-q', '--ff-only', 'try/map'));
    await garden.openPanel();
    await expect(garden.card('try/map')).toContainText('Merged. Start something separate for new work', { timeout: 20_000 });
    await expect(garden.card('try/map').getByRole('button', { name: 'Make a pull request' })).toHaveCount(0);
    await garden.look('merged by the user');
    await garden.toChat();
    await garden.make('roof.js 1 fix/roof', 'Go on from main');
    await expect(garden.view.locator('.result').last()).toContainText('try/map is merged into the default branch already, so this work needs a new branch.');
    await garden.press('Go on from main');
    await expect(garden.name).toHaveValue('fix/roof', { timeout: 30_000 });
    garden.same('merged by the user');
  });
});

test('newer commits come in where the branch is open and where it is not, and branches that went apart are left alone', async ({ real }) => {
  await inGarden(real, undefined, async (garden) => {
    const { project } = garden;
    await garden.withPull();
    garden.noted('fix/heat');
    garden.same('a pull request', ['fix/heat']);
    const card = garden.card('fix/heat');
    const newer = async () => {
      await garden.page.reload();
      await expect(card).toContainText('GitHub has newer commits', { timeout: 20_000 });
    };

    garden.theyPush('fix/heat', 'heat.js', 'exports.value = 30;\n');
    await garden.openPanel();
    await newer();
    await garden.look('newer');
    garden.same('only looked');
    await garden.press('Get the newer commits', card);
    await expect.poll(() => garden.tip('fix/heat')).toBe(garden.there('fix/heat'));
    await expect(card).not.toContainText('newer commits');
    garden.same('not open', ['fix/heat']); // And no file or index.

    // Open in the folder, in the middle of other work.
    garden.mine(() => git(project, 'switch', '-q', 'fix/heat'));
    garden.theyPush('fix/heat', 'heat.js', 'exports.value = 31;\n');
    await newer();
    await expect(card).toContainText('Open in your folder');
    const before = ofUser(project);
    await garden.press('Get the newer commits', card);
    await expect.poll(() => garden.tip('fix/heat')).toBe(garden.there('fix/heat'));
    const after = ofUser(project);
    expect(readFileSync(join(project, 'heat.js'), 'utf8')).toBe('exports.value = 31;\n');
    const others = ({ files }: typeof before) => ({ ...files, 'heat.js': '' });
    expect([others(after), after.stash, after.head, after.settings]).toEqual([others(before), before.stash, before.head, before.settings]);
    expect(git(project, 'diff', '--cached', '--name-only')).toBe('plan.txt');
    expect(git(project, 'show', ':plan.txt')).toBe('staged');

    // Somebody took the commit of the user, and pushed it with one of their own, after the user looked.
    const pushes = card.getByRole('button', { name: /^Push/ });
    const late = async (file: string, meanwhile: () => void) => {
      garden.mine(() => garden.iCommit('fix/heat', file, 'mine\n'));
      await garden.page.reload();
      await expect(pushes).toBeVisible({ timeout: 20_000 });
      meanwhile();
      const there = garden.there('fix/heat');
      await garden.page.waitForTimeout(600);
      await pushes.click();
      await expect(card).toContainText('since. Nothing was sent.', { timeout: 20_000 });
      await expect(pushes).toHaveCount(0);
      expect(garden.there('fix/heat')).toBe(there);
      garden.same(`refused with ${file}`);
    };
    garden.mine(() => git(project, 'switch', '-q', 'main'));
    await late('pump.js', () => {
      git(garden.other, 'fetch', '-q', project, 'fix/heat');
      git(garden.other, 'push', '-q', 'origin', 'FETCH_HEAD:refs/heads/fix/heat');
      garden.theyPush('fix/heat', 'heat.js', 'exports.value = 33;\n');
    });
    // Without those commits here nobody knows yet that they come after the one of the user. A fetch brings them.
    await expect(card).toContainText('git pull');
    garden.mine(() => git(project, 'fetch', '-q', garden.repo.git, 'fix/heat:refs/remotes/origin/fix/heat'));
    await garden.chip.click(); // It looks again.
    await garden.page.keyboard.press('Escape');
    await expect(card).toContainText('GitHub has newer commits', { timeout: 20_000 });
    await expect(card).not.toContainText('git pull');
    await garden.look('refused, newer');
    await garden.press('Get the newer commits', card);
    await expect.poll(() => garden.tip('fix/heat')).toBe(garden.there('fix/heat'));
    await expect(card).not.toContainText('Nothing was sent');
    garden.same('newer after a refusal', ['fix/heat']);

    // Both went on.
    await late('water.js', () => garden.theyPush('fix/heat', 'heat.js', 'exports.value = 32;\n'));
    await expect(card).toContainText('Bring them together with git pull on fix/heat, then push again.');
    await expect(card).toContainText('Has other commits here than on GitHub', { timeout: 20_000 });
    await expect(card).toContainText('since. Nothing was sent.');
    await garden.look('refused, apart');
    await garden.page.reload();
    await expect(card).toContainText('Has other commits here than on GitHub', { timeout: 20_000 });
    await expect(card.getByRole('button', { name: /^(Get|Push)/ })).toHaveCount(0);
    await garden.look('went apart');
    await garden.toChat();
    await garden.make('roof.js 1 fix/roof', 'Choose a new branch');
    await expect(garden.view.locator('.result').last()).toContainText('fix/heat has other commits on the remote than here.');
    garden.same('went apart');
  });
});

test('two repositories: a branch in both, one in only one of them, and each is as it was', async ({ real }) => {
  const web = real.makeBeside('web', { 'x.txt': 'x\n' });
  await inGarden(real, [real.project, web], async (garden) => {
    const { project } = garden;
    const both = (what: string, moved: string[] = [], inWeb = moved) => {
      garden.same(what, moved);
      garden.same(`${what}, in the other`, inWeb, web);
    };
    await garden.make('heat.js 20 fix/heat BOTH', 'Accept into a new branch');
    await garden.look('two repositories result');
    await garden.name.fill('fix/heat');
    await garden.press('Accept into a new branch');
    await garden.accepted('fix/heat');
    both('in both', ['fix/heat']);
    for (const folder of [project, web]) expect(git(folder, 'show', 'fix/heat:heat.js')).toBe('exports.value = 20;');

    await garden.choose('Start something separate');
    await expect(garden.chip).toContainText('New branch, from main');
    await garden.make('map.js 1 try/map', 'Accept into a new branch');
    await garden.press('Accept into a new branch');
    await garden.accepted('try/map');
    both('in one', ['try/map'], []);

    await garden.openPanel();
    await expect(garden.card('fix/heat', 'web')).toBeVisible();
    await expect(garden.card('try/map', 'web')).toHaveCount(0);
    await garden.look('two repositories');
    await garden.press('Go on with this', garden.card('fix/heat', 'web'));
    await expect(garden.card('fix/heat', 'web')).toContainText('Goes on here');
    await expect(garden.card('fix/heat', 'project')).toContainText('Goes on here');
    both('back');
    await expect(garden.page.locator('.told').last()).toHaveText('Your next message goes on with fix/heat.');
    await garden.toChat();
    await garden.make('heat.js 21 x/y BOTH', 'Accept into fix/heat');
    await garden.press('Accept into fix/heat');
    await expect.poll(() => git(web, 'show', 'fix/heat:heat.js')).toBe('exports.value = 21;');
    await garden.accepted('fix/heat');
    both('in both again', ['fix/heat']);
    expect(existsSync(join(web, 'heat.js'))).toBe(false);
  });
});
