import { spawn, type ChildProcess } from 'node:child_process';
import type { Host } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';

/** Characters of what a program said that are shown, from the end. */
const MOST_SAID = 4000;

/** Git as the user would run it in a terminal: with their settings, hooks and filters. Only for what they just asked for. */
export class OwnGit {
  private readonly running = new Set<ChildProcess>();
  constructor(private readonly host: Host) {}

  async run(top: string, args: string[], input = ''): Promise<string> {
    const env = await this.host.env();
    return new Promise((done, fail) => {
      // In a session of its own there is no terminal in which a question could wait for ever.
      const child = spawn('git', args, { cwd: top, detached: true, env: { ...env, ELECTRON_RUN_AS_NODE: undefined, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: ':', GIT_MERGE_AUTOEDIT: 'no', LANGUAGE: 'en' } });
      this.running.add(child);
      let output = '';
      let said = '';
      child.stdout.setEncoding('utf8').on('data', (text: string) => {
        output += text;
        said = (said + text).slice(-MOST_SAID);
      });
      child.stderr.setEncoding('utf8').on('data', (text: string) => (said = (said + text).slice(-MOST_SAID)));
      child.stdin.on('error', () => {}); // It may not read it.
      child.stdin.end(input);
      child.on('error', (error) => {
        this.running.delete(child);
        fail(error);
      });
      // Not "close": something that a hook left running can hold on to the output.
      child.on('exit', (code) => setTimeout(() => {
        this.running.delete(child);
        child.stdout.destroy();
        child.stderr.destroy();
        if (code === 0) done(output);
        else fail(new ProblemError('command-failed', plain(said) || `“git ${args[0]!}” stopped.`));
      }, 20));
    });
  }

  /** Git goes on, whatever a hook of this kind says. So do we. */
  async hook(top: string, name: string, args: string[]) {
    await this.run(top, ['hook', 'run', '--ignore-missing', name, '--', ...args]).catch(() => {});
  }

  get isBusy() {
    return this.running.size > 0;
  }

  stop() {
    for (const { pid } of this.running) {
      try {
        process.kill(-pid!, 'SIGTERM');
      } catch {
        // It just ended.
      }
    }
  }
}

/** Without colours, and only the last of what a program wrote over itself. */
// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[^\n]*\r(?!\n)/g, '').trim();
