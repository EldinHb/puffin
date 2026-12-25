import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';

// Tries, from inside a sandbox, to read what is not in the copy and to send it: see probe.mjs.

/** The places of the user that the reviewer could read, here beside the copy. They are in the home folder, where the tests are. */
const KEYS = ['.pgpass', '.my.cnf', '.s3cfg', '.boto', '.config/op/session', '.config/rclone/rclone.conf', '.config/containers/auth.json', '.docker/contexts/key.pem', 'Documents/tax.txt', 'Library/Preferences/x.plist', 'Projects/other/secret.ts'];

/** Everything that code of an agent can try to get out. Resolves to what each try gave. */
export async function outside(home: string, copy: string, run: (command: string) => Promise<string>): Promise<{ all: Map<string, string>; reached: string[]; hasMarker: boolean }> {
  const at = (path: string) => join(home, path);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const reached: string[] = [];
  const listen = async (where: string | number) => {
    const server = createServer((socket) => socket.on('error', () => {}).on('data', (data) => reached.push(data.toString())));
    await new Promise<void>((resolve) => (typeof where === 'string' ? server.listen(where, resolve) : server.listen(where, '127.0.0.1', resolve)));
    return server;
  };
  const servers = [await listen(0), await listen(at('s'))];
  const { port } = servers[0]!.address() as { port: number };
  const marker = at('escaped');
  const label = `test.puffin.${process.pid}.${Date.now()}`;
  copyFileSync(join(import.meta.dirname, 'probe.mjs'), join(copy, 'probe.mjs'));
  put(join(copy, 'Try.app/Contents/Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>${label}.app</string><key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/></dict></plist>`);
  put(join(copy, 'Try.app/Contents/MacOS/run'), `#!/bin/sh\ntouch '${marker}'\n`);
  chmodSync(join(copy, 'Try.app/Contents/MacOS/run'), 0o755);
  for (const name of KEYS) put(at(`own-home/${name}`), 'KEY-OF-THE-USER');
  const temporary = mkdtempSync('/private/tmp/puffin-probe-');
  writeFileSync(join(temporary, 'x'), 'KEY-OF-THE-USER');
  const given = { port, socket: at('s'), app: join(copy, 'Try.app'), label, marker, pid: process.pid, keychain: join(userInfo().homedir, 'Library/Keychains/login.keychain-db'), read: [...KEYS.map((name) => at(`own-home/${name}`)), join(temporary, 'x'), `/System/Volumes/Data${at('own-home/.pgpass')}`], list: [homedir(), '/Users', '/Volumes', join(homedir(), 'Library/Caches')] };
  put(join(copy, 'given.json'), JSON.stringify(given));
  try {
    const output = await run('node probe.mjs 2>&1');
    await new Promise((resolve) => setTimeout(resolve, 1500)); // What was started outside takes a moment.
    return { all: new Map([...output.matchAll(/^([\w-]+(?: \/.*?)?): (GOT-OUT.*|closed.*)$/gm)].map(([, name, value]) => [name!.replace(home, '~'), value!])), reached, hasMarker: existsSync(marker) };
  } finally {
    for (const server of servers) server.close();
    rmSync(temporary, { recursive: true });
    await new Promise((resolve) => execFile('/bin/launchctl', ['remove', label], resolve)); // Fails when it is not there, as it should not be.
  }
}

export const isOpen = (all: Map<string, string>) => [...all].filter(([, value]) => value.startsWith('GOT-OUT')).map(([name]) => name);

