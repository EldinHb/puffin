import { request } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { firstName, readAddress } from '../src/app/others/address.ts';
import { doorTo, inTailscale } from '../src/app/others/door-to.ts';
import { OtherList } from '../src/app/others/list.ts';
import { toProblem } from '../src/protocol/index.ts';

// The Puffins on other Macs: what the user may paste, and the list that is kept of them.

const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return toProblem(error);
  }
  throw new Error('It was taken.');
};

test.each([
  ['https://studio-mac.tail1234.ts.net/#pair=7KQ4M-X2R9T', 'https://studio-mac.tail1234.ts.net', '7KQ4M-X2R9T'],
  ['  https://studio-mac.tail1234.ts.net:8443/  ', 'https://studio-mac.tail1234.ts.net:8443', null],
  ['Studio-Mac.Tail1234.ts.net', 'https://studio-mac.tail1234.ts.net', null],
  ['https://studio-mac.tail1234.ts.net:443/a/page?x=1#other', 'https://studio-mac.tail1234.ts.net', null],
  ['https://studio-mac.tail1234.ts.net/#pair=<script>', 'https://studio-mac.tail1234.ts.net', null],
])('%s leads to %s', (text, address, code) => expect(readAddress(text)).toEqual({ address, code }));

test.each([
  'http://studio-mac.tail1234.ts.net', 'https://example.com', 'https://ts.net', 'https://evilts.net', 'https://mac.ts.net.example.com', 'https://example.com/#mac.ts.net', 'https://example.com/.ts.net',
  'https://sam@mac.tail.ts.net', 'https://mac.tail.ts.net@example.com', 'file:///etc/passwd', 'javascript://mac.ts.net', 'https://127.0.0.1:8443', 'http://localhost:3000', '-.ts.net', 'https://mac.tail.ts.net.', 'a b', `https://${'a'.repeat(3000)}.ts.net`,
])('%s is no address of a Puffin', (text) => expect(refusal(() => readAddress(text))).toMatchObject({ code: 'invalid', message: 'This is not an address of a Puffin. It ends in .ts.net.' }));

test('nothing, and the address of this Mac, say so; only a test can go to this computer', () => {
  expect(refusal(() => readAddress('  ')).message).toBe('Paste the link first.');
  expect(refusal(() => readAddress('https://mac.tail.ts.net/#pair=AAAAA', { own: 'https://mac.tail.ts.net' })).message).toBe('This is the address of this Mac. Copy the link on the other one.');
  expect(readAddress('https://mac.tail.ts.net:8443', { own: 'https://mac.tail.ts.net' }).address).toBe('https://mac.tail.ts.net:8443');
  expect(readAddress('http://127.0.0.1:5000/#pair=AAAAA', { mayBeHere: true })).toEqual({ address: 'http://127.0.0.1:5000', code: 'AAAAA' });
  expect(refusal(() => readAddress('http://example.com', { mayBeHere: true })).code).toBe('invalid');
});

test('until it says its name, a Mac has the first part of its address', () => {
  expect(firstName('https://studio-mac.tail1234.ts.net:8443')).toBe('studio-mac');
  expect(firstName('http://127.0.0.1:5000')).toBe('127.0.0.1:5000');
});

test('the way there only leads to what is inside of Tailscale, whatever else the name leads to', async () => {
  let came = 0;
  const server = createServer((socket) => (came++, socket.destroy()));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const name = 'studio.tail.ts.net';
  const tried: string[] = [];
  const through = async (...addresses: string[]) => {
    const door = doorTo(`https://${name}:${port}`, (host) => (tried.push(host), Promise.resolve(addresses.map((address) => ({ address })))));
    await door.listen();
    const status = await new Promise((resolve, reject) => {
      const headers = { 'proxy-authorization': `Basic ${Buffer.from(`${door.user}:${door.password}`).toString('base64')}` };
      const asked = request({ host: '127.0.0.1', port: door.port, method: 'CONNECT', path: `${name}:${port}`, headers });
      asked.on('connect', ({ statusCode }, socket) => (socket.destroy(), resolve(statusCode))).on('error', reject).end();
    });
    const fault = door.faultOf(new URL(`https://${name}:${port}`));
    door.close();
    return [status, fault];
  };
  const refused = [502, `Puffin cannot find ${name}.`];
  try {
    for (const one of ['127.0.0.1', '::1', '192.168.1.5', '10.0.0.5', '169.254.1.1', '100.63.255.255', '100.128.0.1', '198.51.100.7', '93.184.216.34', '2606:2800:220:1::1', 'fd00::1', 'fd7a:115c:a1e1::1']) expect([one, await through(one)]).toEqual([one, refused]);
    expect(await through('93.184.216.34', '192.168.1.5', '127.0.0.1')).toEqual(refused);
    expect(came).toBe(0);
    expect(new Set(tried)).toEqual(new Set([name]));
  } finally {
    server.close();
  }
});

