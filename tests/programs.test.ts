import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { identify, spawnRecorded, startOf } from '../src/engine/leftovers.ts';
import { foundIn, isServer, plain, Programs } from '../src/engine/programs.ts';
import { Store } from '../src/engine/store.ts';
import { agentThat, eventually, online, replaced, start, startChat, stop, TestClient, until } from './engine-client.ts';

// What an agent leaves running, with real processes. The scripted agent starts them as a command of an agent does.

let place: string;
beforeEach(() => {
  place = mkdtempSync(join(tmpdir(), 'puffin-programs-'));
  // It says who it is, and notes what ends it. With `deaf` it does not listen to that.
  writeFileSync(join(place, 'program.cjs'), `
    const { appendFileSync, writeFileSync } = require('fs');
    const [, , name, kind] = process.argv;
    writeFileSync(__dirname + '/' + name, String(process.pid));
    process.on('SIGTERM', () => { appendFileSync(__dirname + '/' + name + '-heard', 'SIGTERM '); if (kind !== 'deaf') process.exit(); });
    if (kind === 'parent') require('child_process').spawn(process.execPath, [__filename, name + '-child', 'port'], { stdio: 'inherit' });
    if (kind === 'port') require('http').createServer((_, answer) => answer.end('hello')).listen(0, '127.0.0.1', function () { writeFileSync(__dirname + '/' + name + '-port', String(this.address().port)); });
    setTimeout(() => {}, 120000);
  `);
});
const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It ended, as it should.
    }
  }
  rmSync(place, { recursive: true, force: true });
});

const isAlive = (pid: number) => identify(pid) !== null;
const read = (name: string) => readFileSync(join(place, name), 'utf8');
const program = (name: string, kind = '') => `node ${join(place, 'program.cjs')} ${name} ${kind}`.trim();
const pidOf = async (name: string) => {
  await eventually(() => expect(Number(read(name))).toBeGreaterThan(0));
  const pid = Number(read(name));
  pids.push(pid);
  return pid;
};
const ask = (...commands: string[]) => ['Start it.', ...commands.map((command) => `leave running: ${command}`)].join('\n');
const running = (client: TestClient, chatId: string) => client.chat(chatId).programs ?? [];
/** Restarts the engine as after a crash: it ends nothing. */
const crash = async () => {
  stop();
  await start();
  return online();
};
const said = (client: TestClient, chatId: string) => client.chat(chatId).items.findLast((item) => item.kind === 'step');

test('a server goes on after the turn, and the window hears its command, since when and its port', async () => {
  const client = await online();
  const began = Date.now();
  const chatId = await startChat(client, ask(program('web', 'port')));
  await until(client, chatId, 'Done');
  const pid = await pidOf('web');
  await eventually(() => expect(running(client, chatId)[0]?.ports).toHaveLength(1));
  const [web, ...others] = running(client, chatId);
  expect(others).toEqual([]);
  expect(web).toMatchObject({ chatId, command: `node ${join(place, 'program.cjs')} web port`, ports: [Number(read('web-port'))] });
  expect(Math.abs(web!.startedAt - began)).toBeLessThan(10_000);
  expect(await (await fetch(`http://127.0.0.1:${web!.ports[0]}`)).text()).toBe('hello');
  // Another window gets it at once, and another turn leaves it alone.
  expect(running(await online(new TestClient()), chatId)).toEqual([web]);
  await client.ask('sendMessage', { chatId, text: 'long' });
  await until(client, chatId, 'Working');
  await client.ask('stopTurn', { chatId });
  await until(client, chatId, 'Stopped');
  expect(isAlive(pid)).toBe(true);
  expect(running(client, chatId)).toEqual([web]);
});

test.each([
  ['with nohup', (command: string) => `nohup ${command}`],
  ['in a session of its own', (command: string) => `perl -e 'use POSIX; fork and exit; POSIX::setsid(); exec @ARGV' ${command}`],
  ['in a shell', (command: string) => `sh -c '${command}; true'`],
])('it goes on and can be stopped: %s', async (_, how) => {
  const client = await online();
  const chatId = await startChat(client, ask(how(program('web', 'port'))));
  await until(client, chatId, 'Done');
  const pid = await pidOf('web');
  await eventually(() => expect(running(client, chatId)).toMatchObject([{ command: `node ${join(place, 'program.cjs')} web port` }]));
  await client.ask('stopProgram', { chatId, programId: running(client, chatId)[0]!.id });
  expect(isAlive(pid)).toBe(false);
  await eventually(() => expect(client.chat(chatId)).not.toHaveProperty('programs'));
});

