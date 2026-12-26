import serialize from '@xterm/addon-serialize';
import headless from '@xterm/headless';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, constants } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename } from 'node:path';
import type { IPty } from 'node-pty';
import type { EngineHalf, Host, TopicValue } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import { Followers } from '../followers.ts';
import { manifest, terminal as contract, type Terminal } from './contract.ts';

/** Characters that may wait to be drawn, as the contract says. */
const MOST = 500_000;
const LINES = 5000;
/** How often it looks which program runs, in milliseconds. */
const LOOK = 1000;
/** How long a terminal is quiet when what the user entered is done, in milliseconds. */
const SETTLED = 100;
/** How often a copy hears that somebody still works in it. */
const LOOK_AT_COPY = 6 * 60 * 60 * 1000;
/** How long a shell gets to end. */
const PATIENCE = 2000;

type Shown = TopicValue<typeof contract, 'screen'>;

/** One shell, with its screen as a window would have it. */
class Shell {
  about: Terminal;
  /** What was shown and not drawn yet. */
  private waiting = 0;
  /** What this screen itself did not read yet. */
  private unread = 0;
  private isHeld = false;
  private isLooking = false;
  /** Something happened since it last looked which program runs. */
  private isUnsure = true;
  /** The user entered something, and what came of it is not quiet yet. */
  private hasEntered = false;
  private settling: NodeJS.Timeout | undefined;
  private readonly followers = new Set<(value: Shown) => void>();
  private readonly screen: headless.Terminal;
  private readonly writer = new serialize.SerializeAddon();
  private readonly gone: Promise<void>;

  constructor(place: Terminal['place'], private readonly pty: IPty, private readonly shell: string, private readonly changed: () => void, private readonly acted: () => void) {
    this.about = { id: randomUUID(), place, startedAt: Date.now(), program: null, endedWith: null };
    this.screen = new headless.Terminal({ cols: pty.cols, rows: pty.rows, scrollback: LINES, allowProposedApi: true });
    this.screen.loadAddon(this.writer);
    // Programs ask a terminal what it can do. A window that looks answers that; without one, this does.
    this.screen.onData((answer) => {
      if (!this.followers.size && this.isRunning) pty.write(answer);
    });
    pty.onData((text) => this.show(text));
    this.gone = new Promise((done) => {
      pty.onExit(({ exitCode, signal }) => {
        clearTimeout(this.settling);
        this.about = { ...this.about, program: null, endedWith: signal ? 128 + signal : exitCode };
        acted();
        for (const send of this.followers) send({ type: 'ended', code: this.about.endedWith! });
        changed();
        done();
      });
    });
  }

  get isRunning() {
    return this.about.endedWith === null;
  }

  private show(text: string) {
    this.isUnsure = true;
    if (this.hasEntered) {
      clearTimeout(this.settling);
      this.settling = setTimeout(() => void this.settled(), SETTLED);
    }
    this.unread += text.length;
    this.screen.write(text, () => {
      this.unread -= text.length;
      this.hold();
    });
    if (this.followers.size) this.waiting += text.length;
    for (const send of this.followers) send({ type: 'more', text });
    this.hold();
  }

  /** A program that says more than can be drawn waits, as in any terminal. */
  private hold() {
    const isTooMuch = this.waiting >= MOST || this.unread >= MOST;
    if (isTooMuch === this.isHeld || !this.isRunning) return;
    this.isHeld = isTooMuch;
    if (isTooMuch) this.pty.pause();
    else this.pty.resume();
  }

  drawn(characters: number) {
    this.waiting = Math.max(0, this.waiting - characters);
    this.hold();
  }

  /** What the user entered is done once the shell waits again. A program that says nothing for a moment goes on. */
  private async settled() {
    if ((await this.programNow()) !== null || !this.isRunning) return;
    this.hasEntered = false;
    this.acted();
  }

  type(text: string) {
    if (!this.isRunning) return;
    this.isUnsure = true;
    if (/[\r\n]/.test(text)) this.hasEntered = true;
    this.pty.write(text);
  }

  resize(columns: number, rows: number) {
    if (this.isRunning) this.pty.resize(columns, rows);
    this.screen.resize(columns, rows);
  }

  follow(send: (value: Shown) => void): () => void {
    // First everything that came before this moment has to be on the screen. What comes later waits for that.
    let later: Shown[] | null = [];
    const follower = (value: Shown) => void (later ? later.push(value) : send(value));
    this.followers.add(follower);
    const { endedWith } = this.about;
    this.screen.write('', () => {
      if (!this.followers.has(follower)) return;
      const text = this.writer.serialize();
      this.waiting += text.length;
      send({ type: 'all', text, columns: this.screen.cols, rows: this.screen.rows });
      if (endedWith !== null) send({ type: 'ended', code: endedWith });
      const missed = later!;
      later = null;
      missed.forEach(send);
      this.hold();
    });
    return () => {
      this.followers.delete(follower);
      if (!this.followers.size) this.drawn(Infinity);
    };
  }

