import { expect, pause, quoted, test, type Browsing } from './browsing.ts';

// Signing in, with pages of our own that play a site and the one that knows who you are.

const SAYS = 'Passkeys do not work in this browser. Choose another way to sign in.';
const ask = (method: 'get' | 'create', more = '') => `navigator.credentials.${method}({ publicKey: { challenge: new Uint8Array(32), rp: { name: 'x' }, user: { id: new Uint8Array(8), name: 'a', displayName: 'a' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }] }${more} })`;
/** How it ends, or that nothing comes. */
const ends = (what: string) => `Promise.race([${what}.then((it) => 'gives ' + it, ({ name }) => name), new Promise((done) => setTimeout(done, 2000, 'waits'))])`;
const popUps = async (web: Browsing) => (await web.told()).flatMap((event) => (event.type === 'opened' ? [event] : []));

/** A page of the user's own server that opens the sign-in with a click, and shows in its title what it hears back. */
const site = (web: Browsing, opens: string) => web.visit(web.near(`/run?${quoted(`onmessage = ({ data }) => (document.title = data); onmousedown = () => { ${opens} }`)}`));

test('a site sees no passkeys, also in frames, and one that asks anyway is answered at once', async ({ web }) => {
  const names = '[typeof PublicKeyCredential, typeof IdentityCredential, typeof PasswordCredential].join()';
  const without = 'undefined,undefined,function';
  const say = `parent.postMessage(${names}, "*")`;
  const page = await web.visit(web.near(`/run?${quoted(`self.heard = [${names}]; onmessage = ({ data }) => heard.push(data); const add = (more) => document.body.appendChild(Object.assign(document.createElement('iframe'), { allow: 'publickey-credentials-get *', ...more })); add({ id: 'far', src: '${web.at(`/run?${quoted(say)}`)}' }); add({ srcdoc: '<script>${say}<\\/script>' }); heard.push(add({}).contentWindow.eval('${names}'))`)}`));
  await expect.poll(() => web.inside(page.id, 'heard')).toEqual(Array(4).fill(without));

  // Waiting for a passkey in the background is not a question that the user sees.
  expect(await web.inside(page.id, ends(ask('get', `, mediation: 'conditional'`)))).toBe('NotAllowedError');
  expect(await web.inside(page.id, ends(`navigator.credentials.get({ identity: { providers: [{ configURL: location.origin, clientId: '1' }] } })`), true)).toBe('NotSupportedError');
  expect((await web.state(page.id)).refused).toBe(null);
  // As without Puffin: this Chromium keeps no passwords, and says so.
  expect(await web.inside(page.id, ends('navigator.credentials.get({ password: true })'))).toBe('NotSupportedError');
  expect(await web.inside(page.id, ends('navigator.credentials.get()'))).not.toBe('waits');

  const said = async () => (await web.state(page.id)).refused;
  expect(await web.inside(page.id, ends(ask('get')), true)).toBe('NotAllowedError');
  await expect.poll(said).toMatchObject({ text: SAYS, allow: 'Open in your own browser' });
  await web.ask('dismiss', { pageId: page.id });
  // A page that goes on asking does not nag.
  expect(await web.inside(page.id, ends(ask('create')))).toBe('NotAllowedError');
  await pause(200);
  expect(await said()).toBe(null);
  // After a click of the user it is said again.
  await web.click(page.id);
  expect(await web.inside(page.id, ends(ask('create')))).toBe('NotAllowedError');
  await expect.poll(said).toMatchObject({ text: SAYS });
  expect(await web.inside(page.id, ends(`document.querySelector('iframe:not([src]):not([srcdoc])').contentWindow.${ask('get')}`), true)).toBe('NotAllowedError');
  await expect.poll(said).toMatchObject({ text: SAYS });

  const { id: refusedId } = (await said())!;
  await web.ask('allow', { pageId: page.id, refusedId });
  expect(await web.seen()).toEqual([page.address]);
  await web.app.evaluate(() => void ((globalThis as { seen?: string[] }).seen!.length = 0));
  expect(await web.state(page.id)).toMatchObject({ address: page.address, refused: null, isLoading: false });
});