test('Stop ends one with its children and leaves the others, and Stop all ends also one that does not listen', async () => {
  const client = await online();
  const chatId = await startChat(client, ask(program('api', 'parent'), program('other'), program('deaf', 'deaf')));
  await until(client, chatId, 'Done');
  const [api, child, other, deaf] = [await pidOf('api'), await pidOf('api-child'), await pidOf('other'), await pidOf('deaf')];
  await eventually(() => expect(running(client, chatId).map(({ command, ports }) => [command.split('.cjs ')[1], ports.length])).toEqual([['api parent', 1], ['other', 0], ['deaf deaf', 0]]));
  await client.ask('stopProgram', { chatId, programId: running(client, chatId)[0]!.id });
  expect([api, child, other, deaf].map(isAlive)).toEqual([false, false, true, true]);
  await eventually(() => expect(running(client, chatId)).toHaveLength(2));
  await client.ask('stopProgram', { chatId, programId: 'one-that-ended-long-ago' });
  await client.ask('stopPrograms', { chatId });
  expect([other, deaf].map(isAlive)).toEqual([false, false]);
  expect(read('deaf-heard')).toBe('SIGTERM ');
  await eventually(() => expect(client.chat(chatId)).not.toHaveProperty('programs'));
});

test('one that ends by itself leaves the list', async () => {
  const client = await online();
  const chatId = await startChat(client, ask(program('web')));
  await until(client, chatId, 'Done');
  const pid = await pidOf('web');
  await eventually(() => expect(running(client, chatId)).toHaveLength(1));
  process.kill(pid, 'SIGKILL');
  await eventually(() => expect(client.chat(chatId)).not.toHaveProperty('programs'));
});

test('Stop of a turn ends what its running command started, and not what an earlier turn or command left', async () => {
  const client = await online();
  const chatId = await startChat(client, ask(program('first')));
  await until(client, chatId, 'Done');
  const first = await pidOf('first');
  await client.ask('sendMessage', { chatId, text: ask(program('second'), 'sleep 1.5; :', program('third')).replace('sleep 1.5; :', 'sleep 1') });
  const [second, third] = [await pidOf('second'), await pidOf('third')];
  await client.ask('stopTurn', { chatId });
  await until(client, chatId, 'Stopped');
  expect([first, second, third].map(isAlive)).toEqual([true, true, false]);
  await eventually(() => expect(running(client, chatId).map(({ command }) => command.split('.cjs ')[1])).toEqual(['first', 'second']));
});

test('the next engine goes on with them after a crash, and the chat says which ended meanwhile', async () => {
  let client = await online();
  const chatId = await startChat(client, ask(program('web', 'port'), program('gone')));
  await until(client, chatId, 'Done');
  const [web, gone] = [await pidOf('web'), await pidOf('gone')];
  await eventually(() => expect(running(client, chatId).map(({ ports }) => ports.length)).toEqual([1, 0]));
  const [before] = running(client, chatId);
  // Longer than the pause between two looks, so that nothing is new any more.
  stop();
  process.kill(gone, 'SIGKILL');
  await start();
  client = await online();
  expect(isAlive(web)).toBe(true);
  await client.ask('loadChat', { chatId });
  expect(running(client, chatId)).toEqual([before]);
  await eventually(() => expect(said(client, chatId)).toMatchObject({ title: 'Stopped a program', detail: expect.stringMatching(/ gone$/) as string, about: expect.stringContaining('ended while') as string }));
  await client.ask('stopProgram', { chatId, programId: before!.id });
  expect(isAlive(web)).toBe(false);
  client = await crash();
  expect(client.chat(chatId)).not.toHaveProperty('programs');
});

