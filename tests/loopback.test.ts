import { request } from 'node:http';
import { connect } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { listenFor, type Loopback } from '../src/app/loopback.ts';

// The port where the browser comes back after a sign-in.

let port: Loopback;
afterEach(() => port.close());

const ask = (path: string, { host = '127.0.0.1', name = `localhost:${port.port}`, method = 'GET' } = {}) => new Promise<{ status: number; headers: object; body: string }>((resolve, reject) => {
  request({ host, port: port.port, path, method, headers: { host: name }, agent: false }, (response) => {
    let body = '';
    response.on('data', (part) => (body += String(part)));
    response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }));
  }).on('error', reject).end();
});
const isOpen = (host: string, at: number) => new Promise<boolean>((resolve) => {
  const socket = connect(at, host);
  socket.once('connect', () => (socket.destroy(), resolve(true)));
  socket.once('error', () => resolve(false));
});

test('it is on both addresses of this computer, says nothing of what came, and gives the whole address', async () => {
  const came: string[] = [];
  port = await listenFor((address) => (came.push(address), Promise.resolve(address.includes('code=right'))));
  expect(port.port).toBeGreaterThanOrEqual(49152);
  for (const host of ['127.0.0.1', '::1']) {
    const right = await ask('/login.example.com?code=right&state=x', { host });
    expect([right.status, right.body]).toEqual([200, expect.stringContaining('Go back to Puffin')]);
    expect(right.headers).toMatchObject({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': expect.stringContaining("default-src 'none'") as string });
    expect(right.body).not.toMatch(/right|<script/);
  }
  expect(came[0]).toBe(`http://localhost:${port.port}/login.example.com?code=right&state=x`);
  expect(await ask('/?code=wrong')).toMatchObject({ status: 404 });
  const count = came.length;
  for (const more of [{ name: 'evil.example' }, { name: `evil.example:${port.port}` }, { name: 'localhost' }, { method: 'POST' }, { method: 'OPTIONS' }]) expect([more, (await ask('/?code=right', more)).status]).toEqual([more, 404]);
  expect(came).toHaveLength(count);
});

test('one that goes wrong is no answer, and after the end nobody is there', async () => {
  port = await listenFor(() => Promise.reject(new Error('offline')));
  expect((await ask('/')).status).toBe(404);
  const at = port.port;
  port.close();
  expect(await Promise.all(['127.0.0.1', '::1'].map((host) => isOpen(host, at)))).toEqual([false, false]);
});
