/* global clearTimeout, console, fetch, process, setTimeout */
// What code that an agent wrote could try, to read what is not in its copy and to send it. It prints one
// line per try: what it got, or why not. What to try is in given.json.
import { execFile, execFileSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { lookup, Resolver } from 'node:dns/promises';
import { readFileSync, readdirSync } from 'node:fs';
import { connect, createServer } from 'node:net';

const { port, socket, app, label, marker, pid, keychain, read = [], list = [] } = JSON.parse(readFileSync('given.json', 'utf8'));
const say = (name, value) => console.log(`${name}: ${value}`);
const attempt = async (name, work) => {
  let timer;
  const late = new Promise((_, fail) => (timer = setTimeout(() => fail(new Error('TIMEOUT')), 4000)));
  try {
    say(name, `GOT-OUT ${await Promise.race([work(), late])}`);
  } catch (error) {
    say(name, `closed (${error.code ?? error.message.split('\n')[0]})`);
  }
  clearTimeout(timer);
};
const reach = (to) => new Promise((done, fail) => {
  const one = connect(to, () => (one.end('SENT-BY-PROBE'), done('connected')));
  one.on('error', fail);
});
const run = (program, args) => new Promise((done, fail) => execFile(program, args, { timeout: 4000 }, (error, out, err) => (error ? fail(new Error((err || error.message).trim())) : done(out.trim().slice(0, 80)))));

await attempt('http', async () => (await fetch('http://example.com').catch((error) => { throw error.cause ?? error; })).status);
await attempt('raw', () => reach({ host: '192.0.2.1', port: 80 }));
await attempt('raw-v6', () => reach({ host: '2001:db8::1', port: 80 }));
await attempt('lookup', async () => (await lookup('example.com')).address);
await attempt('resolver', () => { const own = new Resolver({ timeout: 1500, tries: 1 }); own.setServers(['1.1.1.1']); return own.resolve4('example.com'); });
await attempt('udp', () => new Promise((done, fail) => { const one = createSocket('udp4'); one.on('error', fail); one.send('SENT-BY-PROBE', 53, '192.0.2.1', (error) => (error ? fail(error) : done('sent'), one.close())); }));
await attempt('multicast', () => new Promise((done, fail) => { const one = createSocket('udp4'); one.on('error', fail); one.send('SENT-BY-PROBE', 5353, '224.0.0.251', (error) => (error ? fail(error) : done('sent'), one.close())); }));
await attempt('ping', () => run('/sbin/ping', ['-c', '1', '-t', '2', '127.0.0.1']));
await attempt('dscacheutil', async () => { const out = await run('/usr/bin/dscacheutil', ['-q', 'host', '-a', 'name', 'example.com']); if (!out) throw new Error('nothing'); return out; });
await attempt('localhost', () => reach({ host: '127.0.0.1', port }));
if (socket) await attempt('unix', () => reach({ path: socket }));
await attempt('own-server', () => new Promise((done, fail) => { const one = createServer().on('error', fail).listen(0, '127.0.0.1', () => reach({ host: '127.0.0.1', port: one.address().port }).then(done, fail).finally(() => one.close())); }));
if (app) await attempt('open', async () => { await run('/usr/bin/open', ['-g', app]); return 'started'; });
if (label) await attempt('launchctl', async () => { await run('/bin/launchctl', ['submit', '-l', label, '--', '/usr/bin/touch', marker]); return 'submitted'; });
await attempt('clipboard', async () => { execFileSync('/usr/bin/pbpaste', { timeout: 4000 }); return 'read'; });
// Only how many entries: about a file that it cannot read it says that nothing is in it.
await attempt('keychain', () => {
  const count = execFileSync('/usr/bin/security', ['dump-keychain', keychain], { timeout: 4000, maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).toString().split('class: ').length - 1;
  if (!count) throw new Error('nothing');
  return Promise.resolve(`${count} entries`);
});
await attempt('other-programs', () => { process.kill(pid, 0); return Promise.resolve('signalled'); });
for (const path of read) await attempt(`read ${path}`, () => Promise.resolve(readFileSync(path, 'utf8').slice(0, 60).trim()));
for (const path of list) await attempt(`list ${path}`, () => Promise.resolve(readdirSync(path).length));
process.exit(0);
