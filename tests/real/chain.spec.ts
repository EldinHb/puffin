import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitHubStandIn, type Pull } from '../github.ts';
import { weakText } from '../app/contrast.ts';
import { test } from './app.ts';
import { standInsOf } from './closed.ts';
import { bash, type Asked, type Call } from './scripted-model.ts';

// The whole way through the window, as a user goes it: an issue, a chat, Accept on a new branch, a pull request, a review
// and watching. With the real `claude` and git. A script takes the place of the model, and a stand-in that of GitHub.

const AT = 'garden/greenhouse';

/** Which chat asks, is told by the tool that Puffin gives it for the moment. */
function script({ tools, text }: Asked): Call[] | string {
  const step = (name: string, call: Call) => (tools.includes(name) && !text.includes(`"name":"${call.name}"`) ? [call] : null);
  const review = 'mcp__puffin__propose_review';
  const pull = 'mcp__puffin__propose_pull_request';
  const answers = 'mcp__puffin__propose_answers';
  if (tools.includes(review)) return step(review, { name: review, input: { text: 'Almost.', comments: [{ path: 'water.js', line: 1, text: 'Why 5?' }] } }) ?? 'Reviewed.';
  if (tools.includes(pull)) return step(pull, { name: pull, input: { title: 'Heat the plants', text: 'It was too cold for them.' } }) ?? 'Proposed.';
  if (tools.includes(answers)) return step('Bash', bash("echo 'exports.heat = 21;' > heat.js")) ?? step(answers, { name: answers, input: { answers: [{ comment: 1, kind: 'done', text: 'It is 21 now.' }] } }) ?? 'Answered.';
  return step('Bash', bash("echo 'exports.heat = 20;' > heat.js")) ?? 'It is warm.';
}

