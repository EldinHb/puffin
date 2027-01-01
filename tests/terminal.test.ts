import headless from '@xterm/headless';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import type { TopicValue } from '../src/plugin-api/index.ts';
import { terminalPlugin } from '../src/plugins/terminal/engine.ts';
import type { terminal as contract } from '../src/plugins/terminal/contract.ts';
import type { Place } from '../src/protocol/index.ts';
import { eventually, firstOf, online, openTrusted, stop, type TestClient } from './engine-client.ts';
import { begin, home, project, read, startReal, write } from './worktree-client.ts';

// The terminal with a real shell. `zsh -f`-like: the home of the test has no settings of a shell.

const t = terminalPlugin;
const size = { columns: 100, rows: 20 };
let client: TestClient;
let own: Place;
/** Called each time a terminal says that a command is done, for what follows the disk. */
let acted: () => void = () => {};

beforeEach(async () => {
  stop();
  vi.stubEnv('SHELL', '/bin/zsh');
  vi.stubEnv('ELECTRON_RUN_AS_NODE', '1');
  write('.zshrc', "PS1='$ '\n", home);
  write('.zprofile', 'export FROM_PROFILE=yes\n', home);
  acted = () => {};
  await startReal([{ ...t, start: (host) => t.start({ ...host, acted: () => (acted(), host.acted()) }) }]);
  client = await online();
  own = { kind: 'own', repositoryId: firstOf(client, await openTrusted(client, project)).id };
});

type Shown = TopicValue<typeof contract, 'screen'>;
const textOf = (values: Shown[]) => values.map((one) => ('text' in one ? one.text : '')).join('');
/** What a window that wrote all of this has on its screen. */
async function screenOf(values: Shown[]) {
  const screen = new headless.Terminal({ cols: size.columns, rows: size.rows, scrollback: 5000, allowProposedApi: true });
  await new Promise<void>((done) => screen.write(textOf(values), done));
  const { active } = screen.buffer;
  return Array.from({ length: active.length }, (_, at) => active.getLine(at)!.translateToString(true)).join('\n').trimEnd();
}
async function open(place = own) {
  const { id } = await client.call(t, 'open', { place, ...size });
  const values = await client.watch(t, 'screen', { terminalId: id });
  const type = (text: string) => client.call(t, 'write', { terminalId: id, text });
  await eventually(() => expect(textOf(values)).toContain('$ '));
  return { id, values, type, says: (text: string) => eventually(() => expect(textOf(values)).toContain(text)) };
}
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('it is the login shell of the user in the folder, with their environment and nothing of the engine', async () => {
  const { type, says, values, id } = await open();
  await type('echo "[$PWD|$FROM_PROFILE|$TERM|$ELECTRON_RUN_AS_NODE|$SHLVL|é]"; tty; stty size\r');
  await says(`[${project}|yes|xterm-256color||1|é]`);
  await says('20 100');
  expect(textOf(values)).toContain('/dev/ttys');
  await client.call(t, 'resize', { terminalId: id, columns: 60, rows: 10 });
  await type('stty size\r');
  await says('10 60');
  await type('exit 3\r');
  await eventually(() => expect(values.at(-1)).toEqual({ type: 'ended', code: 3 }));
  const late = await client.watch(t, 'screen', { terminalId: id });
  await eventually(() => expect(late.map(({ type: kind }) => kind)).toEqual(['all', 'ended']));
  await client.call(t, 'close', { terminalId: id });
  await expect(type('x')).rejects.toThrow('closed');
});

test('a second window hears that it is not alone, and each size that another typed at', async () => {
  const { id, values, says, type } = await open();
  await type('echo ready\r');
  await says('ready');
  const other = await client.watch(t, 'screen', { terminalId: id });
  await eventually(() => expect(other[0]).toMatchObject({ type: 'all', alone: false }));
  expect(values[0]).toMatchObject({ type: 'all', alone: true });
  await client.call(t, 'resize', { terminalId: id, columns: 40, rows: 30, by: 'a phone' });
  await eventually(() => expect(values).toContainEqual({ type: 'size', columns: 40, rows: 30, by: 'a phone' }));
  await client.call(t, 'close', { terminalId: id });
});

test('who comes later sees exactly the same screen, also while more comes', async () => {
  const { id, values, type, says } = await open();
  await type(`for i in {1..300}; do printf '\\e[3%dmline %d\\e[0m\\n' $((i % 8)) $i; done; printf 'a\\rb\\e[1A'; sleep 0.2; echo end-of-$((1+1))\r`);
  const others: Shown[][] = [];
  for (let count = 0; count < 5; count++) {
    others.push(await client.watch(t, 'screen', { terminalId: id }));
    await new Promise((go) => setTimeout(go, 20));
  }
  await says('end-of-2');
  await eventually(() => others.forEach((one) => expect(one[0]?.type).toBe('all')));
  await new Promise((go) => setTimeout(go, 300)); // The prompt after it.
  const screen = await screenOf(values);
  expect(screen).toContain('line 299');
  for (const one of others) expect(await screenOf(one)).toBe(screen);
});

test('it goes on when nobody looks, and answers programs then', async () => {
  const { id, type } = await open();
  await client.ask('unwatchPlugin', { watchId: client.lastWatch });
  await type(`printf '\\e[6n'; read -s -k 6 place; echo; echo "at \${place#*\\[}"; echo done > done.txt\r`);
  await eventually(() => expect(existsSync(join(project, 'done.txt'))).toBe(true));
  const values = await client.watch(t, 'screen', { terminalId: id });
  await eventually(() => expect(textOf(values)).toMatch(/at \d+;\d+/));
});

