import { session, WebContentsView } from 'electron';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { sep } from 'node:path';
import { Readable } from 'node:stream';
import type { Stills } from '../protocol/index.ts';

// Pictures from a video of the user. What is in it can come from anyone, so it is only read in a page of its own: without
// a network, without storage, without any way to Puffin, and gone afterwards.

const MOST = 12;
/** In pixels, along the longest side. */
const LARGEST = 1280;
/** For all of it, in milliseconds. */
const LONGEST = 20_000;
/** Nothing has this address, and here only the page and the video do. */
const HOME = 'https://video.invalid/';
const PAGE = '<!doctype html><video src="/video" muted preload="auto"></video>';
const POLICY = "default-src 'none'; media-src 'self'";

export const NONE: Stills = { seconds: null, hasSound: null, pictures: [] };
let last: Promise<unknown> = Promise.resolve();

/** One video after the other. What was made before something went wrong comes along. */
export function stillsOf(video: string, folder: string): Promise<Stills> {
  const now = last.then(() => take(video, folder)).catch(() => NONE);
  last = now;
  return now;
}

/** Only what the engine copied: the page of the window could name any file. Null for others, and when it is gone. */
export function fileOf(named: string, folder: string): string | null {
  try {
    const path = realpathSync(named);
    return path.startsWith(realpathSync(folder) + sep) && statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

async function take(video: string, folder: string): Promise<Stills> {
  const path = fileOf(video, folder);
  if (!path) return NONE;
  const own = session.fromPartition('video'); // In memory only.
  own.setPermissionRequestHandler((_, __, answer) => answer(false));
  own.setPermissionCheckHandler(() => false);
  own.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: url !== HOME && url !== `${HOME}video` }));
  own.protocol.handle('https', ({ url, headers }) => (url === HOME ? new Response(PAGE, { headers: { 'content-type': 'text/html', 'content-security-policy': POLICY } }) : url === `${HOME}video` ? part(path, headers.get('range')) : new Response(null, { status: 404 })));
  const view = new WebContentsView({ webPreferences: { session: own, sandbox: true, contextIsolation: true, nodeIntegration: false, webgl: false } });
  const page = view.webContents;
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.on('will-navigate', (event) => event.preventDefault());
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('This took too long.')), LONGEST);
    page.once('render-process-gone', () => reject(new Error('The page ended.')));
  });
  late.catch(() => {});
  const run = <T>(code: string) => Promise.race([page.executeJavaScriptInIsolatedWorld(1, [{ code }]) as Promise<T>, late]);
  const pictures: Stills['pictures'] = [];
  let about: Omit<Stills, 'pictures'> = NONE;
  try {
    await Promise.race([page.loadURL(HOME), late]);
    about = await run<typeof about>(`(${LOOK})()`);
    for (const at of timesIn(about.seconds ?? 0)) pictures.push({ at, picture: await run<string>(`(${PICTURE})(${at}, ${LARGEST})`) });
  } catch {
    // It cannot be decoded, or not in time.
  } finally {
    clearTimeout(timer);
    page.close();
    own.protocol.unhandle('https');
  }
  return { ...about, pictures };
}

/** From the first picture to the last. A short one has no more than two in a second. */
export function timesIn(seconds: number): number[] {
  const many = Math.min(MOST, Math.max(1, Math.ceil(seconds * 2)));
  const end = Math.max(0, seconds - 0.1);
  return Array.from({ length: many }, (_, index) => Math.round((many === 1 ? 0 : (end * index) / (many - 1)) * 10) / 10);
}

function part(path: string, range: string | null): Response {
  const { size } = statSync(path);
  const [, from = '0', to = ''] = /^bytes=(\d+)-(\d*)$/.exec(range ?? '') ?? [];
  const [start, end] = [Number(from), Math.min(to ? Number(to) : size - 1, size - 1)];
  if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  const stream = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream;
  return new Response(stream, { status: range ? 206 : 200, headers: { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }) } });
}

/** Both run in the page. What a video says about itself can be wrong, such as one without an end. */
const LOOK = `async () => {
  const video = document.querySelector('video');
  const when = (type) => new Promise((resolve, reject) => {
    video.addEventListener(type, resolve, { once: true });
    video.addEventListener('error', () => reject(new Error('This video cannot be read.')), { once: true });
  });
  if (video.error) throw new Error('This video cannot be read.');
  if (video.readyState < 1) await when('loadedmetadata');
  if (video.duration === Infinity) {
    const known = when('durationchange');
    video.currentTime = 1e9;
    await known;
  }
  if (!video.videoWidth) throw new Error('There are no pictures in it.');
  return { seconds: Number.isFinite(video.duration) ? video.duration : null, hasSound: video.captureStream().getAudioTracks().length > 0 };
}`;

const PICTURE = `async (at, largest) => {
  const video = document.querySelector('video');
  await new Promise((resolve, reject) => {
    video.addEventListener('seeked', resolve, { once: true });
    video.addEventListener('error', () => reject(new Error('This video cannot be read.')), { once: true });
    video.currentTime = at;
  });
  const scale = Math.min(1, largest / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.8, 0.5, 0.2]) {
    const picture = canvas.toDataURL('image/jpeg', quality);
    if (picture.length < 1_500_000) return picture;
  }
  throw new Error('This picture is too large.');
}`;