  /** Null for the shell itself. A script has the name of its shell, so then the system is asked who is in front. */
  private async programNow(): Promise<string | null> {
    const name = basename(this.pty.process);
    const isShell = name === '' || (name.replace(/^-/, '') === basename(this.shell) && (await this.isInFront()));
    return isShell ? null : name;
  }

  /** Which program has the terminal now. */
  async look() {
    if (!this.isRunning || this.isLooking || (!this.isUnsure && this.about.program === null)) return;
    this.isLooking = true;
    this.isUnsure = false;
    const program = await this.programNow();
    this.isLooking = false;
    if (!this.isRunning || program === this.about.program) return;
    this.about = { ...this.about, program };
    this.changed();
    if (program === null) this.acted();
  }

  private isInFront() {
    return new Promise<boolean>((done) => {
      execFile('/bin/ps', ['-o', 'tpgid=', '-p', String(this.pty.pid)], (error, text) => done(!!error || Number(text) === this.pty.pid));
    });
  }

  /** As when a terminal is closed: the shell passes it on to what it started. */
  async end() {
    if (this.isRunning) {
      this.pty.resume(); // Its end comes after what it still says.
      this.pty.kill('SIGHUP');
      const timer = setTimeout(() => this.isRunning && this.pty.kill('SIGKILL'), PATIENCE);
      await this.gone;
      clearTimeout(timer);
    }
    this.screen.dispose();
  }
}

/** The user's own shell. No agent and no other plugin gets to it. */
export const terminalPlugin = {
  manifest,
  contract,
  start(host: Host): EngineHalf<typeof contract> {
    const open = new Map<string, Shell>();
    const all = new Followers(() => ({ terminals: [...open.values()].map(({ about }) => about) }));
    const changed = () => {
      all.changed();
      host.changed();
    };
    const find = (id: string) => {
      const one = open.get(id);
      if (!one) throw new ProblemError('not-found', 'This terminal is closed.');
      return one;
    };
    let hasEnded = false;
    const looking = setInterval(() => {
      for (const one of open.values()) void one.look();
    }, LOOK);
    const visiting = setInterval(() => {
      for (const { about, isRunning } of open.values()) if (isRunning && about.place.kind === 'copy') void host.folderOf(about.place).catch(() => {}); // The chat was removed.
    }, LOOK_AT_COPY);

    return {
      calls: {
        open: async ({ place, columns, rows }) => {
          const [{ folder }, env, { spawn }] = await Promise.all([host.folderOf(place), host.env(), import('node-pty')]);
          if (hasEnded) throw new ProblemError('plugin-off', 'Terminal is turned off.');
          const shell = env.SHELL || userInfo().shell || '/bin/zsh';
          let one: Shell;
          try {
            await access(shell, constants.X_OK); // Otherwise it begins, and ends at once without a word.
            one = new Shell(place, spawn(shell, ['-l'], { name: 'xterm-256color', cols: columns, rows, cwd: folder, env: forShell(env) }), shell, changed, host.acted);
          } catch {
            throw new ProblemError('command-failed', `Your shell ${shell} does not start.`, 'Look at SHELL in the settings of your system.');
          }
          open.set(one.about.id, one);
          changed();
          return one.about;
        },
        write: ({ terminalId, text }) => {
          find(terminalId).type(text);
          return {};
        },
        resize: ({ terminalId, columns, rows }) => {
          find(terminalId).resize(columns, rows);
          return {};
        },
        drawn: ({ terminalId, characters }) => {
          find(terminalId).drawn(characters);
          return {};
        },
        close: async ({ terminalId }) => {
          const one = find(terminalId);
          open.delete(terminalId);
          changed();
          await one.end();
          return {};
        },
      },
      topics: { all: all.topic, screen: ({ terminalId }, send) => find(terminalId).follow(send) },
      running: () => {
        const busy = [...open.values()].filter(({ about }) => about.program !== null).length;
        return busy ? [busy === 1 ? 'a program in a terminal' : `programs in ${busy} terminals`] : [];
      },
      stop: async () => {
        hasEnded = true;
        clearInterval(looking);
        clearInterval(visiting);
        const ending = [...open.values()].map((one) => one.end());
        open.clear();
        await Promise.all(ending);
      },
    };
  },
};

/** As any terminal program starts a shell, without what is only of the engine. */
function forShell(env: NodeJS.ProcessEnv): Record<string, string> {
  const given = Object.entries(env).filter((one): one is [string, string] => one[1] !== undefined && !/^(ELECTRON_|PUFFIN_|SHLVL$|OLDPWD$|PWD$|TERM_)/.test(one[0]));
  const own = Object.fromEntries(given);
  // An app from the Dock has no language, and then a shell cannot show an é.
  const language: Record<string, string> = own.LC_ALL || own.LC_CTYPE || own.LANG ? {} : { LANG: 'en_US.UTF-8' };
  return { ...own, ...language, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Puffin' };
}
