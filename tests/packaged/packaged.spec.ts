import { _electron, test as base, type TestInfo } from '@playwright/test';
import { execFile } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, makeHome, Puffin, removeHome } from '../app/driver.ts';
import { enginesOf } from '../app/engines.ts';

// The app as `npm run package` made it. What can get lost there and not in the source: files that are not in the
// archive, the scripts that the engine reads from it, and the programs of node-pty, which lie beside it.

/** Where `npm run package` leaves the unpacked app for this computer. */
const UNPACKED = `dist/${process.arch === 'arm64' ? 'mac-arm64' : 'mac'}/Puffin.app/Contents/MacOS/Puffin`;

/** Without what would make the app or its engine something else than a user starts, such as the real agent. */
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter((one): one is [string, string] => one[1] !== undefined && !/^(PUFFIN_|ELECTRON_)/.test(one[0])));

function packagedApp() {
  const path = resolve(UNPACKED);
  if (!existsSync(path)) throw new Error(`There is no packaged app at ${path}. Run "npm run package -- --dir" first.`);
  return path;
}

class Packaged extends Puffin {
  private isTracing = false;

  constructor(
    private readonly program: string,
    private readonly info: TestInfo,
  ) {
    super(makeHome());
  }

  override async launch() {
    this.app = await _electron.launch({ executablePath: this.program, env: { ...cleanEnv(), PUFFIN_HOME: this.home, PUFFIN_HIDDEN: '1' } });
    const log = this.info.outputPath('app.log');
    for (const stream of [this.app.process().stdout, this.app.process().stderr]) stream?.on('data', (text: Buffer) => appendFileSync(log, text));
    await this.app.context().tracing.start({ screenshots: true, snapshots: true });
    this.isTracing = true;
    this.page = await this.app.firstWindow();
    this.page.on('pageerror', (error) => this.errors.push(error.message));
    this.page.on('console', (message) => message.type() === 'error' && this.errors.push(message.text()));
  }

  /** What tells afterwards what went wrong. Each on its own, because after a failure not all of it may be there. */
  async keepEvidence() {
    const tried = async (what: () => unknown) => {
      try {
        await what();
      } catch (error) {
        console.error(error);
      }
    };
    await tried(() => this.page?.screenshot({ path: this.info.outputPath('window.png'), timeout: 10_000 }));
    await tried(() => this.isTracing && this.app.context().tracing.stop({ path: this.info.outputPath('trace.zip') }));
    const log = join(this.home, 'engine.log');
    await tried(() => existsSync(log) && copyFileSync(log, this.info.outputPath('engine.log')));
  }

  /** Ends the app and its engine, and waits for the engine, which still writes in its folder. */
  override async close() {
    const app = this.app?.process();
    const stuck = setTimeout(() => app?.kill('SIGKILL'), 10_000);
    await this.app?.close().catch(() => {});
    clearTimeout(stuck);
    this.endEngine();
    await expect
      .poll(() => enginesOf(this.home), { timeout: 10_000 })
      .toEqual([])
      .catch(() => enginesOf(this.home).forEach((pid) => process.kill(pid, 'SIGKILL')));
  }
}

const test = base.extend<{ puffin: Packaged }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright wants a pattern here
  puffin: async ({}, use, info) => {
    const puffin = new Packaged(packagedApp(), info);
    await use(puffin);
    if (info.status !== info.expectedStatus) await puffin.keepEvidence();
    await puffin.close();
    removeHome(puffin.home);
  },
});

test('the packaged app opens, its engine answers a chat, and a terminal starts', async ({ puffin }) => {
  await test.step('the window opens and the page connects to the engine', async () => {
    await puffin.launch();
    expect(await puffin.app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    await expect(puffin.page.locator('.composer:visible')).toBeVisible({ timeout: 30_000 });
  });

  await test.step('a chat with the fake agent gives an answer', async () => {
    await puffin.chooseFolder();
    await puffin.say('Hello');
    await puffin.wrote('You asked: “Hello”');
    expect(puffin.errors).toEqual([]);
  });

  // Tailscale is played here, so this only listens on this computer.
  await test.step('another device gets the web client out of the archive', async () => {
    await puffin.ask('setRemote', { isOn: true });
    await expect.poll(async () => (await puffin.ask('startPairing', {}).catch(() => null))?.link).toMatch(/^http:\/\/127\.0\.0\.1:/);
    const { link } = await puffin.ask('startPairing', {});
    const page = await (await fetch(new URL('/', link))).text();
    const script = /src="([^"]*\/assets\/[^"]+\.js)"/.exec(page)![1]!;
    const loaded = await fetch(new URL(script, link));
    expect([loaded.status, loaded.headers.get('content-type')]).toEqual([200, 'text/javascript; charset=utf-8']);
    expect((await loaded.text()).length).toBeGreaterThan(1000);
    await puffin.ask('setRemote', { isOn: false });
  });

  // With the fake agent the terminal of the window is played. So the packaged program, run as Node as the engine is,
  // loads node-pty from where the engine does and starts a program in a terminal.
  await test.step('a terminal starts', async () => {
    const engine = join(await puffin.app.evaluate(({ app }) => app.getAppPath()), 'out/main/engine.js');
    const inTerminal = `
      const { spawn } = require('node:module').createRequire(process.argv[1])('node-pty');
      const terminal = spawn('/bin/sh', ['-c', 'test -t 1 && echo in-a-terminal'], {});
      let written = '';
      terminal.onData((text) => (written += text));
      terminal.onExit(({ exitCode }) => process.stdout.write(written, () => process.exit(exitCode)));
    `;
    const { stdout } = await promisify(execFile)(packagedApp(), ['-e', inTerminal, engine], { env: { ...cleanEnv(), ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000 });
    expect(stdout).toContain('in-a-terminal');
  });
});