test('what ended while the engine was away is told once, also when nothing is left', async () => {
  let client = await online();
  const chatId = await startChat(client, ask(program('web')));
  await until(client, chatId, 'Done');
  const web = await pidOf('web');
  await eventually(() => expect(running(client, chatId)).toHaveLength(1));
  stop();
  process.kill(web, 'SIGKILL');
  await start();
  for (let count = 0; count < 2; count++) {
    client = await crash();
    await client.ask('loadChat', { chatId });
    await sleep(500);
    expect(client.chat(chatId).items.filter((item) => item.kind === 'step' && item.title === 'Stopped a program')).toHaveLength(1);
  }
});

test('in another time zone it is still the same process, also when an earlier version wrote it down', async () => {
  const usual = process.env.TZ;
  const store = new Store(place);
  try {
    process.env.TZ = 'Asia/Tokyo';
    const one = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    pids.push(one.pid!);
    const known = identify(one.pid!)!;
    expect(Math.abs(Date.parse(known.started) - Date.now())).toBeLessThan(5000);
    // As that version read it: in the zone of the moment.
    const old = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(one.pid)], { encoding: 'utf8', env: { LC_ALL: 'C', TZ: process.env.TZ } }).trim();
    expect(startOf(old)).toBe(known.started);
    process.env.TZ = 'America/New_York';
    expect(identify(one.pid!)).toEqual(known);
    process.env.TZ = 'Asia/Tokyo';
    store.addProcess({ ...known, started: old });
    await new Programs(store, () => []).takeUp(() => false);
    expect(isAlive(one.pid!)).toBe(false);
    expect(store.processes()).toEqual([]);
  } finally {
    if (usual === undefined) delete process.env.TZ;
    else process.env.TZ = usual;
    store.close();
  }
});

test('what a turn started that a crash broke off is ended', async () => {
  let client = await online();
  const chatId = await startChat(client, ask(program('web'), ...Array<string>(20).fill('sleep 5')));
  const pid = await pidOf('web');
  await sleep(700);
  client = await crash();
  expect(isAlive(pid)).toBe(false);
  expect(client.chat(chatId)).not.toHaveProperty('programs');
});

test('they end with the chat, and it says so after Undo', async () => {
  const client = await online();
  const chatId = await startChat(client, ask(program('web')));
  await until(client, chatId, 'Done');
  const pid = await pidOf('web');
  await eventually(() => expect(running(client, chatId)).toHaveLength(1));
  await client.ask('removeChat', { chatId });
  await eventually(() => expect(isAlive(pid)).toBe(false));
  await client.ask('restoreChat', { chatId });
  await eventually(() => expect(client.state.chats.has(chatId)).toBe(true));
  await client.ask('loadChat', { chatId });
  await eventually(() => expect(said(client, chatId)).toMatchObject({ title: 'Stopped a program', about: 'Puffin stopped this when you removed the chat.' }));
  expect(client.chat(chatId)).not.toHaveProperty('programs');
});

test('they end when Puffin quits, and not when an engine of another version takes over', async () => {
  stop();
  await start(0, undefined, 1500);
  let client = await online();
  const chatId = await startChat(client, ask(program('web')));
  await until(client, chatId, 'Done');
  const pid = await pidOf('web');
  await eventually(() => expect(running(client, chatId)).toHaveLength(1));
  await sleep(2500);
  expect(replaced).not.toHaveBeenCalled(); // A window is there.
  new TestClient({ build: 'newer' });
  await eventually(() => expect(replaced).toHaveBeenCalled());
  expect(isAlive(pid)).toBe(true);
  client.close();
  replaced.mockClear();
  stop();
  await start(0, undefined, 300);
  await eventually(() => expect(replaced).toHaveBeenCalled());
  expect(isAlive(pid)).toBe(false);
  client = await crash();
  await client.ask('loadChat', { chatId });
  await eventually(() => expect(said(client, chatId)).toMatchObject({ title: 'Stopped a program', about: 'Puffin stopped this when it quit.' }));
});

