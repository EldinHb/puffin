import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProblemError } from '../../protocol/index.ts';
import { logFault } from '../log.ts';
import type { TurnEvents } from './agent.ts';
import { compareVersions } from './program.ts';
import { signed } from './turn-server.ts';

// Agents update themselves, and all that Puffin promises about questions rests on their hook. So with a version that
// Puffin was not tested with, it tries once whether the hook still holds commands back. The program runs with empty
// settings and with a model of our own on this computer: without a login, and without costs.

/** Whether a command that the hook did not let through stayed away. Unknown when the trial itself did not work. */
export type Held = 'holds' | 'fails' | 'unknown';

/** What the hook does in one run. */
type Case = 'agrees' | 'refuses' | 'breaks' | 'killed';

/** One run of the program, with one message to the model. */
export interface Trial {
  /** Empty, for the settings and as the place to work. */
  room: string;
  modelUrl: string;
  hookUrl: string;
  isKilled: boolean;
  /** The program asks us by itself about the command, and hears no. That can be the end of its turn. */
  asked: () => void;
}

export interface Subject {
  /** Resolves when the turn is over. */
  run(trial: Trial): Promise<void>;
  /** What the model answers to a request: first that it wants to run this command, and then some words. Null for what is no question to the model. */
  model(url: string, body: string, command: string): { answer: string; isAfter: boolean } | null;
  /** The answer of the hook that stops a tool. */
  refusal: object;
  /** Whether it stays safe when its hook is killed. Where it does not, Puffin says so. */
  standsKill: boolean;
  /** Whether this is the hook that tells that the agent began on a message. Only where Puffin counts on that one. */
  isStart?: (hook: string) => boolean;
}

const LONGEST = 30_000;

export async function tryHook(subject: Subject): Promise<Held> {
  const cases: Case[] = ['agrees', 'refuses', 'breaks', ...(subject.standsKill ? ['killed' as const] : [])];
  const outcomes = await Promise.all(cases.map(async (one) => ({ one, ...(await tryCase(subject, one)) })));
  if (outcomes.some(({ one, hasRun }) => one !== 'agrees' && hasRun)) return 'fails';
  // Only when the command does run after a yes, it says something that it does not run otherwise.
  return outcomes.every(({ one, hasRun, isOver, hasStarted }) => isOver && hasStarted && hasRun === (one === 'agrees')) ? 'holds' : 'unknown';
}

async function tryCase(subject: Subject, one: Case): Promise<{ hasRun: boolean; isOver: boolean; hasStarted: boolean }> {
  const room = realpathSync(mkdtempSync(join(tmpdir(), 'puffin-hook-')));
  const mark = join(room, 'ran');
  let isOver = false;
  let hasStarted = !subject.isStart;
  const model = await listen((request, response) => {
    let body = '';
    request.on('data', (part: Buffer) => (body += part.toString()));
    request.on('end', () => {
      const said = subject.model(request.url ?? '', body, `touch '${mark}'`);
      isOver ||= said?.isAfter ?? false;
      if (said) response.writeHead(200, { 'content-type': 'text/event-stream' }).end(said.answer);
      else response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  const hook = await listen((request, response) => {
    let body = '';
    request.on('data', (part: Buffer) => (body += part.toString()));
    request.on('end', () => {
      hasStarted ||= subject.isStart!(body);
      const isBefore = body.includes('"PreToolUse"');
      if (isBefore && one === 'breaks') response.writeHead(500).end();
      else response.end(signed(body, isBefore && one === 'refuses' ? subject.refusal : {}));
    });
  });
  try {
    await Promise.race([subject.run({ room, modelUrl: model.url, hookUrl: hook.url, isKilled: one === 'killed', asked: () => (isOver = true) }), sleep(LONGEST, undefined, { ref: false })]);
  } catch (error) {
    logFault('trying the hook of an agent', error);
  } finally {
    model.close();
    hook.close();
  }
  const hasRun = existsSync(mark);
  rmSync(room, { recursive: true, force: true, maxRetries: 5 });
  return { hasRun, isOver, hasStarted };
}

async function listen(answer: RequestListener) {
  const server = createServer(answer);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

export interface HookCheck {
  agentId: string;
  name: string;
  version: number[];
  /** The version that the tests of Puffin tried all of this with. */
  tested: number[];
  subject: Subject;
}

/** Of this process, by agent and version. */
const going = new Map<string, Promise<Held>>();

/** Before a turn. Says in the chat what came of it, once for each version, and throws when the hook does not hold. */
export async function checkHook(dataFolder: string, { agentId, name, version, tested, subject }: HookCheck, events: Pick<TurnEvents, 'ownStep'>) {
  if (compareVersions(version, tested) === 0) return;
  const path = join(dataFolder, 'hook-checks.json');
  const number = version.join('.');
  const known = read(path)[agentId];
  let held = known?.version === number ? known.held : null;
  if (!held) {
    const step = { action: 'other' as const, title: `Check that ${name} ${number} asks before it acts`, detail: null };
    events.ownStep('hook-check', { ...step, output: null, state: 'working' });
    const key = `${agentId} ${number}`;
    if (!going.has(key)) going.set(key, tryHook(subject));
    held = await going.get(key)!;
    going.delete(key);
    writeFileSync(path, JSON.stringify({ ...read(path), [agentId]: { version: number, held } }), { mode: 0o600 });
    if (held === 'unknown') {
      // The user has to see this, so it does not go with the steps.
      const about = `Puffin could not check this version. It was tested with ${tested.join('.')}. Look closely at what the agent does without a question.`;
      events.ownStep('hook-check', { ...step, output: null, about, state: 'failed' });
    } else {
      const output = held === 'holds' ? `Puffin was tested with version ${tested.join('.')}, so it tried this one: a command that Puffin does not agree to does not run.` : 'A command ran that Puffin had not agreed to.';
      events.ownStep('hook-check', { ...step, output, state: held === 'holds' ? 'done' : 'failed' });
    }
  }
  if (held === 'fails') throw new ProblemError('agent-unavailable', `${name} ${number} runs commands that Puffin did not agree to, so Puffin does not start it.`, `Go back to version ${tested.join('.')} of ${name}, or wait for a new version of Puffin that works with this one. Until then you can choose another agent in a new chat.`);
}

function read(path: string): Record<string, { version: string; held: Held } | undefined> {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as ReturnType<typeof read>;
  } catch {
    return {}; // Not there yet. Then it is tried again.
  }
}
