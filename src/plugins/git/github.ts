import { spawn, type ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import type { Host } from '../../plugin-api/index.ts';
import { ProblemError, visible, type Problem } from '../../protocol/index.ts';

/** How long one question may take, in milliseconds. */
const PATIENCE = 30_000;
const MOST_SAID = 500;

/** A repository on GitHub. */
export interface Address {
  host: string;
  owner: string;
  name: string;
}
export const named = ({ owner, name }: Address) => `${owner}/${name}`;
export const isSame = (one: Address, other: Address) => one.host === other.host && named(one).toLowerCase() === named(other).toLowerCase();

/** GitHub, or `gh`, did not do it. */
export class NotDone extends ProblemError {
  constructor(
    code: Problem['code'],
    message: string,
    fix: string | null,
    /** False when it may have been done all the same, because the answer got lost. */
    readonly isCertain: boolean,
    /** Of GitHub's answer, or null without one. */
    readonly status: number | null = null,
  ) {
    super(code, message, fix);
  }
}

/** What changes something at GitHub wants one of these, and only outward.ts gives them. So nothing goes out around it. */
export class Ticket {
  private constructor() {}
  static forOutward = () => new Ticket();
}

/** Only the user can do something about it: sign in, or get `gh`. */
export class SignInNeeded extends NotDone {
  constructor(message: string, fix: string, status: number | null = null) {
    super('github-unavailable', message, fix, true, status);
  }
}

interface Ended {
  code: number | null;
  output: string;
  said: string;
}

/**
 * GitHub through the user's own `gh`, with the login that it keeps. Puffin never sees that. What is
 * sent goes in through its input, so that no text of anybody becomes an option of a command.
 */
export class GitHub {
  private readonly running = new Set<ChildProcess>();
  private hasStopped = false;
  constructor(private readonly host: Host) {}

  /** Reads. Nothing in here changes something at GitHub. When a part of the answer is missing, it is null, or with `isWhole` a fault. */
  async ask<T>({ host }: Pick<Address, 'host'>, query: string, variables: Record<string, unknown>, isWhole = false): Promise<T> {
    const ended = await this.run(['api', 'graphql', '--hostname', host, '--input', '-'], JSON.stringify({ query, variables }));
    const answer = parsed(ended.output) as { data?: T | null; errors?: { type?: string; message?: string }[] } | null;
    // It ends with 1 when something in the answer is missing, but the rest is there.
    if (answer?.data && !(isWhole && answer.errors?.length)) return answer.data;
    const [error] = answer?.errors ?? [];
    if (error?.type === 'RATE_LIMITED') throw tooOften();
    if (error?.message) throw new NotDone('github-unavailable', `GitHub says: ${brief(error.message)}`, null, true);
    throw problemOf(ended, host, false);
  }

  /** Reads what is only there as text, such as a log. */
  async text({ host }: Pick<Address, 'host'>, path: string): Promise<string> {
    const ended = await this.run(['api', '--hostname', host, '--method', 'GET', path], '');
    if (ended.code === 0) return ended.output;
    throw problemOf(ended, host, false);
  }

  /** Changes something at GitHub, once. When it throws and `isCertain` is false, look first whether it happened. */
  async send<T>(_: Ticket, { host }: Pick<Address, 'host'>, method: 'POST' | 'PATCH' | 'PUT', path: string, body: object): Promise<T> {
    const ended = await this.run(['api', '--hostname', host, '--method', method, path, '--input', '-'], JSON.stringify(body));
    const answer = parsed(ended.output);
    if (ended.code === 0 && answer) return answer as T;
    throw problemOf(ended, host, true);
  }

  /** The same for what only GraphQL can do. */
  async change<T>(_: Ticket, { host }: Pick<Address, 'host'>, query: string, variables: Record<string, unknown>): Promise<T> {
    const ended = await this.run(['api', 'graphql', '--hostname', host, '--input', '-'], JSON.stringify({ query, variables }));
    const answer = parsed(ended.output) as { data?: T | null; errors?: { message?: string }[] } | null;
    if (ended.code === 0 && answer?.data && !answer.errors?.length) return answer.data;
    if (answer?.errors?.[0]?.message) throw new NotDone('command-failed', `GitHub says: ${brief(answer.errors[0].message)}`, null, true);
    throw problemOf(ended, host, true);
  }

  /** When GitHub takes questions again, or null when it does not say. Asking this always works. */
  async limitedUntil({ host }: Pick<Address, 'host'>): Promise<number | null> {
    const { output } = await this.run(['api', '--hostname', host, '--method', 'GET', 'rate_limit', '--input', '-'], '{}').catch(() => ({ output: '' }));
    const limit = (parsed(output) as { resources?: { graphql?: { remaining?: number; reset?: number } } } | null)?.resources?.graphql;
    return limit?.remaining === 0 && limit.reset ? limit.reset * 1000 : null;
  }

  stop() {
    this.hasStopped = true;
    for (const child of this.running) child.kill();
  }

  private async run(args: string[], input: string): Promise<Ended> {
    const env = await this.host.env();
    if (this.hasStopped) throw new NotDone('plugin-off', 'Git is turned off.', null, true);
    return new Promise((done, fail) => {
      // Not in the folder of a project, so that nothing there says which account or repository it is.
      const child = spawn('gh', args, { cwd: homedir(), env: { ...env, ELECTRON_RUN_AS_NODE: undefined, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: 'cat', GH_DEBUG: undefined, NO_COLOR: '1', CLICOLOR_FORCE: undefined } });
      this.running.add(child);
      const timer = setTimeout(() => child.kill(), PATIENCE);
      let output = '';
      let said = '';
      child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
      child.stderr.setEncoding('utf8').on('data', (text: string) => (said = (said + text).slice(-4000)));
      child.stdin.on('error', () => {}); // It may end before it reads.
      child.stdin.end(input);
      child.on('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        this.running.delete(child);
        if (error.code !== 'ENOENT') return fail(new NotDone('github-unavailable', `\`gh\` does not start: ${error.code}.`, 'Try `gh` in a terminal.', true));
        fail(new SignInNeeded('GitHub’s program `gh` is not on this computer.', 'Install it, for example with `brew install gh`, and sign in with `gh auth login`. Puffin notices it by itself.'));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        this.running.delete(child);
        done({ code, output, said });
      });
    });
  }
}