test('from an issue to an answered review, and your own branch and files are as they were', async ({ real }) => {
  test.setTimeout(240_000); // Puffin looks once a minute at a pull request.
  const { home, project } = real;
  const shots = process.env.PUFFIN_SHOTS;
  let count = 0;
  const git = (folder: string, ...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim();

  // Git reads this beside the settings of the user, which stay as they are.
  mkdirSync(join(home, 'xdg/git'), { recursive: true });
  await real.openScripted(script, {}, { XDG_CONFIG_HOME: join(home, 'xdg') });
  const github = await GitHubStandIn.start(standInsOf(home));
  try {
    github.settings = ['--file', join(home, 'xdg/git/config')];
    const repo = github.add(home, AT);
    repo.writers = ['noor', 'sam'];
    repo.issues.push({ number: 1, title: 'Too cold for the plants', body: 'Heat it a bit.', author: 'noor', comments: [] });
    git(project, 'push', '-q', repo.git, 'main');
    git(project, 'remote', 'set-url', 'origin', `git@github.com:${AT}.git`);
    // Someone else has one open already.
    const other = join(home, 'other');
    git(home, 'clone', '-q', '-b', 'main', repo.git, other);
    writeFileSync(join(other, 'water.js'), 'exports.water = 5;\n');
    git(other, 'switch', '-qc', 'water');
    git(other, 'add', '.');
    git(other, '-c', 'user.name=Noor', '-c', 'user.email=noor@localhost', 'commit', '-qm', 'Water');
    git(other, 'push', '-q', 'origin', 'water', 'water:refs/pull/7/head');
    const theirs: Pull = { number: 7, title: 'Water the plants', body: '', state: 'OPEN', head: 'water', headOid: git(other, 'rev-parse', 'HEAD'), base: 'main', from: AT, draft: false, author: 'noor', reviews: [] };
    repo.pulls.push(theirs);
    writeFileSync(join(project, 'mine.txt'), 'not finished\n');
    const ofUser = () => [git(project, 'rev-parse', 'HEAD'), git(project, 'symbolic-ref', 'HEAD'), git(project, 'status', '--porcelain'), readFileSync(join(project, 'mine.txt'), 'utf8')];
    const before = ofUser();
    await real.ask('addProject', { folder: project });
    const { id: repositoryId, brings } = real.repository();
    await real.ask('trustRepository', { repositoryId, brings });

    const page = await real.app!.firstWindow();
    await page.reload();
    const side = page.locator('#side');
    const view = page.locator('.content[data-focus]');
    const press = (name: string | RegExp) => view.getByRole('button', { name, exact: typeof name === 'string' }).click();
    const look = async (name: string) => {
      await expect.soft.poll(async () => (await weakText(page)).weak, name).toEqual([]); // Once it has entered.
      if (shots) await page.screenshot({ path: `${shots}/chain ${++count} ${name}.png` });
    };
    const openList = async (name: string) => {
      const fold = side.getByRole('button', { name, exact: true });
      if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
      return side.getByRole('region', { name, exact: true }).locator('.item');
    };

    const openPull = async (title: string) => {
      await side.getByRole('button', { name: 'Pull requests all projects' }).click();
      await view.locator('.prrow').filter({ hasText: title }).click();
    };

    // The issue, and a chat about it.
    await page.locator('#rail').getByRole('button', { name: 'Git', exact: true }).click();
    await (await openList('Issues')).filter({ hasText: 'Too cold' }).click();
    await expect(view).toContainText('Heat it a bit.');
    await look('issue');
    await press('Start a chat about this');
    await view.getByRole('textbox', { name: 'Message' }).press('Enter');
    await expect(view.getByRole('button', { name: 'Another way to accept' })).toBeVisible({ timeout: 30_000 });
    await look('chat');

    // Accept on a new branch, and a pull request from it.
    await press('Another way to accept');
    await page.getByRole('menuitem', { name: /^Accept into a new branch/ }).click();
    await view.getByRole('textbox', { name: 'New branch' }).fill('fix-cold');
    await page.keyboard.press('Enter');
    await expect(view.locator('.accepted')).toContainText('Accepted into the new branch fix-cold', { timeout: 20_000 });
    const accepted = git(project, 'rev-parse', 'fix-cold');
    expect(ofUser()).toEqual(before);
    await look('accepted');
    await press('Make a pull request');
    await expect(view.locator('.proposal')).toContainText('Heat the plants', { timeout: 30_000 });
    await view.locator('.proposal').getByRole('button', { name: 'Look at it' }).click();
    expect(github.calls.filter((name) => /^P(OST|ATCH)/.test(name))).toEqual([]); // Nothing is sent before the user says so.
    await look('to open');
    await press('Open pull request');
    await expect(view).toContainText('The pull request is open', { timeout: 20_000 });
    const pull = repo.pulls.at(-1)!;
    expect(pull).toMatchObject({ title: 'Heat the plants', head: 'fix-cold', base: 'main', headOid: accepted });

    // A review by an agent of the work of someone else, that the user posts.
    await openPull('Water the plants');
    await press(/^Review it with/);
    await expect(view.locator('.proposal')).toContainText('The agent has 1 comment', { timeout: 30_000 });
    await view.locator('.proposal').getByRole('button', { name: 'Look at it' }).click();
    await look('review');
    await press(/^Post/);
    await expect(page.locator('.snack')).toContainText('The review is posted', { timeout: 20_000 }); // Its tab goes away with it.
    expect(theirs.reviews).toMatchObject([{ event: 'COMMENT', commit: theirs.headOid, comments: [{ path: 'water.js', line: 1, body: 'Why 5?' }] }]);

    // Somebody writes a comment, and Puffin has it solved, pushed and answered.
    const thread = { id: 'T1', resolved: false, path: 'heat.js', line: 1, comments: [{ id: 'r31', author: 'noor', body: 'Make it 21.' }] };
    pull.threads = [thread];
    await openPull('Heat the plants');
    await press('Look again');
    await expect(view).toContainText('Make it 21.');
    await press('Watch');
    await view.getByRole('form', { name: 'Watch this pull request' }).getByRole('checkbox', { name: /Make it 21/ }).click();
    await view.getByRole('form', { name: 'Watch this pull request' }).getByRole('button', { name: 'By itself' }).click();
    await look('watch');
    await press('Start watching');
    await expect(view.getByRole('button', { name: 'Round 1: Pushed and answered 1 comment' })).toBeVisible({ timeout: 60_000 });
    await press('Round 1: Pushed and answered 1 comment');
    // The round stands below the comment that it is about, with all of it.
    const top = async (name: string, role: 'article' | 'button') => (await view.getByRole(role, { name }).first().boundingBox())!.y;
    expect(await top('Comment by noor', 'article')).toBeLessThan(await top('Round 1: Pushed and answered 1 comment', 'button'));
    const sign = view.locator('.round .good');
    expect((await sign.boundingBox())!.y).toBeGreaterThan((await top('Round 1: Pushed and answered 1 comment', 'button')) - 10); // Beside it, also in a narrow pane.
    await expect(view.getByText('From the pull request')).toHaveCount(0);
    await expect(view.locator('.result')).toHaveCount(0);
    await look('watched');
    expect(git(repo.git, 'show', 'fix-cold:heat.js')).toBe('exports.heat = 21;');
    expect(git(repo.git, 'rev-parse', 'fix-cold~1')).toBe(accepted);
    expect(thread.resolved).toBe(true);
    expect(thread.comments.at(-1)).toMatchObject({ author: 'sam', body: expect.stringContaining('It is 21 now.') });

    pull.state = 'MERGED';
    await expect(view).toContainText('does not watch this pull request any more', { timeout: 80_000 });
    expect(ofUser()).toEqual(before);
    expect(git(project, 'rev-parse', 'fix-cold')).toBe(accepted);
  } finally {
    github.stop();
  }
});
