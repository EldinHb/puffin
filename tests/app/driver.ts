import { _electron, expect, test as base, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bridge, Method, Params, Result } from '../../src/protocol/index.ts';

/** Drives the real app and the real engine with the fake agent, in a data folder of its own. */
export class Puffin {
  app!: ElectronApplication;
  page!: Page;
  /** What went wrong in the page. Has to stay empty. */
  readonly errors: string[] = [];

  constructor(readonly home: string) {}

  async open() {
    await this.launch();
    await expect(this.page.locator('.composer:visible, .page:visible').first()).toBeVisible({ timeout: 15_000 });
    await this.size(1440, 900);
  }

  /** Only starts the app. Without an engine there is nothing to see but why. */
  async launch() {
    this.app = await _electron.launch({ args: ['.'], env: { ...process.env, PUFFIN_HOME: this.home, PUFFIN_HIDDEN: '1' } });
    this.page = await this.app.firstWindow();
    this.page.on('pageerror', (error) => this.errors.push(error.message));
    this.page.on('console', (message) => message.type() === 'error' && this.errors.push(message.text()));
  }

  /** Returns when the page has the new size and has been laid out in it. */
  async size(width: number, height: number) {
    await this.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, h), [width, height] as const);
    await expect
      .poll(async () => {
        const [w, h, zoom] = await this.app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0]!;
          return [...window.getContentSize(), window.webContents.getZoomFactor()] as [number, number, number];
        });
        const has = await this.page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
        return Math.abs(has.w * zoom - w) <= zoom && Math.abs(has.h * zoom - h) <= zoom;
      })
      .toBe(true);
    await this.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  }

  /** Until nothing glides or enters any more. What turns for as long as the agent works does not count. */
  async settled() {
    // A page hears of another look of the system, such as dark, in its next frame.
    await this.page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    const isStill = () =>
      this.page.evaluate(() => {
        const moves = document.getAnimations().some(({ playState, effect }) => playState === 'running' && effect?.getComputedTiming().endTime !== Infinity);
        return !moves && !document.querySelector('#work > .spring');
      });
    await expect.poll(isStill).toBe(true);
  }

  /** Until this asks something and stands there long enough to be read. An answer before that would be meant for what was there before. */
  async asked(card = this.view.locator('.approval, .card.ask, .teamplan').last()) {
    await expect(card).toBeVisible({ timeout: 30_000 });
    await this.settled();
    await this.page.waitForTimeout(450);
  }

  /** The fake agent stops writing after these words, until they change or `goOn`. */
  holdAfter(words: string) {
    writeFileSync(join(this.home, 'hold'), words);
  }

  goOn() {
    rmSync(join(this.home, 'hold'));
  }

  get enginePid() {
    return Number(readFileSync(join(this.home, 'engine.pid'), 'utf8'));
  }

  /** The system's folder dialog cannot be driven, so its answer is given here. */
  async answerFolderDialog(name: string) {
    const folder = join(this.home, name);
    mkdirSync(folder, { recursive: true });
    await this.app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
    }, folder);
  }

  async chooseFolder(name = 'garden-planner', { isTrusted = true } = {}) {
    await this.answerFolderDialog(name);
    await this.page.getByRole('button', { name: 'Choose a folder' }).click();
    await expect(this.page.getByRole('button', { name: `Project: ${name}` })).toBeVisible();
    if (!isTrusted) return;
    await this.asked();
    await this.view.getByRole('button', { name: 'Trust this folder' }).click();
    await expect(this.view.locator('.trust')).toHaveCount(0);
  }

  /** Asks the engine directly, for what the window has no place for yet. */
  async ask<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    const reply = await this.page.evaluate(([method, params]) => (window as unknown as { puffin: Bridge }).puffin.request(method as Method, params as never), [method as string, params as unknown] as const);
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value as Result<M>;
  }

  /** The id of the repository in this folder, which may be new. */
  async repository(name = 'garden-planner') {
    mkdirSync(join(this.home, name), { recursive: true });
    return (await this.ask('openRepository', { folder: join(this.home, name) })).repositoryId;
  }

  /** Makes git repositories of these folders, each with a commit, as real ones have. Before Puffin sees them. */
  makeGit(...names: string[]) {
    for (const name of names) {
      const folder = join(this.home, name);
      mkdirSync(folder, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args]);
      git('init', '-q', '-b', 'main');
      git('commit', '-q', '--allow-empty', '-m', 'First');
    }
  }

  /** A project of two repositories, garden-planner and greenhouse-api, in a new chat. */
  async chooseTwo() {
    this.makeGit('garden-planner', 'greenhouse-api');
    await this.chooseFolder();
    const { projectId } = await this.ask('addProject', { folder: join(this.home, 'garden-planner') });
    const [first, second] = [await this.repository(), await this.repository('greenhouse-api')];
    await this.ask('trustRepository', { repositoryId: second, brings: [] });
    await this.ask('updateProject', { projectId, repositories: [{ repositoryId: first, access: 'change' }, { repositoryId: second, access: 'change' }] });
  }

  /** With it, the fake agent pushes through Puffin. */
  async turnOnSandbox(name = 'garden-planner') {
    await this.ask('addProject', { folder: join(this.home, name) });
    await this.ask('updateRepository', { repositoryId: await this.repository(name), sandbox: true });
  }

  /** The tab in the focused pane, which is the one you work in. */
  get view(): Locator {
    return this.page.locator('.content[data-focus]');
  }

  get box(): Locator {
    return this.view.getByRole('textbox', { name: 'Message' });
  }

  async send(text: string) {
    await this.box.fill(text);
    await this.box.press('Enter');
  }

  /** Until the agent wrote this. It writes word by word, and slower on a busy computer. */
  async wrote(text: string) {
    await expect(this.view.locator('.turn').last()).toContainText(text, { timeout: 20_000 });
  }

  /** Until the agent in view has nothing left to do. */
  async finished() {
    await expect(this.view.getByText(/^Worked for/).last()).toBeVisible({ timeout: 20_000 });
    await expect(this.view.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  }

  async say(text: string) {
    await this.send(text);
    await expect(this.view.locator('.bubble').last()).toHaveText(text);
    await this.finished();
  }

  async newChat() {
    await this.paneKey('c');
    await expect(this.view.getByRole('heading', { name: 'What should we work on?' })).toBeVisible();
  }

  /** Control B and a key, and out of the pane keys again. */
  async paneKey(...keys: string[]) {
    await this.page.keyboard.press('Control+b');
    for (const key of keys) await this.page.keyboard.press(key);
    if (await this.page.locator('.keystrip').count()) await this.page.keyboard.press('Escape');
  }

  /** Turns a plugin on or off, on its page. */
  async turnPlugin(name: string) {
    await this.palette('plugins');
    await this.page.locator('#side .item').filter({ has: this.page.locator('.t').getByText(name, { exact: true }) }).click();
    await this.view.getByRole('switch', { name, exact: true }).click();
  }

  async palette(query: string) {
    await this.page.keyboard.press('Meta+k');
    await this.page.keyboard.type(query);
    await this.page.keyboard.press('Enter');
  }

  /** Shows every tab of every pane in turn, by keyboard, because a click misses when the page is zoomed. */
  async eachTab(look: (at: number) => Promise<void>) {
    let at = 0;
    const lists = this.page.getByRole('tablist');
    for (let pane = 0; pane < (await lists.count()); pane++) {
      const list = lists.nth(pane);
      // Without room for all, the menu of the tabs has the others.
      if (await list.evaluate((one) => one.closest('[inert]') !== null)) {
        const name = await list.locator('[role=tab][aria-selected=true] .name').textContent();
        await this.page.locator('.pane:not([inert])').getByRole('button', { name: 'All tabs' }).press('Enter');
        await this.page.locator('.menu button').filter({ has: this.page.getByText(name!, { exact: true }) }).press('Enter');
        await expect(this.page.locator('.menu')).toHaveCount(0);
      }
      const count = await list.getByRole('tab').count();
      const seen = new Set<string>();
      for (let turn = 0; turn < count; turn++) {
        const now = list.getByRole('tab', { selected: true });
        const id = (await now.getAttribute('id'))!;
        await now.press('ArrowRight');
        if (count > 1) await expect(this.page.locator(`#${id}`)).toHaveAttribute('aria-selected', 'false');
        seen.add((await list.getByRole('tab', { selected: true }).getAttribute('id'))!);
        await this.settled();
        await look(at++);
      }
      expect(seen.size).toBe(count);
    }
  }

  /** The window of a test never really has the focus. What is in view in front of the user is seen. */
  async inFront(isFront = true) {
    await this.app.evaluate(({ BrowserWindow }, name) => void BrowserWindow.getAllWindows()[0]!.emit(name), isFront ? 'focus' : 'blur');
  }

  /** What waits for the user, in the list of the Inbox. */
  get waiting(): Locator {
    return this.page.locator('#side').getByRole('region', { name: 'Needs you' });
  }

  category(name: string | RegExp): Locator {
    return this.page.locator('#rail').getByRole('button', { name });
  }

  /** Looks in the Inbox whether this waits for the user. Then the sidebar and the focus are as they were. */
  async waits(text: string, does = true, look?: () => Promise<void>) {
    const focused = await this.page.evaluateHandle(() => document.activeElement);
    const before = this.page.locator('#rail button[aria-expanded=true]');
    const name = (await before.count()) ? (await before.getAttribute('data-tip'))! : 'Inbox';
    await this.category(/^Inbox/).click();
    await expect(this.waiting).toBeVisible();
    if (does) await expect(this.waiting).toContainText(text);
    else await expect(this.waiting).not.toContainText(text);
    await look?.();
    await this.category(new RegExp(`^${name}`)).click(); // The open one closes the sidebar.
    await focused.evaluate((one) => one instanceof HTMLElement && one.focus({ preventScroll: true }));
  }

  /** Opens one from the list of all pull requests. */
  async openPull(title: string) {
    const git = this.category('Git');
    if ((await git.getAttribute('aria-expanded')) !== 'true') await git.click();
    await this.page.locator('#side').getByRole('button', { name: 'Pull requests all projects' }).click();
    await this.view.locator('.prrow').filter({ hasText: title }).click();
    await expect(this.view.locator('.quoted')).toContainText(title);
  }

  tab(name: string): Locator {
    return this.page.getByRole('tab', { name });
  }

  async close() {
    await this.app.close().catch(() => {});
    this.endEngine();
  }

  endEngine() {
    try {
      process.kill(this.enginePid, 'SIGTERM');
      process.kill(this.enginePid, 'SIGCONT'); // A test may have left it standing still.
    } catch {
      // It stopped by itself, or never started.
    }
  }
}

export const makeHome = () => mkdtempSync(join(tmpdir(), 'puffin-app-'));
/** With what Puffin made beside it: the copies of chats, and the plugins that are being made. */
export const removeHome = (home: string) => ['', '-copies', '-files', '-plugins'].forEach((end) => rmSync(`${home}${end}`, { recursive: true, force: true, maxRetries: 10 }));

/** `puffin` is a first launch; `garden` has a folder chosen too. */
export const test = base.extend<{ puffin: Puffin; garden: Puffin }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright wants a pattern here
  puffin: async ({}, use) => {
    const puffin = new Puffin(makeHome());
    await puffin.open();
    await use(puffin);
    await puffin.close();
    removeHome(puffin.home);
    expect(puffin.errors).toEqual([]);
  },
  garden: async ({ puffin }, use) => {
    await puffin.chooseFolder();
    await use(puffin);
  },
});

export { expect };