function problemOf({ code, output, said }: Ended, host: string, isSending: boolean): NotDone {
  const status = Number(/\(HTTP (\d{3})\)/.exec(said)?.[1]) || null;
  const signIn = `Run \`gh auth login${host === 'github.com' ? '' : ` --hostname ${host}`}\` in a terminal. Puffin notices it by itself.`;
  // It has no login at all, so nothing was sent.
  if (code === 4 || (status === null && /gh auth login/.test(said))) return new SignInNeeded(`You are not signed in to ${host === 'github.com' ? 'GitHub' : host}.`, signIn);
  if (status === 401) return new SignInNeeded(`${host === 'github.com' ? 'GitHub' : host} does not take your login any more.`, signIn, status);
  if (status === 429 || (status === 403 && /rate limit/i.test(said + output))) return tooOften();
  const words = brief(reasonIn(output) || said.replace(/^gh: /, '').replace(/ \(HTTP \d{3}\)/, ''));
  if (status !== null && status < 500) return new NotDone(status === 404 ? 'not-found' : 'command-failed', status === 404 ? 'GitHub does not have this, or does not show it to your account.' : `GitHub says: ${words}`, null, true, status);
  return new NotDone('github-unavailable', 'GitHub did not answer.', 'Look whether you are online, then try again.', !isSending, status);
}

const tooOften = () => new NotDone('github-unavailable', 'GitHub wants fewer questions from your account for now.', 'Wait a few minutes, then try again.', true, 429);

/** GitHub says in a list what is wrong with each field. */
function reasonIn(output: string): string {
  const { message, errors } = (parsed(output) ?? {}) as { message?: unknown; errors?: unknown };
  const more = (Array.isArray(errors) ? errors : []).flatMap((one: unknown) => (typeof one === 'string' ? [one] : typeof (one as { message?: unknown } | null)?.message === 'string' ? [(one as { message: string }).message] : []));
  return more.length ? more.join(' ') : typeof message === 'string' ? message : '';
}

const brief = (text: string) => visible(text.trim()).slice(0, MOST_SAID);

function parsed(text: string): object | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}
