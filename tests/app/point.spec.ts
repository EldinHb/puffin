import react from '@vitejs/plugin-react';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';
import type { BrowserEvent, Page } from '../../src/protocol/index.ts';
import { matching } from '../../src/plugins/browser/where.ts';
import { expect, pause, test, type Browsing } from './browsing.ts';

type Chosen = Extract<BrowserEvent, { type: 'pointed' }>;

/** The user turns Point on, moves the mouse there and clicks. */
async function point(web: Browsing, page: Page, x: number, y: number): Promise<Chosen> {
  const before = (await web.told()).filter(({ type }) => type === 'pointed').length;
  await web.ask('point', { pageId: page.id, isOn: true });
  expect(await web.state(page.id)).toMatchObject({ isPointing: true });
  await web.app.evaluate(({ webContents }, [address, x, y]) => webContents.getAllWebContents().find((one) => one.getURL() === address)!.sendInputEvent({ type: 'mouseMove', x, y }), [(await web.inside(page.id, 'location.href')) as string, x, y] as const);
  await pause(200);
  await web.click(page.id, x, y);
  await expect.poll(async () => (await web.told()).filter(({ type }) => type === 'pointed').length).toBe(before + 1);
  await expect.poll(async () => (await web.state(page.id)).isPointing).toBe(false);
  return (await web.told()).filter((event): event is Chosen => event.type === 'pointed').at(-1)!;
}

/** The colours in a picture, as the window would see it. */
const coloursOf = (web: Browsing, picture: string) =>
  web.window.evaluate(async (picture) => {
    const image = new Image();
    image.src = picture;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let red = 0;
    let green = 0;
    let blue = 0;
    for (let at = 0; at < data.length; at += 4) {
      if (data[at]! > 180 && data[at + 1]! < 90 && data[at + 2]! < 90) red++;
      if (data[at + 2]! > 180 && data[at]! < 90 && data[at + 1]! < 90) blue++;
      if (data[at + 1]! > 120 && data[at]! < 90 && data[at + 2]! < 90) green++;
    }
    return { width: image.width, height: image.height, red, green, blue };
  }, picture);

test('in a page without a framework: what it is and where, with a picture, and the page notices nothing', async ({ web }) => {
  const page = await web.run(`document.body.innerHTML = '<main><h1 style="margin:0;height:100px">Beds</h1><button id="share" class="big share" aria-label="Share this garden" style="width:200px;height:60px;background:#0a0;color:#fff;border:0" onclick="document.title = String(1)">Share <b>now</b></button><p><a href="/x?token=secret#y">More</a></p></main>'; document.title = 'Garden'; for (const name of ['mousedown', 'click', 'mousemove', 'pointerdown']) addEventListener(name, () => (self.noticed = name), true)`);
  const { pointed, box, still, written } = await point(web, page, 50, 130);
  expect(pointed).toEqual({
    address: web.at('/run'), title: 'Garden', window: { width: 1280, height: 800 }, role: 'button', name: 'Share this garden', tag: 'button', selector: 'button#share', text: 'Share now',
    html: expect.stringMatching(/^<button id="share".*Share <b>now<\/b><\/button>$/), size: { width: 200, height: 60 }, color: 'rgb(255, 255, 255)', background: 'rgb(0, 170, 0)', font: expect.stringMatching(/^400 [\d.]+px /),
    component: null, source: null, picture: expect.stringMatching(/^data:image\/jpeg;base64,/),
  });
  expect([box, written]).toEqual([{ x: 0, y: 100, width: 200, height: 60 }, null]);
  expect(still).toMatch(/^data:image\/jpeg;base64,/);
  const seen = await coloursOf(web, pointed.picture!);
  expect(seen.green).toBeGreaterThan(seen.width * seen.height * 0.4); // The button, with some room.
  expect(await web.inside(page.id, 'self.noticed ?? null')).toBeNull();
  expect(await web.state(page.id)).toMatchObject({ title: 'Garden', isSignedIn: false, refused: null });

  // The click was not for the page, so it may not open anything with it.
  await web.inside(page.id, `open('/new'); 0`);
  await expect.poll(async () => (await web.state(page.id)).refused?.text).toContain('without a click of you');

  // Also when the user made the page larger.
  await web.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((one) => one.getURL().includes('/run?'))!.setZoomFactor(1.5));
  await pause(500);
  const larger = await point(web, page, 50, 200);
  expect([larger.pointed.tag, larger.box]).toEqual(['button', { x: 0, y: 150, width: 300, height: 90 }]);
  const zoomed = await coloursOf(web, larger.pointed.picture!);
  expect(zoomed.green).toBeGreaterThan(zoomed.width * zoomed.height * 0.35);
  await web.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((one) => one.getURL().includes('/run?'))!.setZoomFactor(1));
  await pause(500);

  const link = await point(web, page, 10, 187);
  expect(link.pointed).toMatchObject({ tag: 'a', html: '<a href="/x">More</a>', text: 'More' });
});

