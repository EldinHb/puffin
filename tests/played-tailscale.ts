import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Plays the program of Tailscale: a script with its own list of what is served, in a file. It answers as the real one does (1.102, by its
// source and by what `status --json` prints), and never touches that one.

export interface Played {
  status: Record<string, unknown> | null;
  serve: { TCP?: Record<string, object>; Web?: Record<string, { Handlers: Record<string, object> }>; AllowFunnel?: Record<string, boolean>; Foreground?: Record<string, object> };
  /** What `serve` does instead of its work. "page" gives an address and waits for ever, "nothing" says that all went well. "slowly" does it after a second. */
  serving?: 'page' | 'refuses' | 'nothing' | 'slowly';
  /** All that changed something. */
  calls: string[];
}

export const HOST = 'mac.example.ts.net';
export const signedIn = { BackendState: 'Running', Self: { ID: 'nMAC', DNSName: `${HOST}.`, HostName: 'Mac' }, CertDomains: [HOST], CurrentTailnet: { Name: 'example', MagicDNSEnabled: true }, Health: [] };

const SCRIPT = `
const { readFileSync, writeFileSync } = require('node:fs');
const [, script, ...args] = process.argv;
const place = script + '.json';
const now = JSON.parse(readFileSync(place, 'utf8'));
const fail = (text) => { process.stderr.write(text + '\\n'); process.exit(1); };
const save = () => writeFileSync(place, JSON.stringify(now));
if (args[0] === 'status') {
  if (!now.status) fail('failed to connect to local Tailscale service; is Tailscale running?');
  console.log(JSON.stringify(now.status));
} else if (args.join(' ') === 'serve status --json') {
  console.log(Object.keys(now.serve).length ? JSON.stringify(now.serve, null, 2) : 'null');
} else if (args[0] === 'serve') {
  now.calls.push(args.join(' '));
  save();
  if (now.serving === 'slowly') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  const port = /^--https=(\\d+)$/.exec(args.find((one) => one.startsWith('--https=')))[1];
  const name = now.status.Self.DNSName.replace(/\\.$/, '') + ':' + port;
  if (now.serving === 'page') {
    console.log('\\nServe is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         https://login.tailscale.com/f/serve?node=abc\\n');
    setInterval(() => {}, 1000);
  } else if (now.serving === 'refuses') fail('Access denied: serve config denied');
  else if (now.serving === 'nothing') process.exit(0);
  else if (args.at(-1) === 'off') {
    const handlers = now.serve.Web?.[name]?.Handlers;
    const mounts = args.includes('--set-path=/') ? ['/'] : Object.keys(handlers ?? {});
    if (!handlers || !mounts.every((one) => one in handlers)) fail('error: failed to remove web serve: handler does not exist');
    for (const one of mounts) delete handlers[one];
    if (!Object.keys(handlers).length) {
      delete now.serve.Web[name];
      if (now.serve.TCP) delete now.serve.TCP[port];
      if (now.serve.AllowFunnel) delete now.serve.AllowFunnel[name];
      for (const part of ['Web', 'TCP', 'AllowFunnel']) if (now.serve[part] && !Object.keys(now.serve[part]).length) delete now.serve[part];
    }
    save();
  } else {
    // As the real one: it writes over what is there, and says nothing of it.
    ((now.serve.Web ??= {})[name] ??= { Handlers: {} }).Handlers['/'] = { Proxy: args.at(-1) };
    (now.serve.TCP ??= {})[port] = { HTTPS: true };
    save();
  }
} else fail('Not played: ' + args.join(' '));
`;

export function playTailscale(folder: string, begin: Partial<Played> = {}) {
  const path = join(folder, 'played-tailscale');
  const read = () => JSON.parse(readFileSync(`${path}.json`, 'utf8')) as Played;
  const change = (more: Partial<Played>) => writeFileSync(`${path}.json`, JSON.stringify({ ...read(), ...more }));
  writeFileSync(`${path}.json`, JSON.stringify({ status: signedIn, serve: {}, calls: [], ...begin } satisfies Played));
  writeFileSync(path, `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(path, 0o755);
  return { path, read, change, programs: () => Promise.resolve([{ path, env: process.env }]) };
}
