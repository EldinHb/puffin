import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { spawnRecorded } from '../src/engine/leftovers.ts';

/** Runs this as a real agent runs a command: under a process of its own, and as a step. It leaves what that put in the background. */
export async function asCommand({ repositories }: TurnInput, events: TurnEvents, text: string) {
  const agent = spawnRecorded('/bin/sh', [], { cwd: repositories[0].folder }, (pid) => events.process(pid));
  const gone = once(agent, 'exit');
  const command = { action: 'command' as const, title: 'Run a command', detail: text, output: null };
  events.step('command', { ...command, state: 'working' });
  agent.stdin.end(`${text}\nsleep 0.3\n`);
  await sleep(200);
  await events.findStarted();
  await gone;
  events.step('command', { ...command, state: 'done' });
}