test('the engine stays when a window comes while it ends them, and follows new ones', async () => {
  let client = await online();
  const chatId = await startChat(client, ask(program('web', 'deaf')));
  await until(client, chatId, 'Done');
  const pid = await pidOf('web');
  await eventually(() => expect(running(client, chatId)).toHaveLength(1));
  client.close();
  stop();
  await start(0, undefined, 300);
  await eventually(() => expect(read('web-heard')).toContain('SIGTERM')); // It takes two seconds more.
  client = await online(new TestClient());
  await eventually(() => expect(isAlive(pid)).toBe(false));
  await sleep(1000);
  expect(replaced).not.toHaveBeenCalled();
  await client.ask('sendMessage', { chatId, text: ask(program('next')) });
  await eventually(() => expect(running(client, chatId)).toHaveLength(1));
  const next = await pidOf('next');
  client.close();
  await eventually(() => expect(replaced).toHaveBeenCalled());
  expect(isAlive(next)).toBe(false);
});

test('without the folder, the words of the agent around it, and what looks like a password', () => {
  const at = '/Users/a/copies/x/garden';
  const cases: [string, string, string][] = [
    ['/opt/homebrew/bin/node /Users/a/copies/x/garden/node_modules/.bin/vite --port 5173', '/opt/homebrew/bin/node', 'node node_modules/.bin/vite --port 5173'],
    ['npm run dev', 'npm run dev', 'npm run dev'],
    ['/bin/zsh -c while true; do date; sleep 1; done', '/bin/zsh', 'while true; do date; sleep 1; done'],
    [`/bin/zsh -c source /x/snapshot.sh 2>/dev/null || true && eval 'echo '\\''a'\\''' < /dev/null && pwd -P >| /tmp/y`, '/bin/zsh', `echo 'a'`],
    ['/x/server --api-key abc --password=def TOKEN=ghi --port 80', '/x/server', 'server --api-key ••• --password=••• TOKEN=••• --port 80'],
    ['/x/server postgres://me:pw@localhost/db sk-ant-1234', '/x/server', 'server postgres://•••@localhost/db •••'],
    ['/bin/zsh -c KEY=abc DB_PASS="a b" PORT=3000 npm run dev -- --token x1 --auth=y1', '/bin/zsh', 'KEY=••• DB_PASS=••• PORT=3000 npm run dev -- --token ••• --auth=•••'],
    ['/usr/bin/curl -u me:pw https://me:p@w@localhost/x', '/usr/bin/curl', 'curl -u me:••• https://•••@localhost/x'],
  ];
  for (const [command, name, shown] of cases) expect(plain(command, name, [at])).toBe(shown);
});

test('work with a server of its own is no server, and neither is what a debugger can look into', () => {
  const one = (pid: number, parent: number, program: string) => ({ pid, parent, group: 1, program, started: '2026-12-26T10:00:00.000Z' });
  const serves = (listed: ReturnType<typeof one>[], ports: [number, number[]][], commands: [number, string][]) => isServer(listed[0]!, listed, new Map(ports), new Map(commands));
  const three = [one(1, 0, 'npm'), one(2, 1, '/bin/sh'), one(3, 2, 'node')];
  expect(serves(three, [[3, [5173]]], [[1, 'npm run dev'], [3, 'node vite']])).toBe(true);
  expect(serves(three, [[3, [5173]]], [[1, 'node /opt/homebrew/bin/npm run dev'], [3, 'node vite']])).toBe(true);
  expect(serves(three, [], [[1, 'npm run dev'], [3, 'node vite']])).toBe(false); // Not yet.
  // Playwright starts the server that it tests.
  const test = [...three, one(4, 3, 'node')];
  expect(serves(test, [[4, [5173]]], [[1, 'npm test'], [3, 'node playwright test'], [4, 'node vite']])).toBe(false);
  expect(serves([one(1, 0, '/bin/zsh'), one(2, 1, 'node'), one(3, 1, 'node')], [[2, [5173]]], [])).toBe(false);
  const node = [one(1, 0, 'node')];
  expect(serves(node, [[1, [9229]]], [[1, 'node --inspect work.js']])).toBe(false);
  expect(serves(node, [[1, [9229, 5173]]], [[1, 'node --inspect=0 web.js']])).toBe(true);
  expect(serves(node, [[1, [5173]]], [[1, 'node web.js']])).toBe(true);
});

