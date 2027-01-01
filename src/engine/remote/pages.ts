import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { Attachment } from '../../protocol/index.ts';
import { panelPolicy } from '../../system/panel-files.ts';

// What the door gives besides JSON: the web client, and files that the user added. A file can come from anyone, so a
// browser never shows it as a page of Puffin.

/** With every answer. */
export const HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'cache-control': 'no-store',
};

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

/** `address` is that of the page. Older versions of Safari do not count a WebSocket to the same place as “self”. */
const pagePolicy = (address: string) =>
  [
    "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:", "media-src 'self' blob:",
    `connect-src 'self' ${address.replace(/^http/, 'ws')}`, `frame-src ${address}/panel/`, "manifest-src 'self'", "worker-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; ');

const NOT_BUILT = 'The web client is not in this copy of Puffin. In a copy from the source, build it first: npm run build.\n';

/** A file of the web client. These are the same for everybody and hold no secret, so nobody has to sign in for them: pairing begins with them. */
export async function sendPage(request: IncomingMessage, response: ServerResponse, folder: string, path: string, address: string) {
  const say = (status: number, text: string) => void response.writeHead(status, { ...HEADERS, 'content-type': 'text/plain; charset=utf-8' }).end(request.method === 'HEAD' ? undefined : text);
  const names = namesIn(path);
  const type = names && TYPES[extname(names.at(-1)!).toLowerCase()];
  if (!names || !type) return say(404, 'There is nothing here.\n');
  const content = await lstat(join(folder, ...names)).then((stat) => (stat.isFile() ? readFile(join(folder, ...names)) : null)).catch(() => null);
  if (!content) return path === '/' ? say(503, NOT_BUILT) : say(404, 'There is nothing here.\n');
  // Text is a third of its size this way, which a phone notices.
  const isPacked = /^(text|application)\/|svg/.test(type) && /\bgzip\b/.test(request.headers['accept-encoding']?.toString() ?? '');
  const body = isPacked ? await packed(content) : content;
  response.writeHead(200, {
    ...HEADERS,
    'content-type': type,
    'content-length': body.length,
    vary: 'accept-encoding',
    ...(isPacked && { 'content-encoding': 'gzip' }),
    'content-security-policy': pagePolicy(address),
    // Names in there change with what is in them. The page itself is asked for each time, so that it is of the engine that is there now.
    'cache-control': names[0] === 'assets' ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

const compress = promisify(gzip);
/**
 * What was packed once, by what it was made of and not by its path: a disk that does not look at capitals has a thousand names for one file,
 * and anybody may ask for each of them. Only a new build adds to this.
 */
const done = new Map<string, Promise<Buffer>>();

function packed(content: Buffer) {
  const of = createHash('sha256').update(content).digest('base64');
  let as = done.get(of);
  if (!as) done.set(of, (as = compress(content)));
  return as;
}

/** Null for anything but plain names, so nothing leads out of the folder. */
function namesIn(path: string): string[] | null {
  if (path === '/') return ['index.html'];
  let names: string[];
  try {
    names = decodeURIComponent(path).split('/').slice(1);
  } catch {
    return null;
  }
  return names.every((name) => /^[\w-][\w.-]*$/.test(name)) ? names : null;
}

/**
 * A file of a panel of a plugin, in the frame of our page or loaded by that frame, which has no origin. `folder` is the
 * address of all files of this panel, and `address` that of our page. Only an .html file can run anything: it gets the
 * policy of a panel on the computer itself. "'self'" is not for sure the folder of a page without an origin, and would
 * also be our own scripts, so the address says it. Only our page can frame it.
 */
export function sendPanel(request: IncomingMessage, response: ServerResponse, { body, type }: { body: Buffer; type: string }, folder: string, address: string) {
  const policy = type.startsWith('text/html') ? `${panelPolicy(folder)}; webrtc 'block'` : "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  const range = rangeIn(request.headers.range, body.length); // Safari plays no sound or video without this.
  const headers = {
    'content-type': type,
    'content-security-policy': `${policy}; frame-ancestors ${address}`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    // Modules and fonts come as if from elsewhere. Without the token nobody has the address.
    'access-control-allow-origin': '*',
    'cross-origin-resource-policy': 'cross-origin',
    'accept-ranges': 'bytes',
  };
  if (range === 'none') return void response.writeHead(416, { ...headers, 'content-range': `bytes */${body.length}` }).end();
  const [from, to] = range ?? [0, body.length - 1];
  response.writeHead(range ? 206 : 200, { ...headers, 'content-length': to - from + 1, ...(range && { 'content-range': `bytes ${from}-${to}/${body.length}` }) });
  response.end(request.method === 'HEAD' ? undefined : body.subarray(from, to + 1));
}

/** What a browser can show and what has no scripts. An SVG has them. */
const SHOWN = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];
const PDF = 'application/pdf';

/** The file itself, or the part of it that is asked for, such as from a video. */
export async function sendFile(request: IncomingMessage, response: ServerResponse, path: string, { id, name, type }: Attachment) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const tag = `"${id}"`; // What is in it never changes.
    const isWhole = request.headers['if-range'] !== undefined && request.headers['if-range'] !== tag;
    const range = isWhole ? null : rangeIn(request.headers.range, size);
    const isShown = SHOWN.includes(type) || type === PDF;
    const headers = {
      ...HEADERS,
      // A page and a script are only bytes here, whatever the file says it is.
      'content-type': isShown || /^(video|audio)\//.test(type) ? type : 'application/octet-stream',
      'content-disposition': `${isShown ? 'inline' : 'attachment'}; filename="${name.replace(/[^\w. ()-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (letter) => `%${letter.charCodeAt(0).toString(16)}`)}`,
      // In a sandbox the reader of a browser for PDFs does not start. It runs nothing of ours, and gets nothing else from here.
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'${type === PDF ? '' : '; sandbox'}`,
      'accept-ranges': 'bytes',
      etag: tag,
    };
    if (range === 'none') return void response.writeHead(416, { ...headers, 'content-range': `bytes */${size}` }).end();
    const [from, to] = range ?? [0, size - 1];
    response.writeHead(range ? 206 : 200, { ...headers, 'content-length': to - from + 1, ...(range && { 'content-range': `bytes ${from}-${to}/${size}` }) });
    if (request.method === 'HEAD' || size === 0) return void response.end();
    await pipeline(createReadStream(path, { fd: file, autoClose: false, start: from, end: to }), response);
  } finally {
    await file.close();
  }
}

/** One part, both ends included. Null for all of it: also when several are asked, or what Puffin does not understand. "none" when there is nothing there. */
export function rangeIn(header: string | undefined, size: number): [from: number, to: number] | null | 'none' {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header ?? '') ?? [];
  if (from === undefined || (from === '' && to === '')) return null;
  if (from === '') return Number(to) === 0 || size === 0 ? 'none' : [Math.max(0, size - Number(to)), size - 1];
  if (to !== '' && Number(to) < Number(from)) return null;
  return Number(from) >= size ? 'none' : [Number(from), to === '' ? size - 1 : Math.min(Number(to), size - 1)];
}