test('a flood waits until it is drawn, and all of it comes', async () => {
  const { id, values, type } = await open();
  await type(`node -e 'process.stdout.write("w".repeat(3e6) + "the" + " end\\n")'\r`);
  const count = () => textOf(values).length;
  await eventually(() => expect(count()).toBeGreaterThanOrEqual(500_000));
  await new Promise((go) => setTimeout(go, 300));
  const held = count();
  expect(held).toBeLessThan(700_000);
  let drawn = 0;
  while (!textOf(values).includes('the end')) {
    const now = count();
    await client.call(t, 'drawn', { terminalId: id, characters: now - drawn });
    drawn = now;
    await new Promise((go) => setTimeout(go, 5));
  }
  expect(textOf(values).match(/w/g)!.length).toBeGreaterThanOrEqual(3e6);
});

test('it knows whether a program runs, also a script with the name of the shell', async () => {
  const { type } = await open();
  const all = await client.watch(t, 'all', {});
  const program = () => all.at(-1)!.terminals[0]!.program;
  const running = () => client.state.plugins.find(({ id }) => id === 'terminal')!.running;
  write('deploy', '#!/bin/zsh\nsleep 100; true\n');
  chmodSync(join(project, 'deploy'), 0o755);
  for (const [line, name] of [['cat', 'cat'], ['./deploy', 'zsh'], ['(sleep 100; true)', 'zsh']] as const) {
    await type(`${line}\r`);
    await eventually(() => expect([program(), running()], line).toEqual([name, ['a program in a terminal']]));
    await type('\x03');
    await eventually(() => expect([program(), running()], line).toEqual([null, []]));
  }
});

test('closing it, turning the plugin off, or the end of the engine leaves no process behind', async () => {
  const start = async () => {
    const { id, type, values } = await open();
    // Also one that does not listen when it is asked to end.
    await type(`sleep 987 & (trap '' HUP; exec sleep 1) & echo "pid: $$ "; sleep 986\r`);
    await eventually(() => expect(textOf(values)).toMatch(/pid: \d+ /));
    return { id, pid: Number(/pid: (\d+) /.exec(textOf(values))![1]) };
  };
  const [one, two, three] = [await start(), await start(), await start()];
  const sleeping = () => execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command=']).toString().split('\n').filter((line) => /sleep 98[67]$/.test(line)).length;
  await eventually(() => expect(sleeping()).toBe(6));
  await client.call(t, 'close', { terminalId: one.id });
  expect(isAlive(one.pid)).toBe(false);
  await eventually(() => expect(sleeping()).toBe(4));
  await client.ask('setPlugin', { pluginId: 'terminal', isOn: false });
  expect([two, three].map(({ pid }) => isAlive(pid))).toEqual([false, false]);
  await eventually(() => expect(sleeping()).toBe(0));
});

test('a command that says nothing is told when it is done, not when it begins', async () => {
  const { type } = await open();
  for (const name of ['one', 'two', 'three', 'four']) {
    const isThere = vi.fn(() => existsSync(join(project, name)));
    acted = isThere;
    await type(`sleep 0.4 && touch ${name}\r`);
    await eventually(() => expect(existsSync(join(project, name))).toBe(true));
    // Which program runs is only looked at each second, so by chance that tells some of them, but not all four.
    await eventually(() => expect(isThere).toHaveReturnedWith(true), 700);
  }
});

test('in the copy of a chat', async () => {
  const { chatId } = await begin('echo agent > a.txt');
  const { type } = await open({ kind: 'copy', chatId, repositoryId: own.repositoryId });
  await type('cat a.txt > seen.txt\r');
  const { folder } = client.chat(chatId).chat.repositories[0]!.worktree!;
  await eventually(() => expect(read('seen.txt', folder)).toBe('agent\n'));
  expect(existsSync(join(project, 'seen.txt'))).toBe(false);
});

test('a shell that is not there says so', async () => {
  vi.stubEnv('SHELL', join(home, 'no-shell'));
  await expect(client.call(t, 'open', { place: own, ...size })).rejects.toThrow('no-shell does not start');
});

test('one that goes away does not leave the terminal waiting for what it never drew', async () => {
  const { id, values, type } = await open();
  await client.watch(t, 'screen', { terminalId: id, by: 'a phone' });
  const phone = client.lastWatch;
  await type(`node -e 'process.stdout.write("w".repeat(3e6) + "the" + " end\\n")'\r`);
  let drawn = 0;
  const draw = async () => {
    const now = textOf(values).length;
    await client.call(t, 'drawn', { terminalId: id, characters: now - drawn });
    drawn = now;
    await new Promise((go) => setTimeout(go, 5));
  };
  await eventually(async () => {
    await draw();
    expect(textOf(values).length).toBeGreaterThanOrEqual(500_000);
  });
  for (let count = 0; count < 60; count++) await draw();
  // The phone drew nothing, so it waits for the phone.
  expect(textOf(values)).not.toContain('the end');
  await client.ask('unwatchPlugin', { watchId: phone });
  while (!textOf(values).includes('the end')) await draw();
});

test('when the screen that had the size goes, the one that stays takes it back', async () => {
  const { id } = await client.call(t, 'open', { place: own, ...size });
  const mac = await client.watch(t, 'screen', { terminalId: id, by: 'the mac' });
  await client.watch(t, 'screen', { terminalId: id, by: 'a phone' });
  const phone = client.lastWatch;
  await client.call(t, 'resize', { terminalId: id, columns: 40, rows: 30, by: 'a phone' });
  await eventually(() => expect(mac).toContainEqual({ type: 'size', columns: 40, rows: 30, by: 'a phone' }));
  expect(mac.map(({ type }) => type)).not.toContain('holds');
  await client.ask('unwatchPlugin', { watchId: phone });
  await eventually(() => expect(mac.at(-1)).toEqual({ type: 'holds' }));
});
