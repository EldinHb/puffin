import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Agent } from './browsing-agent.ts';
import { expect, pause, quoted, test, type Browsing } from './browsing.ts';
import { Phone } from './phone.ts';

test.setTimeout(120_000);

/** How large its page thinks that it is. */
const sizeOf = (web: Browsing, id: string) => web.inside(id, '[innerWidth, innerHeight]') as Promise<[number, number]>;
/** What is in the middle of the last picture, and how large that is. */
const seenBy = (web: Browsing, phone: Phone, x: number, y: number) =>
  web.window.evaluate(async ([picture, x, y, pageWidth]) => {
    const image = new Image();
    image.src = picture;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const scale = image.width / pageWidth;
    const [red, green, blue] = context.getImageData(x * scale, y * scale, 1, 1).data;
    return { width: image.width, height: image.height, colour: red! > 200 && green! < 80 ? 'red' : green! > 100 && red! < 80 ? 'green' : blue! > 200 && red! < 80 ? 'blue' : 'other' };
  }, [phone.last.picture, x, y, phone.last.width] as const);
const colourAt = async (web: Browsing, phone: Phone, x: number, y: number) => (await seenBy(web, phone, x, y)).colour;
/** Where the window puts it, when its tab shows. */
const onScreen = { x: 400, y: 100, width: 800, height: 600 };
const FORM = `document.body.innerHTML = '<input id=t style="display:block;width:300px;height:40px"><textarea id=m style="display:block;width:300px;height:40px"></textarea><input id=s type=password style="display:block;width:300px;height:40px"><select id=l aria-label=Plant style="display:block;width:300px;height:40px"><option>Roses<option>Tulips<option disabled>Ferns</select><input id=d type=date style="display:block;width:300px;height:40px"><input id=f type=file multiple style="display:block;width:300px;height:40px"><div style=height:3000px></div>'; var said = []; for (const type of ['input', 'change', 'compositionstart', 'dblclick']) document.addEventListener(type, (event) => said.push(type + ' ' + event.target.id + (event.isTrusted ? '' : '!')));`;

test('a phone sees a page that is on no screen, at its own size, and each change of it', async ({ web }) => {
  const page = await web.run("onclick = () => document.body.style.background = 'green'; document.body.style.background = 'red'");
  const phone = await Phone.pair(web);
  expect((await phone.browse('pages', {})).pages).toMatchObject([{ id: page.id, address: page.address }]);
  await phone.follow(page.id);
  await expect.poll(() => phone.last).toMatchObject({ width: 390, height: 700, sizedBy: phone.deviceId });
  expect(await sizeOf(web, page.id)).toEqual([390, 700]);
  expect(phone.last.picture).toMatch(/^data:image\/jpeg;base64,/);
  expect(await seenBy(web, phone, 300, 500)).toEqual({ width: 390, height: 700, colour: 'red' });

  // Nothing changes, so nothing comes.
  await pause(500);
  const quiet = phone.pictures.length;
  await pause(1500);
  expect(phone.pictures.length).toBe(quiet);

  await phone.input(page.id, { type: 'click', x: 300, y: 500 });
  await expect.poll(() => colourAt(web, phone, 300, 500)).toBe('green');
  // A page that goes on and on, for a phone that is slow: one picture, and after that the last.
  phone.draws = false;
  await web.inside(page.id, "var n = 0, t = setInterval(() => { document.body.style.background = n++ % 2 ? 'red' : 'black'; if (n > 40) { clearInterval(t); document.body.style.background = 'blue'; } }, 25); 0");
  const before = phone.pictures.length;
  await pause(2000);
  expect(phone.pictures.length).toBe(before + 1);
  phone.draws = true;
  phone.drew(phone.last);
  await expect.poll(() => colourAt(web, phone, 300, 500)).toBe('blue');
  expect(phone.pictures.length).toBeLessThanOrEqual(before + 3);

  // Another site, in another process, and after a crash.
  await phone.browse('go', { pageId: page.id, address: web.at(`/run?${quoted("document.body.style.background = 'green'")}`, 'other.test') });
  await expect.poll(() => colourAt(web, phone, 300, 500)).toBe('green');
  expect(phone.last).toMatchObject({ width: 390, height: 700 });
  await web.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((one) => one.getURL().includes('other.test'))!.forcefullyCrashRenderer());
  await expect.poll(() => phone.of('page').at(-1)?.page.problem?.message).toBe('This page crashed.');
  await phone.browse('go', { pageId: page.id, address: web.at(`/run?${quoted("document.body.style.background = 'blue'")}`) });
  await expect.poll(() => colourAt(web, phone, 300, 500)).toBe('blue');
  expect(phone.last).toMatchObject({ width: 390, height: 700 });

  await phone.ask('leavePage', { pageId: page.id });
  await expect.poll(() => sizeOf(web, page.id)).toEqual([1280, 800]);
  const last = phone.pictures.length;
  await web.inside(page.id, "document.body.style.background = 'red'");
  await pause(500);
  expect(phone.pictures.length).toBe(last);
});