test('a frame of another site that asks for a passkey is heard too, and the page is there', async ({ web }) => {
  const page = await web.visit(web.near(`/run?${quoted(`onmessage = ({ data }) => (document.title = data); document.body.append(Object.assign(document.createElement('iframe'), { allow: 'publickey-credentials-get *', src: '${web.at(`/run?${quoted(`${ends(ask('get'))}.then((it) => parent.postMessage(it, "*"))`)}`)}' }))`)}`));
  await expect.poll(() => web.state(page.id)).toMatchObject({ title: 'NotAllowedError', isLoading: false, refused: { text: SAYS } });
});

for (const [how, opens] of [
  ['with its address', (address: string) => `open('${address}', 'sign-in', 'width=400,height=500')`],
  ['empty first', (address: string) => `const other = open('', 'sign-in', 'width=400,height=500'); setTimeout(() => (other.location = '${address}'), 100)`],
  ['as a form', (address: string) => `open('about:blank', 'sign-in'); const form = document.body.appendChild(Object.assign(document.createElement('form'), { action: '${address}', method: 'post', target: 'sign-in' })); form.submit()`],
] as const) {
  test(`a sign-in in a pop-up (${how}) goes over other sites, tells the page that it is done, and closes`, async ({ web }) => {
    const last = web.at(`/run?${quoted(`self.early = typeof PublicKeyCredential; onmousedown = () => { opener.postMessage('signed in', '*'); close() }`)}`);
    const page = await site(web, opens(web.at(`/run?${quoted(`self.early = typeof PublicKeyCredential + print; onmousedown = () => (location.href = '${last}')`)}`, 'other.test')));
    await web.click(page.id);
    await expect.poll(() => popUps(web)).toHaveLength(1);
    const [{ page: { id }, from }] = (await popUps(web)) as [Awaited<ReturnType<typeof popUps>>[number]];
    expect(from).toBe(page.id);
    await expect.poll(async () => (await web.state(id)).address).toContain('other.test');
    expect(await web.inside(id, 'early')).toBe('undefined() => {}'); // From its very first document.
    await web.click(id);
    await expect.poll(async () => (await web.state(id)).address).toContain('outside.test');
    // It can ask for a passkey as well, and says it in its own bar.
    expect(await web.inside(id, ends(ask('get')), true)).toBe('NotAllowedError');
    await expect.poll(() => web.state(id)).toMatchObject({ reach: 'internet', refused: { text: SAYS } });
    await web.click(id);
    await expect.poll(() => web.told()).toContainEqual({ type: 'closed', pageId: id });
    expect(await web.state(page.id)).toMatchObject({ title: 'signed in', refused: null });
    expect((await web.ask('pages', {})).pages).toHaveLength(1);
  });
}

test('a sign-in that goes back to a server on this computer asks first, and still belongs to its page then', async ({ web }) => {
  const back = web.near(`/run?${quoted(`opener.postMessage('back', '*'); close()`)}`);
  const page = await site(web, `open('${web.at(`/to?${quoted(back)}`)}')`);
  await web.click(page.id);
  await expect.poll(() => popUps(web)).toHaveLength(1);
  const { id } = (await popUps(web))[0]!.page;
  await expect.poll(async () => (await web.state(id)).refused?.allow).toBe('Open it');
  await web.ask('allow', { pageId: id, refusedId: (await web.state(id)).refused!.id });
  await expect.poll(() => web.told()).toContainEqual({ type: 'closed', pageId: id });
  expect((await web.state(page.id)).title).toBe('back');
});

test('a pop-up is as far away as the page that opened it, and stays when that one closes', async ({ web }) => {
  const page = await web.run(`onmousedown = () => { self.other = open('', 'x'); setTimeout(() => (other.location = '${web.near('/hit')}'), 100) }`);
  await web.click(page.id);
  await expect.poll(() => popUps(web)).toHaveLength(1);
  const { id } = (await popUps(web))[0]!.page;
  await expect.poll(async () => (await web.state(id)).refused?.text).toContain('/hit');
  expect(await web.inside(page.id, `other.eval("fetch('${web.near('/fetched')}', { mode: 'no-cors' })").then(() => 'got it', () => 'no')`)).toBe('no');
  expect(web.own.came).toEqual([]);
  await web.ask('close', { pageId: page.id });
  await expect.poll(async () => (await web.ask('pages', {})).pages.map((one) => one.id)).toEqual([id]);
});