test('what was typed never goes along: not in words, not in HTML and not in the picture', async ({ web }) => {
  const field = 'style="position:absolute;left:0;width:300px;height:40px;border:0;font:30px sans-serif;color:red;background:white;';
  const page = await web.run(`document.body.innerHTML = '<form style="position:absolute;top:0;left:0;width:400px;height:300px;background:blue"><label for="a">Bed</label><input id="a" value="SECRET-1" ${field}top:40px"><textarea ${field}top:90px">SECRET-2</textarea><div contenteditable ${field}top:140px"><b>SECRET-3</b></div><input type="password" value="SECRET-4" ${field}top:190px"><input type="hidden" value="SECRET-5"><button aria-labelledby="a" style="position:absolute;top:240px;width:100px;height:40px">Go</button><iframe srcdoc="<body style=background:red>" style="position:absolute;left:320px;top:40px;width:60px;height:200px;border:0"></iframe></form>'`);
  for (const [x, y] of [[390, 290], [20, 60], [20, 110], [20, 160], [20, 210], [50, 260]] as const) {
    const { pointed, still } = await point(web, page, x, y);
    const { picture, ...said } = pointed;
    expect([x, y, JSON.stringify(said).includes('SECRET')]).toEqual([x, y, false]);
    const { red, blue } = await coloursOf(web, picture!);
    expect(red).toBe(0);
    expect(blue).toBeGreaterThan(1000); // What is around it is there.
    // Only the user sees the page as it was.
    expect((await coloursOf(web, still!)).red).toBeGreaterThan(200);
  }
  expect((await point(web, page, 390, 290)).pointed.tag).toBe('form');
  // It looks as before.
  expect(await web.inside(page.id, `getComputedStyle(document.getElementById('a')).color`)).toBe('rgb(255, 0, 0)');
});

test('it can be ended, by the user and by going elsewhere, and a frame of another site says that it cannot', async ({ web }) => {
  const page = await web.run(`document.body.innerHTML = '<button style="width:200px;height:60px">Share</button><br><iframe src="${web.at('/run?', 'other.test')}" style="width:300px;height:200px;border:0"></iframe>'; onclick = () => (document.title = 'clicked')`);
  await web.ask('point', { pageId: page.id, isOn: true });
  await web.ask('point', { pageId: page.id, isOn: false });
  await web.click(page.id, 50, 30);
  await expect.poll(async () => (await web.state(page.id)).title).toBe('clicked');
  await web.ask('point', { pageId: page.id, isOn: true });
  await web.click(page.id, 50, 150);
  await pause(500);
  const { isPointing, refused } = await web.state(page.id);
  // Chromium itself does not choose in the process of another site; then Point just stays on.
  expect(isPointing || refused?.text.includes('cannot point inside a frame')).toBe(true);
  expect((await web.told()).filter(({ type }) => type === 'pointed')).toEqual([]);
  await web.ask('go', { pageId: page.id, address: web.at('/next') });
  await expect.poll(() => web.state(page.id)).toMatchObject({ address: web.at('/next'), isPointing: false });
});

test('in a page with React 19: its component, and the file and line in the project', async ({ web }) => {
  const work = join(import.meta.dirname, '../../.test-work');
  mkdirSync(work, { recursive: true });
  const folder = mkdtempSync(join(work, 'react-'));
  const app = ["import { memo } from 'react';", '', 'type Props = { label: string };', '', 'export const ShareButton = memo(function ShareButton({ label }: Props) {', '  const text = label.toUpperCase();', '  return (', '    <button style={{ width: 200, height: 60 }}>{text}</button>', '  );', '});', '', 'export default function App() {', '  return (', '    <main>', '      <ShareButton label="Share" />', '    </main>', '  );', '}', ''];
  mkdirSync(join(folder, 'src'));
  writeFileSync(join(folder, 'index.html'), '<!doctype html><title>Garden</title><body style="margin:0"><div id="root"></div><script type="module" src="/src/main.tsx"></script>');
  writeFileSync(join(folder, 'src/App.tsx'), app.join('\n'));
  writeFileSync(join(folder, 'src/main.tsx'), "import { createRoot } from 'react-dom/client';\nimport App from './App.tsx';\n\ncreateRoot(document.getElementById('root')!).render(<App />);\n");
  const server = await createServer({ root: folder, configFile: false, logLevel: 'error', plugins: [react()], cacheDir: join(folder, 'node_modules/.vite'), server: { host: '127.0.0.1', port: 0 }, optimizeDeps: { include: ['react', 'react-dom/client', 'react/jsx-dev-runtime'] } });
  try {
    await server.listen();
    const address = server.httpServer!.address() as { port: number };
    const { page } = await web.ask('open', { projectId: web.p, chatId: null, address: `127.0.0.1:${address.port}` });
    await expect.poll(async () => web.inside(page.id, 'document.querySelector("button")?.textContent').catch(() => null), { timeout: 30_000 }).toBe('SHARE');
    const { pointed, written } = await point(web, page, 50, 30);
    expect(pointed).toMatchObject({ tag: 'button', component: 'ShareButton', name: 'SHARE' });
    expect(written).toEqual({ file: '/src/App.tsx', line: 1 + app.findIndex((line) => line.includes('<button')) });
    await web.inside(page.id, `document.querySelector('main').style.height = '300px'; 0`);
    const main = await point(web, page, 600, 250);
    expect([main.pointed.component, main.written]).toEqual(['App', { file: '/src/App.tsx', line: 1 + app.findIndex((line) => line.includes('<main')) }]);

    // `whereIs` finds it by that name; tests/browser-where.test.ts does so in real copies.
    expect(matching([{ path: 'src/App.tsx' }, { path: 'src/main.tsx' }], written!.file)).toEqual({ path: 'src/App.tsx' });
  } finally {
    await server.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