test('what is typed, chosen, selected and copied from afar is the same as on the Mac', async ({ web }) => {
  const page = await web.run(FORM);
  const phone = await Phone.pair(web);
  await phone.follow(page.id);
  const value = (id: string) => web.inside(page.id, `${id}.value`);
  await phone.input(page.id, { type: 'click', x: 100, y: 20 });
  await expect.poll(() => phone.of('field').at(-1)?.field).toEqual({ id: expect.any(Number), keyboard: 'text', isLong: false });
  await phone.input(page.id, { type: 'compose', text: 'gar', caret: 3 });
  await phone.input(page.id, { type: 'compose', text: 'garten', caret: 6 });
  await phone.input(page.id, { type: 'text', text: 'garden' });
  await phone.input(page.id, { type: 'text', text: 'den of roses', replaces: 3 });
  expect(await value('t')).toBe('garden of roses');
  await phone.input(page.id, { type: 'key', key: 'Backspace' });
  await phone.input(page.id, { type: 'key', key: 'X', code: 'KeyX', shift: true } as never);
  expect(await value('t')).toBe('garden of roseX');
  // Two quick taps are two messages, and two clicks in the page: not three.
  await web.inside(page.id, `globalThis.clicks = 0; globalThis.doubles = 0; ${'t'}.addEventListener('click', () => clicks++); ${'t'}.addEventListener('dblclick', () => doubles++)`);
  await phone.input(page.id, { type: 'click', x: 20, y: 20 });
  await phone.input(page.id, { type: 'click', x: 20, y: 20, count: 2 } as never);
  expect([await web.inside(page.id, 'clicks'), await web.inside(page.id, 'doubles')]).toEqual([2, 1]);
  expect(await phone.ask('copyInPage', { pageId: page.id })).toEqual({ text: 'garden' });
  await phone.input(page.id, { type: 'key', key: 'a', command: true } as never);
  expect(await phone.ask('copyInPage', { pageId: page.id, isCut: true })).toEqual({ text: 'garden of roseX' });
  expect(await value('t')).toBe('');

  await phone.input(page.id, { type: 'click', x: 100, y: 60 });
  await expect.poll(() => phone.of('field').at(-1)?.field).toEqual({ id: expect.any(Number), keyboard: 'text', isLong: true });
  for (const key of ['a', 'Enter', 'b']) await phone.input(page.id, { type: 'key', key });
  expect(await value('m')).toBe('a\nb');
  await phone.input(page.id, { type: 'click', x: 100, y: 100 });
  await expect.poll(() => phone.of('field').at(-1)?.field).toEqual({ id: expect.any(Number), keyboard: 'password', isLong: false });
  await phone.input(page.id, { type: 'text', text: 'secret' });
  await phone.input(page.id, { type: 'key', key: 'a', command: true } as never);
  expect(await phone.ask('copyInPage', { pageId: page.id })).toEqual({ text: '' });
  expect(await value('s')).toBe('secret');
  // What a page masks by itself counts as a password too: in a field, in a large one, and as text that is chosen with the rest of the page.
  for (const [id, y] of [['t', 20], ['m', 60]] as const) {
    await web.inside(page.id, `${id}.value = 'hidden in ${id}'; ${id}.style.webkitTextSecurity = 'disc'`);
    await phone.input(page.id, { type: 'click', x: 100, y });
    await expect.poll(() => phone.of('field').at(-1)?.field).toEqual({ id: expect.any(Number), keyboard: 'password', isLong: id === 'm' });
    await phone.input(page.id, { type: 'key', key: 'a', command: true } as never);
    for (const isCut of [false, true]) expect(await phone.ask('copyInPage', { pageId: page.id, isCut })).toEqual({ text: '' });
    expect(await value(id)).toBe(`hidden in ${id}`);
    expect(JSON.stringify(await phone.ask('readPage', { pageId: page.id }))).not.toContain(`hidden in ${id}`);
    await web.inside(page.id, `${id}.style.webkitTextSecurity = 'none'`);
  }
  // Also in a closed shadow root, where a page lets nobody look, and when a field says that it is something else.
  await web.inside(page.id, "{ const host = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'host' })); globalThis.inHost = host.attachShadow({ mode: 'closed' }); inHost.innerHTML = '<input value=closed-words style=-webkit-text-security:disc><input role=button value=other-words style=-webkit-text-security:disc><input value=open-words>'; inHost.firstChild.focus(); inHost.firstChild.select(); }");
  const shownWords = JSON.stringify(await phone.ask('readPage', { pageId: page.id }));
  expect(shownWords).not.toMatch(/closed-words|other-words/);
  expect(shownWords).toContain('open-words');
  expect(await phone.ask('copyInPage', { pageId: page.id, isCut: true })).toEqual({ text: '' });
  expect(await web.inside(page.id, 'inHost.firstChild.value')).toBe('closed-words');
  await web.inside(page.id, 'host.remove(); scrollTo(0, 0)');
  await web.inside(page.id, "document.activeElement.blur(); { const p = document.createElement('p'); p.innerHTML = 'plain <b>dotted</b>'; document.body.append(p); getSelection().selectAllChildren(p); }");
  expect(await phone.ask('copyInPage', { pageId: page.id })).toEqual({ text: 'plain dotted' });
  await web.inside(page.id, "document.querySelector('p b').style.webkitTextSecurity = 'disc'");
  expect(await phone.ask('copyInPage', { pageId: page.id })).toEqual({ text: '' });
  await web.inside(page.id, "document.querySelector('p').remove()");

  const list = await phone.input(page.id, { type: 'click', x: 100, y: 140 });
  expect(list).toMatchObject({ kind: 'list', name: 'Plant', chosen: 0, options: [{ label: 'Roses' }, { label: 'Tulips' }, { label: 'Ferns', isOff: true }] });
  await phone.input(page.id, { type: 'choose', choicesId: list!.id, chosen: 1 });
  expect(await value('l')).toBe('Tulips');
  expect(await phone.reply('inputPage', { pageId: page.id, input: { type: 'choose', choicesId: list!.id, chosen: 0 } })).toMatchObject({ problem: { code: 'outdated' } });
  const date = await phone.input(page.id, { type: 'click', x: 100, y: 180 });
  expect(date).toMatchObject({ kind: 'date', value: '' });
  await phone.input(page.id, { type: 'choose', choicesId: date!.id, chosen: '2027-05-01' });
  expect(await value('d')).toBe('2027-05-01');
  expect(await web.inside(page.id, 'said')).toEqual(expect.arrayContaining(['compositionstart t', 'dblclick t', 'change l!', 'change d!']));

  const { lines } = await phone.ask('readPage', { pageId: page.id });
  expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'combobox', name: 'Plant', value: 'Tulips' }), expect.objectContaining({ role: 'textbox', value: '(hidden)' })]));
  const pressed = await phone.input(page.id, { type: 'press', number: lines.find(({ name }) => name === 'Plant')!.number });
  expect(pressed).toMatchObject({ kind: 'list', chosen: 1 });
  expect(await phone.reply('inputPage', { pageId: page.id, input: { type: 'press', number: 999_999 } })).toMatchObject({ problem: { code: 'not-found' } });

  await phone.input(page.id, { type: 'scroll', x: 100, y: 500, down: 400 });
  await expect.poll(() => web.inside(page.id, 'scrollY')).toBe(400);
});

