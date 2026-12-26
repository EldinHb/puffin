import type { WebContents } from 'electron';
import { SourceMap, type SourceMapPayload } from 'node:module';
import { visible, type Box, type Pointed } from '../../protocol/index.ts';
import { shownAddress } from './addresses.ts';

// What there is to say about an element that the user points at. Everything here comes from the page, which
// can say what it wants, so it is only words: cut to a length, and passed on as those of others.

/** How long the page may take for one answer, in milliseconds. */
const PATIENCE = 4000;
/** Of a script with its map, in characters. */
const LONGEST_SCRIPT = 15_000_000;
/** Around the element in its picture, and the widest that this is sent. In pixels. */
const ROOM = 32;
const WIDEST = 900;
const LARGEST_PICTURE = 550_000;

export type Ask = (name: string, params?: object) => Promise<unknown>;

export interface Found {
  pointed: Pointed;
  /** Where the framework says that the element is written, as its source map names it. */
  source: { file: string; line: number } | null;
  /** In the view. */
  box: Box;
}

/** In a world of our own, so that the page cannot have changed what these functions do. Fields go without what was typed. */
const ABOUT = `function () {
  const isField = (one) => one.matches('textarea, select, input:not([type=button], [type=submit], [type=reset])') || one.isContentEditable;
  const typed = (one) => (one.isContentEditable ? one.textContent : one.value) || '';
  const named = [this, ...(this.labels || []), ...(this.getAttribute('aria-labelledby') || '').split(' ').map((id) => id && document.getElementById(id)).filter(Boolean)];
  const fields = named.flatMap((one) => [one, ...one.querySelectorAll('*')]).filter((one) => one.matches && isField(one));
  const isTyped = this.isContentEditable;
  const copy = this.cloneNode(true);
  const all = [copy, ...copy.querySelectorAll('*')];
  const originals = [this, ...this.querySelectorAll('*')];
  all.forEach((one, index) => {
    if (one.matches('script, style, template, noscript') && one !== copy) return one.remove();
    if (isField(originals[index]) || one.matches('input[type=hidden]')) {
      one.removeAttribute('value');
      one.textContent = '';
    }
    for (const name of ['srcset', 'srcdoc', 'nonce']) one.removeAttribute(name);
    for (const name of ['href', 'src', 'action', 'formaction', 'poster', 'data', 'ping']) if (one.hasAttribute(name)) one.setAttribute(name, one.getAttribute(name).startsWith('data:') ? 'data:' : one.getAttribute(name).split(/[?#]/)[0]);
  });
  const path = [];
  for (let one = this; one && one.nodeType === 1 && path.length < 6; one = one.parentElement || (one.getRootNode().host ?? null)) {
    const tag = one.tagName.toLowerCase();
    if (one.id) { path.unshift(tag + '#' + CSS.escape(one.id)); break; }
    const same = [...(one.parentElement ? one.parentElement.children : [])].filter((other) => other.tagName === one.tagName);
    path.unshift(tag + [...one.classList].slice(0, 2).map((name) => '.' + CSS.escape(name)).join('') + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(one) + 1) + ')' : ''));
  }
  const { x, y, width, height } = this.getBoundingClientRect();
  const style = getComputedStyle(this);
  return {
    title: document.title, window: { width: innerWidth, height: innerHeight }, box: { x, y, width, height },
    tag: this.tagName.toLowerCase(), selector: path.join(' > '),
    text: isTyped ? '' : copy.textContent.replace(/\\s+/g, ' ').trim().slice(0, 500), html: copy.outerHTML.slice(0, 1000),
    color: style.color, background: style.backgroundColor, font: [style.fontWeight, style.fontSize, style.fontFamily].join(' ').slice(0, 200),
    typed: fields.map((one) => typed(one).trim()).filter(Boolean).slice(0, 100),
  };
}`;

/** In the world of the page, where React keeps what it knows. Of a page that is built for users there is nothing to find. */
const WRITTEN = `function () {
  for (let one = this; one; one = one.parentElement) {
    const key = Object.keys(one).find((name) => name.startsWith('__reactFiber$'));
    if (!key) continue;
    const fiber = one[key];
    const owner = fiber._debugOwner;
    const type = owner && (owner.type || owner);
    const before = fiber._debugSource; // Before React 19.
    return {
      component: String((type && (type.displayName || type.name || (type.render && type.render.name))) || '').slice(0, 200),
      stack: String((fiber._debugStack && fiber._debugStack.stack) || '').slice(0, 20000),
      file: before ? String(before.fileName).slice(0, 2000) : '', line: before ? Number(before.lineNumber) : 0,
    };
  }
  return null;
}`;

interface About {
  title: string;
  window: { width: number; height: number };
  box: Box;
  tag: string;
  selector: string;
  text: string;
  html: string;
  color: string;
  background: string;
  font: string;
  typed: string[];
}