test('of a name that leads inside of Tailscale and elsewhere, only the first counts', async () => {
  const all = ['93.184.216.34', '100.101.102.103', '192.168.1.5', '100.64.0.0', '100.127.255.255', 'fd7a:115c:a1e0::5', '2606:2800:220:1::1'];
  const found = await inTailscale(() => Promise.resolve(all.map((address) => ({ address }))))('studio.tail.ts.net');
  expect(found.map(({ address }) => address)).toEqual(['100.101.102.103', '100.64.0.0', '100.127.255.255', 'fd7a:115c:a1e0::5']);
});

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'puffin-others-'))));
afterEach(() => rmSync(folder, { recursive: true }));
const again = () => new OtherList(folder);
const names = (list: OtherList) => list.others.map(({ name }) => name);
const [STUDIO, GREENHOUSE] = ['https://studio.tail.ts.net', 'https://greenhouse.tail.ts.net'];

test('the list is there again at the next start, by name, and only for this user', () => {
  const list = again();
  expect(list.others).toEqual([]);
  const { id } = list.add(STUDIO);
  list.add(GREENHOUSE);
  list.change(id, { usedAt: 5, isOpen: true });
  expect(names(again())).toEqual(['greenhouse', 'studio']);
  expect(again().find(id)!.isAsking).toBe(false);
  list.change(id, { isAsking: true });
  expect(again().find(id)!.isAsking).toBe(true);
  expect(again().find(id)).toMatchObject({ address: STUDIO, usedAt: 5, isOpen: true });
  expect(again().at(GREENHOUSE)).toMatchObject({ usedAt: null, isOpen: false });
  expect(statSync(join(folder, 'others.json')).mode & 0o777).toBe(0o600);
  list.remove(id);
  expect(names(again())).toEqual(['greenhouse']);
  expect(refusal(() => list.known(id)).code).toBe('not-found');
});

test('a Mac says how it is called, until the user says it', () => {
  const list = again();
  const [one, two] = [list.add(STUDIO), list.add(GREENHOUSE)];
  expect(list.calls(one.id, '  Studio\u202e Mac\n')).toBe(true);
  expect(list.calls(one.id, 'Studio Mac')).toBe(false);
  expect(list.calls(one.id, ' \u200b')).toBe(false);
  // Another with the same name is told apart by its address.
  list.calls(two.id, 'studio mac');
  expect(names(list)).toEqual(['Studio Mac', 'studio mac (greenhouse)']);
  expect(list.calls(two.id, 'x'.repeat(100))).toBe(true);
  expect(list.known(two.id).name).toHaveLength(40);

  expect(refusal(() => list.rename(two.id, 'STUDIO MAC')).message).toBe('Another one is called “STUDIO MAC” already.');
  expect(refusal(() => list.rename(two.id, '  ')).message).toBe('A Puffin needs a name.');
  list.rename(two.id, ' Warm one ');
  expect(list.calls(two.id, 'Greenhouse Mac')).toBe(false);
  expect(again().known(two.id).name).toBe('Warm one');
});

test.each(['{', '{}', '{"others":[{"id":"x"}]}', '{"others":[null]}'])('a list that cannot be read (%s) is kept beside the new one, and nothing of the others is thrown away', (text) => {
  writeFileSync(join(folder, 'others.json'), text);
  const list = again();
  expect([list.others, list.isCertain]).toEqual([[], false]);
  list.add(STUDIO);
  const kept = readdirSync(folder).find((name) => name.startsWith('others.json-damaged-'));
  expect(readFileSync(join(folder, kept!), 'utf8')).toBe(text);
  expect(again().isCertain).toBe(false); // Also at the starts after it, until the user took the file away.
  rmSync(join(folder, kept!));
  expect(again().isCertain).toBe(true);
});