test('files go to a page and come from it, on the device where the user clicked', async ({ web }) => {
  const page = await web.run(`${FORM} f.onchange = async () => document.title = f.files[0].name + ' ' + await f.files[0].text()`);
  const phone = await Phone.pair(web);
  const other = await Phone.connect(phone.deviceId, phone.address, phone.headers);
  await phone.follow(page.id);
  await phone.input(page.id, { type: 'click', x: 50, y: 245 });
  await expect.poll(() => phone.of('asks-file')).toMatchObject([{ pageId: page.id, isMany: true }]);
  const sent = await fetch(`${phone.address}/files`, { method: 'POST', headers: { ...phone.headers, 'content-type': 'application/octet-stream', 'x-file-name': 'plan.txt' }, body: 'Ferns' });
  const { value: { file } } = (await sent.json()) as { value: { file: { id: string } } };
  const { askId } = phone.of('asks-file')[0]!;
  await phone.ask('givePageFiles', { pageId: page.id, askId, fileIds: [file.id] });
  await expect.poll(async () => (await web.state(page.id)).title).toBe('plan.txt Ferns');
  expect(await phone.reply('givePageFiles', { pageId: page.id, askId, fileIds: [file.id] })).toMatchObject({ problem: { code: 'outdated' } });
  expect(other.of('asks-file')).toEqual([]);

  await phone.browse('go', { pageId: page.id, address: web.at(`/run?${quoted("b.onclick = () => location = '/file'")}`) });
  await expect.poll(async () => (await web.state(page.id)).isLoading).toBe(false);
  await phone.input(page.id, { type: 'click', x: 50, y: 150 });
  await expect.poll(() => phone.of('downloaded')).toMatchObject([{ pageId: page.id, file: { name: 'garden.command' } }]);
  const got = await fetch(`${phone.address}/files/${phone.of('downloaded')[0]!.file.id}`, { headers: phone.headers });
  expect(await got.text()).toBe('echo hello');
  expect(other.of('downloaded')).toEqual([]);
  expect(await web.seen()).toEqual([]);
});