test('what starts a server again at every change is around it, also with something of its own beside it', () => {
  const one = (pid: number, parent: number, program = 'node') => ({ pid, parent, group: 1, program, started: '2026-12-26T10:00:00.000Z' });
  const serves = (command: string, inside = 'node server.js', ports: [number, number[]][] = [[2, [3000]]]) => isServer(one(1, 0), [one(1, 0), one(2, 1), one(3, 1)], new Map(ports), new Map([[1, command], [2, inside], [3, 'beside it']]));
  for (const command of ['node /p/node_modules/.bin/nodemon server.js', 'nodemon server.js', 'node /p/node_modules/.bin/next dev --turbopack', 'node /p/node_modules/.bin/tsx watch src/web.ts', '/usr/bin/python3 /p/.venv/bin/flask --app web run --debug', '/opt/Python.app/Contents/MacOS/Python -m uvicorn web:app --reload', '/usr/local/share/dotnet/dotnet watch run', 'dotnet /sdk/DotnetTools/dotnet-watch/dotnet-watch.dll run', 'node --watch server.js']) expect(serves(command), command).toBe(true);
  for (const command of ['node /p/node_modules/.bin/playwright test', 'node /p/node_modules/.bin/next build', 'node build.js --watch', 'node /p/node_modules/.bin/vitest watch', 'dotnet test', 'python3 -m pytest', 'node test/nodemon-like.js']) expect(serves(command), command).toBe(false);
  // It can start tests again too.
  expect(serves('nodemon --exec playwright test', 'node playwright test', [])).toBe(false);
});

test('a server that the agent waited for: the chat says once that it ended, and nothing when the user stopped it', async () => {
  const waits = agentThat(async (_, events) => {
    const agent = spawnRecorded('/bin/sh', [], {}, (pid) => events.process(pid));
    for (const name of ['web', 'api']) {
      const step = { action: 'command' as const, title: 'Run a command', detail: name, output: null };
      events.step(name, { ...step, state: 'working' });
      agent.stdin.write(`${program(name, 'port')} > /dev/null 2>&1 < /dev/null &\n`);
      await pidOf(name);
      events.step(name, { ...step, state: 'done' });
    }
    // It stays, as they are its children.
    await eventually(async () => expect(await events.staysFor(true)).toBe(true));
  });
  stop();
  await start(0, waits);
  let client = await online();
  const chatId = await startChat(client, 'Go.');
  await until(client, chatId, 'Done');
  const [web, api] = [await pidOf('web'), await pidOf('api')];
  await eventually(() => expect(running(client, chatId)).toHaveLength(2));
  stop(); // It is still known after a crash.
  await start(0, waits);
  client = await online();
  await client.ask('loadChat', { chatId });
  const steps = () => client.chat(chatId).items.filter((item) => item.kind === 'step' && item.title.endsWith('ended'));
  await client.ask('stopProgram', { chatId, programId: running(client, chatId).find(({ id }) => id.startsWith(`${api}-`))!.id });
  expect(steps()).toEqual([]);
  process.kill(web, 'SIGKILL');
  await eventually(() => expect(steps()).toMatchObject([{ title: 'A program ended', detail: expect.stringContaining(' web port') as string, about: 'This ended after the turn. The agent hears of it with your next message.' }]));
  await sleep(1500);
  expect(steps()).toHaveLength(1);
});

test('a shell counts only when nothing that it began is there, or when it begins that again and again', () => {
  const one = (pid: number, parent: number, program: string, second = 0, group = pid) => ({ pid, parent, group, program, started: `Fri Dec 26 10:00:${String(second).padStart(2, '0')} 2026` });
  const found = (...all: ReturnType<typeof one>[]) => foundIn(all).map(({ top, pids: own }) => [top.pid, own]);
  expect(found(one(1, 0, '/bin/sh'), one(2, 1, 'node'), one(3, 2, 'esbuild'))).toEqual([[2, [1, 2, 3]]]);
  expect(found(one(1, 0, '-zsh'), one(2, 1, 'node'), one(3, 1, 'api'))).toEqual([[2, [2]], [3, [3]]]);
  expect(found(one(1, 0, '/bin/sh'), one(2, 1, 'sleep', 30))).toEqual([[1, [1, 2]]]);
  expect(found(one(1, 0, 'npm'), one(2, 1, 'sh'), one(3, 2, 'node'))).toEqual([[1, [1, 2, 3]]]);
  // It lost its parent, and is in the group of the first.
  expect(found(one(1, 0, 'npm'), one(4, 0, 'node', 0, 1))).toEqual([[1, [1, 4]]]);
});