export const within = <T>(work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('The page did not answer.')), PATIENCE)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};
const words = (value: unknown, longest: number) => visible(typeof value === 'string' ? value : '').slice(0, longest);
const size = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0);

/** Asked by the page, so that it is as near as that and never gets what the page would not. */
export async function readIn(ask: Ask, contextId: number, address: string): Promise<string> {
  const expression = `fetch(${JSON.stringify(address)}).then((one) => (one.ok ? one.text() : '')).then((text) => (text.length > ${LONGEST_SCRIPT} ? '' : text))`;
  const { result } = (await within(ask('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true }))) as { result: { value?: unknown } };
  return typeof result.value === 'string' ? result.value : '';
}

/** Rejects when the element is not in the page itself but in a frame, or when it is gone. */
export async function lookAt(page: WebContents, asks: Ask, backendNodeId: number): Promise<Found> {
  const ask = (name: string, params?: object) => within(asks(name, params));
  const { frameTree } = (await ask('Page.getFrameTree')) as { frameTree: { frame: { id: string } } };
  const { executionContextId } = (await ask('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'puffin' })) as { executionContextId: number };
  const call = async (functionDeclaration: string, world?: number) => {
    const { object } = (await ask('DOM.resolveNode', { backendNodeId, ...(world !== undefined && { executionContextId: world }) })) as { object: { objectId: string } };
    const { result, exceptionDetails } = (await ask('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration, returnByValue: true })) as { result: { value?: unknown }; exceptionDetails?: unknown };
    if (exceptionDetails) throw new Error('The page gave no answer.');
    return result.value;
  };
  const read = (address: string) => readIn(asks, executionContextId, address);

  const about = (await call(ABOUT, executionContextId)) as About;
  const { nodes } = (await ask('Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: false }).catch(() => ({ nodes: [] }))) as { nodes: { role?: { value?: unknown }; name?: { value?: unknown } }[] };
  const name = words(nodes[0]?.name?.value, 300);
  const written = (await call(WRITTEN).catch(() => null)) as { component: string; stack: string; file: string; line: number } | null;
  const box = { x: size(about.box.x), y: size(about.box.y), width: size(about.box.width), height: size(about.box.height) };
  const zoom = page.getZoomFactor();
  return {
    box: { x: size(box.x * zoom), y: size(box.y * zoom), width: size(box.width * zoom), height: size(box.height * zoom) },
    source: written && (written.file ? { file: words(written.file, 2000), line: size(written.line) } : await sourceOf(written.stack, read).catch(() => null)),
    pointed: {
      address: withoutQuery(page.getURL()), title: words(about.title, 300), window: { width: size(about.window.width), height: size(about.window.height) },
      role: words(nodes[0]?.role?.value, 100), name: about.typed.some((one) => name.includes(one)) ? '' : name,
      tag: words(about.tag, 100), selector: words(about.selector, 600), text: words(about.text, 500), html: words(about.html, 1000),
      size: { width: box.width, height: box.height }, color: words(about.color, 100), background: words(about.background, 100), font: words(about.font, 200),
      component: words(written?.component, 200) || null, source: null, picture: await maskedPicture(page, box).catch(() => null),
    },
  };
}

function withoutQuery(address: string): string {
  const shown = shownAddress(address);
  return shown.split(/[?#]/)[0]!.slice(0, 2000);
}

/** After two frames, what the page looked like before is not in a picture any more. */
export const drawn = (page: WebContents) => within(page.executeJavaScriptInIsolatedWorld(999, [{ code: 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(1))))' }]));

const EMPTY = '{ color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; -webkit-text-security: none !important; }';
/** What is in fields and frames. */
const TYPED = `input, textarea, select, [contenteditable], [contenteditable] * ${EMPTY} iframe, frame, object, embed { visibility: hidden !important; }`;
/** What an agent does not read either. */
export const SECRET = 'input[type=password], [autocomplete*=password], [autocomplete*=one-time-code], [autocomplete*=cc-]';

const maskedPicture = (page: WebContents, box: Box) => without(page, TYPED, () => pictureOf(page, { box, widest: WIDEST, room: ROOM }));
export const FRAMES = 'iframe, frame, object, embed, fencedframe';

/** Whether a frame in it, at any depth, has something of another site. */
export const hasOthers = ({ mainFrame }: WebContents) => mainFrame.framesInSubtree.some((one) => one !== mainFrame && one.origin !== mainFrame.origin);

/** For an agent: a frame can show a site that nobody allowed it to see. */
export async function pictureForAgent(page: WebContents, box: Box | null, widest: number): Promise<string | null> {
  const take = (hides: boolean) => without(page, `:is(${SECRET}) ${EMPTY}${hides ? ` ${FRAMES} { visibility: hidden !important; }` : ''}`, () => pictureOf(page, { box, widest, room: 8 }));
  const hides = hasOthers(page);
  const picture = await take(hides);
  return !hides && hasOthers(page) ? take(true) : picture; // One came meanwhile.
}

/** While this works, a click goes through every frame to what is under it. The page cannot put one in the way at the last moment. */
export const besideFrames = <T>(page: WebContents, work: () => Promise<T>) => without(page, `${FRAMES} { pointer-events: none !important; }`, work);

/** The page cannot undo it: it is a style of the user. */
async function without<T>(page: WebContents, style: string, work: () => Promise<T>): Promise<T> {
  const key = await within(page.insertCSS(style, { cssOrigin: 'user' }));
  try {
    await drawn(page);
    return await work();
  } finally {
    await page.removeInsertedCSS(key).catch(() => {});
  }
}

/** Of what is in view, or only of this part with some room around it. At most this wide. */
export async function pictureOf(page: WebContents, { box, widest, room }: { box: Box | null; widest: number; room: number }): Promise<string | null> {
  const inside = (await within(page.executeJavaScriptInIsolatedWorld(999, [{ code: 'innerWidth' }]))) as number;
  const view = await within(page.capturePage());
  if (view.isEmpty()) return null;
  const all = view.getSize();
  // It has the pixels of the screen, and the page measures in its own, which zooming changes too.
  const scale = all.width / inside;
  const { x, y, width, height } = box ?? { x: 0, y: 0, width: all.width / scale, height: all.height / scale };
  const [left, top] = [Math.max(0, (x - room) * scale), Math.max(0, (y - room) * scale)].map(Math.round) as [number, number];
  const part = { x: left, y: top, width: Math.round(Math.min(all.width, (x + width + room) * scale)) - left, height: Math.round(Math.min(all.height, (y + height + room) * scale)) - top };
  if (part.width <= 0 || part.height <= 0) return null;
  const cut = box ? view.crop(part) : view;
  const picture = `data:image/jpeg;base64,${(part.width > widest ? cut.resize({ width: widest }) : cut).toJPEG(80).toString('base64')}`;
  return picture.length > LARGEST_PICTURE ? null : picture;
}

/** React 19 only knows a place in the script that the browser got. The map of that script knows the file. */
export async function sourceOf(stack: string, read: (address: string) => Promise<string>): Promise<Found['source']> {
  const places = [...stack.matchAll(/(https?:\/\/[^\s()]+):(\d+):(\d+)/g)].slice(0, 12);
  for (const [, address, line, column] of places) {
    if (/\/node_modules\/|react[\w.-]*jsx/.test(address!)) continue;
    const map = await mapOf(address!, read);
    const written = map && writtenAt(map, Number(line) - 1, Number(column) - 1, address!);
    if (written && !written.file.includes('/node_modules/')) return written;
  }
  return null;
}

async function mapOf(address: string, read: (address: string) => Promise<string>): Promise<SourceMap | null> {
  const script = await read(address);
  const named = [...script.matchAll(/^[ \t]*\/\/[#@] sourceMappingURL=(\S+)[ \t]*$/gm)].at(-1)?.[1];
  return named ? mapNamed(named, address, read) : null;
}

/** `named` is what a script or a style sheet says of its map. */
export async function mapNamed(named: string, address: string, read: (address: string) => Promise<string>): Promise<SourceMap> {
  const inside = /^data:application\/json[^,]*?(;base64)?,(.*)$/s.exec(named);
  const text = inside ? (inside[1] ? Buffer.from(inside[2]!, 'base64').toString('utf8') : decodeURIComponent(inside[2]!)) : await read(new URL(named, address).href);
  const payload = JSON.parse(text) as SourceMapPayload;
  const root = payload.sourceRoot ? `${payload.sourceRoot.replace(/\/$/, '')}/` : '';
  return new SourceMap({ ...payload, sourceRoot: '', sources: payload.sources.map((one) => (!one || /^[a-z][\w+.-]*:|^\//i.test(one) ? (one ?? '') : root + one)) });
}

/** Where the line and column of what the browser got are written, both from 0. Null when the map does not know. */
export function writtenAt(map: SourceMap, line: number, column: number, address: string): { file: string; line: number } | null {
  const entry = map.findEntry(line, column);
  return 'originalSource' in entry && entry.originalSource ? { file: words(fileOf(entry.originalSource, address), 2000), line: entry.originalLine + 1 } : null;
}

/** The path in it, whatever the tool that made the map puts before that. */
function fileOf(source: string, script: string): string {
  const own = /^(?!https?:)[a-z][\w+.-]*:\/\/[^/]*\/(.*)$/is.exec(source)?.[1];
  const path = own ?? new URL(source, script).pathname;
  try {
    return decodeURIComponent(path.split('?')[0]!);
  } catch {
    return path;
  }
}