test('the screen of the Mac goes before the others, and nothing jumps there', async ({ web }) => {
  const page = await web.run('onresize = () => (sizes ??= []).push(innerWidth); var sizes = []; document.body.style.background = "green"');
  await web.ask('place', { pageId: page.id, at: onScreen });
  await expect.poll(() => sizeOf(web, page.id)).toEqual([800, 600]);
  await web.inside(page.id, 'sizes.length = 0');
  const phone = await Phone.pair(web);
  await phone.follow(page.id);
  expect(phone.last).toMatchObject({ width: 800, height: 600, sizedBy: null });
  await phone.input(page.id, { type: 'click', x: 300, y: 500 });
  await pause(300);
  expect(await web.inside(page.id, 'sizes')).toEqual([]);
  // The window gets another size, and then the tab goes. What the phone still shows is of before, so nothing is clicked there.
  const tap = () => phone.reply('inputPage', { pageId: page.id, input: { type: 'click', x: 300, y: 500, button: 'left', count: 1 } } as never);
  await web.inside(page.id, 'globalThis.clicks = 0; addEventListener("click", () => clicks++)');
  phone.draws = false;
  await web.ask('place', { pageId: page.id, at: { ...onScreen, width: 700 } });
  expect(await tap()).toMatchObject({ problem: { code: 'outdated' } });
  await expect.poll(() => phone.last).toMatchObject({ width: 700, height: 600, sizedBy: null });
  expect(await tap()).toMatchObject({ problem: { code: 'outdated' } });
  phone.draws = true;
  phone.drew(phone.last);
  await expect.poll(async () => (await tap()).ok).toBe(true);
  expect(await web.inside(page.id, 'clicks')).toBe(1);
  await web.ask('place', { pageId: page.id, at: onScreen });
  await expect.poll(() => phone.last).toMatchObject({ width: 800, height: 600, sizedBy: null });
  // The tab goes: now it is the size of the phone. It comes back with the one of the window.
  await web.ask('place', { pageId: page.id, at: null });
  await expect.poll(() => phone.last).toMatchObject({ width: 390, height: 700, sizedBy: phone.deviceId });
  const isShown = () => web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.contentView.children.some((one) => one.getVisible() && one.getBounds().width === 800));
  expect(await isShown()).toBe(false);
  await web.ask('place', { pageId: page.id, at: onScreen });
  await expect.poll(isShown).toBe(true);
  expect(await sizeOf(web, page.id)).toEqual([800, 600]);
  await expect.poll(() => phone.last).toMatchObject({ width: 800, height: 600, sizedBy: null });

  // Two devices: the one that touched it last.
  await web.ask('place', { pageId: page.id, at: null });
  const tablet = await Phone.pair(web, 'Tablet');
  await tablet.follow(page.id, 1000, 700);
  await expect.poll(() => tablet.last).toMatchObject({ width: 390, height: 700, sizedBy: phone.deviceId });
  await tablet.input(page.id, { type: 'click', x: 300, y: 500 });
  await expect.poll(() => tablet.last).toMatchObject({ width: 1000, height: 700, sizedBy: tablet.deviceId });
  await expect.poll(() => phone.last).toMatchObject({ width: 1000, height: 700 });
  tablet.close();
  await expect.poll(() => phone.last).toMatchObject({ width: 390, height: 700, sizedBy: phone.deviceId });
  await Phone.there(web, 'removeDevice', { deviceId: phone.deviceId });
  await expect.poll(() => phone.isClosed).toBe(true);
  await expect.poll(() => sizeOf(web, page.id)).toEqual([800, 600]);
});

test('a click from afar is one of the user: it takes the page from the agent, opens pages there, and counts for sign-ins', async ({ web }) => {
  await web.withoutPuffin();
  await Agent.follow(web);
  const agent = new Agent(web, 'full');
  web.outside.held = "document.title = 'held'; b.onclick = () => open('/opened')";
  await agent.do(['open', { address: web.at('/held') }]);
  const { id } = await agent.page();
  const phone = await Phone.pair(web);
  await phone.follow(id);
  // What keeps a page from opening a dialog for a file here.
  await web.app.evaluate(({ webContents }) => {
    const { debugger: devtools } = webContents.getAllWebContents().find((one) => one.getTitle() === 'held')!;
    const kept = ((globalThis as { kept?: boolean[] }).kept = []) as boolean[];
    const send = devtools.sendCommand.bind(devtools);
    devtools.sendCommand = (name, params: { enabled: boolean }, session) => {
      if (name === 'Page.setInterceptFileChooserDialog') kept.push(params.enabled);
      return send(name, params, session);
    };
  });
  const isKept = () => web.app.evaluate(() => (globalThis as { kept?: boolean[] }).kept!.at(-1));
  await agent.send(['wait', { text: 'never', seconds: 20 }]);
  await expect.poll(async () => (await agent.page()).agent).toBe('uses');
  await expect.poll(isKept).toBe(true);
  const told = (await web.told()).length;
  await phone.input(id, { type: 'scroll', x: 50, y: 150, down: 10 });
  expect((await web.state(id)).agent).toBe('uses');
  await phone.input(id, { type: 'click', x: 50, y: 150 });
  expect((await web.state(id)).agent).toBe('taken');
  await expect.poll(() => phone.of('opened')).toMatchObject([{ from: id }]);
  const here = (await web.told()).slice(told);
  expect(here.filter(({ type }) => type === 'opened' || type === 'focused')).toEqual([]);
  expect(here.some((event) => event.type === 'page' && event.page.id === phone.of('opened')[0]!.page.id)).toBe(true);
  const used = JSON.parse(readFileSync(join(web.home, 'browser-used.json'), 'utf8')) as Record<string, string[]>;
  expect(Object.values(used).flat()).toContain('outside.test');
  // The page is of the user again, so it can ask them for a file again.
  await expect.poll(isKept, { timeout: 15_000 }).toBe(false);
  await agent.over();
});

test('dialogs, pointing and what Puffin refuses are answered from afar, or it says that they need the Mac', async ({ web }) => {
  const page = await web.run("b.onclick = () => { document.title = String(confirm('Water them?')) }; a.onclick = () => navigator.credentials.get({ publicKey: { challenge: new Uint8Array(8) } }).catch(() => {})");
  const phone = await Phone.pair(web);
  const other = await Phone.connect(phone.deviceId, phone.address, phone.headers);
  await phone.follow(page.id);
  const now = () => phone.of('page').at(-1)?.page;
  await phone.input(page.id, { type: 'click', x: 50, y: 150 });
  await expect.poll(() => now()?.dialog).toEqual({ kind: 'confirm', text: 'Water them?' });
  await phone.input(page.id, { type: 'click', x: 50, y: 150 }); // It hears nothing now, and nothing waits for it.
  await phone.browse('answer', { pageId: page.id, isYes: true });
  await expect.poll(() => now()).toMatchObject({ dialog: null, title: 'true' });

  await phone.input(page.id, { type: 'click', x: 50, y: 50 });
  await expect.poll(() => now()?.refused?.allow).toBe('Open in your own browser');
  expect(await phone.reply('browse', { method: 'allow', params: { pageId: page.id, refusedId: now()!.refused!.id } })).toMatchObject({ problem: { code: 'only-there', fix: expect.stringContaining('outside.test') as unknown } });
  expect(await web.seen()).toEqual([]);

  await phone.browse('point', { pageId: page.id, isOn: true });
  await phone.input(page.id, { type: 'mouse', does: 'move', x: 60, y: 160, button: null } as never);
  await pause(200);
  await phone.input(page.id, { type: 'click', x: 60, y: 160 });
  await expect.poll(() => phone.of('pointed')).toMatchObject([{ pageId: page.id, pointed: { tag: 'button' } }]);
  expect(other.of('pointed')).toEqual([]);
  expect((await web.told()).some(({ type }) => type === 'pointed')).toBe(false);
  for (const method of ['place', 'focus', 'keys']) expect(await phone.reply('browse', { method: method as 'go', params: { pageId: page.id } })).toMatchObject({ problem: { code: 'invalid' } });
  for (const [method, params] of [['serveBrowser', {}], ['tellFar', { type: 'event', viewer: null, event: { type: 'closed', pageId: page.id } }]] as const) expect(await phone.reply(method, params)).toMatchObject({ problem: { code: 'only-there' } });
});

test('a frame of another site takes clicks, text, choices and files from afar too', async ({ web }) => {
  const inner = web.at(`/run?${quoted(`${FORM} f.onchange = () => parent.postMessage('file ' + f.files[0].name, '*'); document.addEventListener('change', () => parent.postMessage(t.value + ' ' + l.value, '*'))`)}`, 'other.test');
  web.outside.held = `var heard = []; onmessage = ({ data }) => heard.push(data); document.body.innerHTML = '<div style="height:900px"></div><iframe style="margin:30px;border:10px solid;width:330px;height:500px"></iframe><div style="height:900px"></div>'; document.querySelector('iframe').src = ${JSON.stringify(inner)}; scrollTo(0, 850)`;
  const page = await web.visit(web.at('/held'));
  const phone = await Phone.pair(web);
  await phone.follow(page.id);
  const heard = () => web.inside(page.id, 'heard');
  const [x, y] = (await web.inside(page.id, "(() => { const { x, y } = document.querySelector('iframe').getBoundingClientRect(); return [x + 10, y + 10]; })()")) as [number, number];
  await phone.input(page.id, { type: 'click', x: x + 100, y: y + 20 });
  await phone.input(page.id, { type: 'text', text: 'roses' });
  const list = await phone.input(page.id, { type: 'click', x: x + 100, y: y + 155 });
  expect(list).toMatchObject({ kind: 'list', name: 'Plant' });
  await phone.input(page.id, { type: 'choose', choicesId: list!.id, chosen: 1 });
  await expect.poll(heard).toContain('roses Tulips');
  await phone.input(page.id, { type: 'click', x: x + 50, y: y + 245 });
  await expect.poll(() => phone.of('asks-file').length).toBe(1);
  await phone.ask('givePageFiles', { pageId: page.id, askId: phone.of('asks-file')[0]!.askId, fileIds: [] });
});

test('a page of before a restart comes back once, also when the Mac and a phone ask for it at the same moment', async ({ web }) => {
  const phone = await Phone.pair(web);
  const old = { projectId: web.p, chatId: null, address: web.at('/run'), instead: 'of-before' };
  const both = () => Promise.all([web.ask('open', old), phone.browse('open', old)]);
  const [{ page }, { page: same }] = await both();
  expect(same.id).toBe(page.id);
  expect((await web.ask('pages', {})).pages).toHaveLength(1);
  await web.ask('close', { pageId: page.id });
  const [{ page: next }, { page: sameNext }] = await both();
  expect(sameNext.id).toBe(next.id);
  expect(next.id).not.toBe(page.id);
});
