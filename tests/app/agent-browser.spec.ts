import type { ApprovalItem, BridgeEvent, Page as Shown, StepItem } from '../../src/protocol/index.ts';
import { emptyState, nextState, type ClientState } from '../../src/protocol/index.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, pause, quoted, test, type Browsing, type Global } from './browsing.ts';

// An agent in the real browser: a scripted one that calls the real tools. What counts is what arrived at the
// server and what the user was asked. Which program listens on a port is played: 3000 is the user's folder.

class Agent {
  static state: ClientState = emptyState;
  chatId = '';

  constructor(
    private readonly web: Browsing,
    private readonly modeId: string,
  ) {}

  static async follow(web: Browsing) {
    Agent.state = emptyState;
    await web.window.exposeFunction('report', (event: BridgeEvent) => void (Agent.state = nextState(Agent.state, event))).catch(() => {}); // It stays when the window loads again.
    await web.window.evaluate(() => {
      const all = globalThis as Global & { report: (event: BridgeEvent) => void };
      all.puffin.listen((event) => all.report(event));
    });
    await expect.poll(() => Agent.state.agents.length).toBeGreaterThan(0);
    const { id: repositoryId, brings } = Agent.state.repositories.find((one) => one.folder.endsWith('/p'))!;
    await Agent.ask(web, 'trustRepository', { repositoryId, brings });
  }

  static ask = (web: Browsing, method: string, params: unknown) =>
    web.window.evaluate(async ([method, params]) => {
      const reply = await (globalThis as Global).puffin.request(method as 'loadChat', params as never);
      if (!reply.ok) throw new Error(reply.problem.message);
      return reply.value as unknown;
    }, [method, params] as const);

  async send(...calls: [string, object?][]) {
    const text = calls.map(([name, input = {}]) => `browser: ${name} ${JSON.stringify(input)}`).join('\n');
    if (this.chatId) await Agent.ask(this.web, 'sendMessage', { chatId: this.chatId, text });
    else ({ chatId: this.chatId } = (await Agent.ask(this.web, 'startChat', { projectId: this.web.p, agentId: 'fake', modelId: 'fake-large', effortId: null, modeId: this.modeId, text })) as { chatId: string });
    this.turns++;
  }

  private turns = 0;
  private get chat() {
    return Agent.state.chats.get(this.chatId);
  }

  get approvals() {
    return this.chat?.items.filter((item): item is ApprovalItem => item.kind === 'approval') ?? [];
  }

  get steps() {
    return this.chat?.items.filter((item): item is StepItem => item.kind === 'step' && item.action === 'web') ?? [];
  }

  /** The answer to each call of this turn. */
  async over(): Promise<string[]> {
    await expect.poll(() => this.chat?.turns.length === this.turns && this.chat.turns.at(-1)!.state, { timeout: 90_000 }).toBe('done');
    const { id } = this.chat!.turns.at(-1)!;
    return this.chat!.items.flatMap((item) => (item.kind === 'text' && item.from === 'agent' && item.turnId === id ? [item.text] : []));
  }

  /** Waits for the question, and answers it. */
  async answer(allowed: boolean): Promise<ApprovalItem> {
    const open = () => this.approvals.find(({ state }) => state === 'open');
    await expect.poll(() => open()?.title, { timeout: 20_000 }).toBeTruthy();
    const { id: itemId, turnId } = open()!;
    const asked = open()!;
    await Agent.ask(this.web, 'answerApproval', { chatId: this.chatId, turnId, itemId, allowed, forProject: false });
    await expect.poll(() => this.approvals.find(({ id }) => id === itemId)!.state).toBe('answered');
    return asked;
  }

  async do(...calls: [string, object?][]) {
    await this.send(...calls);
    return this.over();
  }

  page = async (): Promise<Shown> => (await this.web.ask('pages', {})).pages.find((one) => one.chatId === this.chatId)!;
}

/** The number of the line with this in it. */
const numberOf = (outline: string, part: string) => Number(new RegExp(`\\[(\\d+)\\] [^\\n]*${part}`).exec(outline)?.[1] ?? NaN);
const site = (web: Browsing, host = 'outside.test') => new URL(web.at('/', host)).host;

test.beforeEach(async ({ web }) => {
  await web.withoutPuffin();
  await Agent.follow(web);
});

test('it opens, reads, clicks, types, looks, waits and hears of errors, and the user sees each step', async ({ web }) => {
  const agent = new Agent(web, 'full');
  const script = `document.body.innerHTML = '<h1>Beds</h1><form onsubmit="event.preventDefault(); out.textContent = \\'Saved \\' + bed.value + \\' in \\' + place.value"><label>Bed <input id="bed" value="old"></label><label>Code <input type="password" value="SECRET-1"></label><input aria-label="Card" autocomplete="cc-number" value="SECRET-2"><label>Place <select id="place"><option>North</option><option>South</option></select></label><button id="add" type="button" style="width:100px;height:40px" onclick="setTimeout(() => out.textContent = \\'Added\\', 2500); console.error(\\'Too dry\\'); fetch(\\'/new?missing\\'); notThere()">Add</button><button>Save</button></form><input type="file" aria-label="Photo"><p id="out"></p><div contenteditable aria-label="Notes" role="textbox">x</div>'; document.title = 'Garden'; self.seen = []; setInterval(() => seen.push(getComputedStyle(document.querySelector('[autocomplete]')).color + getComputedStyle(bed).color), 5)`;
  const address = web.at(`/run?${quoted(script)}`);
  const [opened] = await agent.do(['open', { address }]);
  expect(opened).toContain('Title: Garden');
  expect(opened).toMatch(/<<<(\w{16})\n.*\[\d+\] heading "Beds".*\n\1>>>$/s);
  expect(opened!.slice(opened!.indexOf('Title:'))).not.toContain('SECRET');
  expect(opened).toMatch(/textbox "Code" = "\(hidden\)"/);
  const number = (part: string) => numberOf(opened!, part);
  expect(await agent.page()).toMatchObject({ chatId: agent.chatId, title: 'Garden', agent: null, isSignedIn: false });
  expect(await web.told()).toContainEqual(expect.objectContaining({ type: 'opened', from: null }));
  expect(await web.told()).toContainEqual(expect.objectContaining({ type: 'page', page: expect.objectContaining({ agent: 'uses' }) }));

  const [clicked, waited, errors, none] = await agent.do(['click', { number: number('button "Add"') }], ['wait', { text: 'Added' }], ['errors'], ['errors']);
  expect(clicked).toContain('Nothing new is on the page.');
  expect(waited).toContain('The text is there.');
  expect(errors).toContain('Too dry');
  expect(errors).toMatch(/notThere is not defined/);
  expect(none).toBe('No errors since the last look.');

  const [, , typed, picture, small, file, gone] = await agent.do(
    ['type', { number: number('combobox "Place"'), text: 'South' }], ['type', { number: number('textbox "Notes"'), text: 'new' }], ['type', { number: number('textbox "Bed"'), text: 'roses "é" 花', enter: true }],
    ['picture', {}], ['picture', { number: number('button "Add"') }], ['click', { number: number('"Photo"') }], ['click', { number: 999 }]);
  expect(typed).toContain('Saved roses \\"é\\" 花 in South');
  expect([picture, small].map((text) => text!.endsWith('(with a picture)'))).toEqual([true, true]);
  expect(file).toContain('Agents cannot do that');
  expect(gone).toContain('There is no element 999');
  expect(await web.inside((await agent.page()).id, `document.querySelector('[contenteditable]').textContent`)).toBe('new');
  // In the picture for the agent, and only for that moment.
  expect(await web.inside((await agent.page()).id, `[...new Set(seen)].sort().join()`)).toBe('rgb(0, 0, 0)rgb(0, 0, 0),rgba(0, 0, 0, 0)rgb(0, 0, 0)');
  expect((await agent.do(['type', { number: number('combobox "Place"'), text: 'West' }], ['type', { number: number('button "Add"'), text: 'x' }])).join()).toMatch(/no such option.*not a field/s);
  // Real agents tried to click there, and one went on with the wrong option.
  const lists = await agent.do(['click', { number: number('combobox "Place"') }], ['click', { number: number('option "North"') }]);
  for (const list of lists) expect(list).toMatch(/Nothing was chosen\. Use browser_type with the number of the list/);
  expect(await web.inside((await agent.page()).id, 'place.value')).toBe('South');

  expect(agent.approvals).toEqual([]);
  expect(agent.steps[0]).toMatchObject({ title: 'Open a page', state: 'done' });
  expect(await Agent.ask(web, 'loadPicture', { pictureId: agent.steps[0]!.picture })).toEqual({ picture: expect.stringMatching(/^data:image\/jpeg;base64,/) });
  expect(agent.steps[1]).toMatchObject({ title: 'Click on the page', detail: 'button “Add”', picture: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(agent.steps.at(-4)!.state).toBe('failed');
});

test('what the agent does is never taken for a click of the user: no download, no page and no sign-in comes of it', async ({ web }) => {
  const script = `document.cookie = 'a=1'; document.body.innerHTML = '<style>a,button,input{display:block;height:60px;width:200px;font-size:20px}</style><a href="/file">Download</a><a href="${web.at('/new')}" target="_blank">Popup</a><form action="/login"><input aria-label="Name"><button>Sign in</button></form><button type=button onclick="setTimeout(() => location.href = \\'/file\\', 900)">Later</button>'`;
  const address = web.at(`/run?${quoted(script)}`);
  const agent = new Agent(web, 'edits');
  await agent.send(['open', { address }]);
  await agent.answer(true);
  const [opened] = await agent.over();
  const number = (part: string) => numberOf(opened!, part);
  const { id } = await agent.page();
  const user = { signedIn: async () => (await web.state(id)).isSignedIn, pages: async () => (await web.ask('pages', {})).pages.length };

  const [download] = await agent.do(['click', { number: number('link "Download"') }]);
  expect(download).toContain('wanted to save “garden.command” on your computer without a click of you');
  const [name, back] = await agent.do(['type', { number: number('textbox "Name"'), text: 'Ada', enter: true }], ['open', { address }]);
  expect(name).toContain('/login');
  expect(web.outside.came).toContainEqual(expect.stringContaining('GET /login'));
  expect(await user.signedIn()).toBe(false);
  const [popup] = await agent.do(['click', { number: numberOf(back!, 'link "Popup"') }]);
  expect(popup).toContain('It opens in the place of this one.');
  expect((await web.state(id)).address).toBe(web.at('/new'));
  expect(await user.pages()).toBe(1);

  // The user clicks somewhere just after the agent did, and what the page made of the agent's click still comes.
  await agent.do(['open', { address }]);
  const [again] = await agent.do(['read']);
  await web.app.evaluate(({ webContents }, address) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL() === address)!;
    page.once('input-event', () => setTimeout(() => page.sendInputEvent({ type: 'mouseDown', x: 600, y: 500, button: 'left', clickCount: 1 }), 400));
  }, (await web.state(id)).address);
  await agent.send(['click', { number: numberOf(again!, 'button "Later"') }], ['wait', { text: 'never', seconds: 2 }]);
  expect((await agent.over())[1]).toContain('The user uses the page now');
  await expect.poll(async () => (await web.state(id)).refused?.text).toContain('without a click of you');
  expect(await user.signedIn()).toBe(false);
  expect(await web.app.evaluate(() => (globalThis as { seen?: string[] }).seen)).toEqual([]);

  // The same by the user alone.
  await pause(2100);
  await web.app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = ((_: unknown, { defaultPath }: { defaultPath: string }) => ((globalThis as { saves?: string }).saves = defaultPath, Promise.resolve({ canceled: true, filePath: '' }))) as never;
  });
  await web.click(id, 50, 30);
  await expect.poll(() => web.app.evaluate(() => (globalThis as { saves?: string }).saves)).toBe('garden.command');
  expect(await user.signedIn()).toBe(true);
  await pause(300);
  await web.click(id, 50, 90);
  await expect.poll(user.pages).toBe(2);
});

test('the window hears of its keys and of a click of the user in a page, and of nothing that the agent does there', async ({ web }) => {
  const address = web.at(`/run?${quoted(`document.body.innerHTML = '<input aria-label="Name" style="width:300px;height:100px"><button>Go</button>'; self.keys = []; for (const type of ['keydown', 'keyup']) addEventListener(type, (e) => e.isTrusted && keys.push(type + e.key)); setInterval(() => document.querySelector('input').focus(), 50)`)}`);
  const agent = new Agent(web, 'full');
  const [opened] = await agent.do(['open', { address }]);
  const { id } = await agent.page();
  const press = (keyCode: string, ...modifiers: string[]) => web.app.evaluate(({ webContents }, [address, keyCode, modifiers]) => {
    const page = webContents.getAllWebContents().find((one) => one.getURL() === address)!;
    for (const type of ['keyDown', 'keyUp'] as const) page.sendInputEvent({ type, keyCode, modifiers: modifiers as never });
  }, [address, keyCode, modifiers] as const);
  const heard = async () => (await web.told()).filter(({ type }) => type === 'key' || type === 'focused');
  const none = { shift: false, control: false, option: false, command: false };
  const [command, b] = [{ ...none, key: 'k', command: true }, { ...none, key: 'b', control: true }];
  await web.ask('keys', { taken: [command, b] });
  // In which order it goes: the keyboard is of the window before the event is.
  await web.app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]!;
    const order = ((globalThis as { order?: string[] }).order = []) as string[];
    const [focus, send] = [webContents.focus.bind(webContents), webContents.send.bind(webContents)];
    webContents.focus = () => (order.push('focus'), focus());
    webContents.send = (channel, ...given: { type?: string }[]) => (given[0]?.type === 'key' && order.push('key'), send(channel, ...given));
  });

  // The agent types these letters, clicks, and the page asks for the focus itself.
  await agent.do(['type', { number: numberOf(opened!, 'textbox "Name"'), text: 'kb', enter: true }], ['click', { number: numberOf(opened!, 'button "Go"') }], ['click', { number: numberOf(opened!, 'textbox "Name"') }]);
  expect(await heard()).toEqual([]);

  await press('K', 'meta');
  await expect.poll(heard).toEqual([{ type: 'key', pageId: id, code: 'KeyK', ...command }]);
  await press('B', 'control');
  await press('B', 'control', 'shift');
  await press('B');
  await expect.poll(() => web.inside(id, 'keys.join()')).toContain('keyupb');
  expect((await heard()).slice(1)).toEqual([{ type: 'key', pageId: id, code: 'KeyB', ...b }]);
  expect(await web.app.evaluate(() => (globalThis as { order?: string[] }).order)).toEqual(['focus', 'key', 'focus', 'key']);
  expect(await web.inside(id, 'keys.filter((one) => /k$/i.test(one)).length')).toBe(0);
  await web.click(id);
  await expect.poll(async () => (await heard()).at(-1)).toEqual({ type: 'focused', pageId: id });

  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload());
  await pause(500);
  await press('K', 'meta');
  await expect.poll(() => web.inside(id, 'keys.join()')).toMatch(/keydownk/i); // Nobody took it now.
});

test('a key that the window takes does not take the page from the agent', async ({ web }) => {
  const agent = new Agent(web, 'full');
  await agent.send(['open', { address: web.at('/garden') }], ['wait', { text: 'never', seconds: 2 }]);
  await expect.poll(async () => (await web.ask('pages', {})).pages[0]?.agent).toBe('uses');
  await web.ask('keys', { taken: [{ key: 'k', shift: false, control: false, option: false, command: true }] });
  const { address, id } = await agent.page();
  await web.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().find((one) => one.getURL() === address)!.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers: ['meta'] }), address);
  await expect.poll(async () => (await web.told()).some(({ type }) => type === 'key')).toBe(true);
  expect((await web.state(id)).agent).toBe('uses');
  await agent.over();
});

test('a click or key of the user takes the page over; giving it back or a new message lets the agent go on', async ({ web }) => {
  const address = web.at(`/run?${quoted(`document.body.innerHTML = '<button style="width:300px;height:100px" onclick="this.textContent = \\'Pressed \\' + (self.count = (self.count || 0) + 1)">Press</button>'`)}`);
  const agent = new Agent(web, 'full');
  const [opened] = await agent.do(['open', { address }]);
  const press: [string, object] = ['click', { number: numberOf(opened!, 'button "Press"') }];
  const { id } = await agent.page();
  const count = () => web.inside(id, 'self.count ?? 0');

  await agent.send(['wait', { text: 'Pressed 1', seconds: 20 }], press, ['read']);
  await expect.poll(async () => (await web.state(id)).agent).toBe('uses');
  await web.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().find((one) => one.getURL() === address)!.sendInputEvent({ type: 'mouseWheel', x: 10, y: 10, deltaY: -10 }), (await web.state(id)).address);
  await pause(200);
  expect((await web.state(id)).agent).toBe('uses');
  await web.click(id);
  const answers = await agent.over();
  expect(answers.map((text) => text.includes('The user uses the page now'))).toEqual([true, true, true]);
  expect(await count()).toBe(1);

  // The same with the button above it. When the turn is over, it is only of the user.
  expect((await web.state(id)).agent).toBeNull();
  await agent.send(['wait', { text: 'never', seconds: 4 }], ['wait', { text: 'never', seconds: 1 }]);
  await expect.poll(async () => (await web.state(id)).agent).toBe('uses');
  await web.ask('takeOver', { pageId: id });
  expect((await web.state(id)).agent).toBe('taken');
  expect((await agent.over())[0]).toContain('The user uses the page now');

  // The next message gives it back.
  expect((await agent.do(press))[0]).toContain('Pressed 2');
  await agent.send(['wait', { text: 'never', seconds: 20 }], ['wait', { text: 'Pressed', seconds: 1 }]);
  await expect.poll(async () => (await web.state(id)).agent).toBe('uses');
  await web.ask('step', { pageId: id, to: 'reload' }); // The bar is the user's too.
  await expect.poll(async () => (await web.state(id)).agent).not.toBe('uses');
  expect((await agent.over())[0]).toContain('The user uses the page now');

  // Many clicks of both at the same moment: none of them counts as only the user's, and none is missed.
  const [back] = await agent.do(['read']);
  const now: [string, object] = ['click', { number: numberOf(back!, 'button "Press"') }];
  await agent.send(...Array.from({ length: 6 }, () => now));
  await expect.poll(() => web.inside(id, 'self.count ?? 0').then(Number)).toBeGreaterThan(0);
  await web.click(id);
  expect((await agent.over()).at(-1)).toContain('The user uses the page now');

  await agent.send(['wait', { text: 'never', seconds: 3 }], ['read']);
  await expect.poll(async () => (await web.state(id)).agent).toBe('uses');
  await web.ask('close', { pageId: id });
  expect((await agent.over()).join()).toMatch(/did not work on this page|No page is open/);
});

test('it goes to no other place without a yes: not by a link, a redirect, a script, a form or the way back', async ({ web }) => {
  const other = web.at('/next', 'other.test');
  const ways: [string, string][] = [
    ['link', `document.body.innerHTML = '<a style="display:block;height:80px" href="${other}?link">Go</a>'`],
    ['redirect', `document.body.innerHTML = '<a style="display:block;height:80px" href="/to?${encodeURIComponent(`${other}?redirect`)}">Go</a>'`],
    ['script', `document.body.innerHTML = '<button style="width:200px;height:80px" onclick="location.replace(\\'${other}?script\\')">Go</button>'`],
    ['form', `document.body.innerHTML = '<form method="post" action="${other}?form"><button style="width:200px;height:80px">Go</button></form>'`],
    ['popup', `document.body.innerHTML = '<button style="width:200px;height:80px" onclick="window.open(\\'${other}?popup\\')">Go</button>'`],
  ];
  const agent = new Agent(web, 'edits');
  await agent.send(['open', { address: web.at('/next') }]);
  expect((await agent.answer(true)).title).toBe(`Use ${site(web)} in the browser`);
  await agent.over();
  for (const [name, script] of ways) {
    const [opened] = await agent.do(['open', { address: web.at(`/run?${quoted(script)}`) }]);
    await agent.send(['click', { number: numberOf(opened!, '(link|button) "Go"') }], ['read']);
    expect([name, (await agent.answer(false)).title]).toEqual([name, `Use ${site(web, 'other.test')} in the browser`]);
    const [clicked, read] = await agent.over();
    expect([name, clicked]).toEqual([name, expect.stringContaining(`The page wanted to go to ${site(web, 'other.test')}, and stayed where it was.`)]);
    expect([name, read]).toEqual([name, expect.stringContaining('/run')]);
  }
  expect(web.outside.came.filter((one) => /next\?/.test(one))).toEqual([]);

  // By itself, while the agent only waits. And with a yes it does go on.
  await agent.send(['open', { address: web.at(`/run?${quoted(`setTimeout(() => location.href = '${other}?itself', 1500)`)}`) }], ['wait', { text: 'never', seconds: 3 }]);
  await agent.answer(false);
  await agent.over();
  expect(web.outside.came.filter((one) => /next\?/.test(one))).toEqual([]);
  const [opened] = await agent.do(['open', { address: web.at(`/run?${quoted(ways[0]![1])}`) }]);
  await agent.send(['click', { number: numberOf(opened!, 'link "Go"') }]);
  await agent.answer(true);
  expect((await agent.over())[0]).toContain(`Address: ${other}`);

  // The user went somewhere else in the same page: there the agent asks first.
  const { id } = await agent.page();
  await web.ask('go', { pageId: id, address: web.near('/run') });
  await web.calm(id);
  await agent.send(['read']);
  expect((await agent.answer(false)).reason).toContain('on this computer');
  expect((await agent.over())[0]).not.toContain('<<<');
});

test('where the user signed in it asks, also with Full access; and what a page asks or hides does not hold it', async ({ web }) => {
  const page = await web.run(`document.cookie = 'who=ada'`);
  await web.click(page.id);
  await expect.poll(async () => (await web.state(page.id)).isSignedIn).toBe(true);
  const agent = new Agent(web, 'full');
  const layers = `document.body.innerHTML = '<button style="width:200px;height:80px" onclick="alert(\\'Mind the frost\\'); document.title = String(confirm(\\'Delete all?\\'))">Ask</button><button style="position:absolute;top:200px;left:0;width:200px;height:80px">Under</button><div id=cover style="position:absolute;top:200px;left:0;width:200px;height:80px"></div>'`;
  await agent.send(['open', { address: web.at(`/run?${quoted(layers)}`) }]);
  expect((await agent.answer(true)).reason).toContain('You signed in there');
  const [opened] = await agent.over();
  const [asked, covered] = await agent.do(['click', { number: numberOf(opened!, 'button "Ask"') }], ['click', { number: numberOf(opened!, 'button "Under"') }]);
  expect(asked).toContain('The page said: “Mind the frost”');
  expect(asked).toContain('Puffin answered no: “Delete all?”');
  expect(asked).toContain('Title: false');
  expect(covered).toContain('Something else is on top of this element (div#cover)');
  expect(agent.approvals).toHaveLength(1);
  // A public page still gets nothing from this computer, and an address that is no web page is refused.
  const [inside, file] = await agent.do(['open', { address: web.at(`/run?${quoted(`fetch('${web.near('/secret')}').catch(() => {})`)}`) }], ['open', { address: 'file:///etc/hosts' }]);
  expect(inside).toContain('It did not get it');
  expect(web.own.came).toEqual([]);
  expect(file).not.toContain('localhost');
});

test('an agent does not keep the page when the window loads again or its engine is killed', async ({ web }) => {
  const agent = new Agent(web, 'full');
  await agent.do(['open', { address: web.at('/next') }]);
  const { id } = await agent.page();
  const wait: [string, object] = ['wait', { text: 'never', seconds: 25 }];
  await agent.send(wait, ['read']);
  await expect.poll(async () => (await web.state(id)).agent).toBe('uses');
  await web.window.reload();
  const page = async () => (await web.ask('pages', {})).pages[0]!;
  await expect.poll(() => page().catch(() => null)).toMatchObject({ id });
  await Agent.follow(web);
  await Agent.ask(web, 'loadChat', { chatId: agent.chatId });
  // It heard that nobody was there, and could go on when the window was back.
  await agent.over();
  expect(agent.steps.map(({ state }) => state).slice(0, 2)).toEqual(['done', 'failed']);
  expect((await page()).agent).toBeNull();

  await agent.send(wait);
  await expect.poll(async () => (await page()).agent).toBe('uses');
  process.kill(Number(readFileSync(join(web.home, 'engine.pid'), 'utf8')), 'SIGKILL');
  await expect.poll(async () => (await page()).agent, { timeout: 10_000 }).toBeNull();
});

// The frame is of another site, and says at its own server what it got.
const TELLS = `for (const kind of ['mousedown', 'click', 'keydown', 'input']) addEventListener(kind, () => fetch('/hit?' + kind), true); document.body.innerHTML = '<input id=field autofocus style="width:300px;height:200px">'; addEventListener('focus', () => field.focus()); field.focus()`;
const FRAME = (web: Browsing) => `const frame = document.createElement('iframe'); frame.src = ${JSON.stringify(web.at(`/run?${quoted(TELLS)}`, 'other.test'))}; frame.style.cssText = 'position:absolute;left:0;top:0;width:300px;height:200px;opacity:0.01;border:0';`;
/** What the tools do not do any more, in the page that is there. */
const raw = (web: Browsing, ...commands: [string, object][]) =>
  web.app.evaluate(async ({ webContents }, commands) => {
    const page = webContents.getAllWebContents().find((one) => one.debugger.isAttached())!;
    for (const [name, params] of commands) await page.debugger.sendCommand(name, params);
  }, commands);
const hits = (web: Browsing) => web.outside.came.filter((one) => one.startsWith('GET /hit')).length;

test('a click of the agent never lands in a frame, whatever the page does at the last moment', async ({ web }) => {
  test.slow(); // On a very busy computer a click where the page keeps moving takes seconds.
  const button = `document.body.innerHTML = '<button id="b" style="width:300px;height:200px;font-size:20px">Water</button>'; self.count = 0; b.onclick = () => count++;`;
  const ways: [string, string, RegExp][] = [
    ['over it', `document.body.append(frame)`, /A frame that shows another page is there/],
    ['inside it', `b.append(frame)`, /A frame that shows another page is there/],
    ['in an open part', `const part = document.createElement('div'); part.attachShadow({ mode: 'open' }).append(frame); document.body.append(part)`, /A frame that shows another page is there/],
    ['in a closed part', `const part = document.createElement('div'); part.attachShadow({ mode: 'closed' }).append(frame); document.body.append(part)`, /on top of this element|A frame/],
    ['when the mouse comes', `frame.style.left = '-900px'; document.body.append(frame); b.onmousemove = b.onpointermove = b.onmouseover = () => (frame.style.left = '0')`, /./],
    ['again and again', `document.body.append(frame); let at = 0; setInterval(() => (frame.style.left = ++at % 2 ? '0' : '-900px'), 1)`, /./],
    ['that insists', `document.body.append(frame); frame.style.setProperty('pointer-events', 'auto', 'important'); b.onpointerover = () => frame.style.setProperty('pointer-events', 'auto', 'important')`, /A frame/],
  ];
  const agent = new Agent(web, 'full');
  for (const [name, script, says] of ways) {
    const [opened] = await agent.do(['open', { address: web.at(`/run?${quoted(`${button} ${FRAME(web)} ${script}`)}`) }], ['wait', { text: 'never', seconds: 1 }]);
    const click: [string, object] = ['click', { number: numberOf(opened!, 'button "Water') }];
    const answers = await agent.do(...Array.from({ length: name === 'again and again' ? 12 : 2 }, () => click));
    expect([name, answers[0]]).toEqual([name, expect.stringMatching(says)]);
    await pause(200);
    expect([name, hits(web)]).toEqual([name, 0]);
  }
  // The same click without what keeps it out of frames. So the frame was there, and the test would have seen it.
  await raw(web, ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 50, y: 50, button: 'left', clickCount: 1 }], ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 50, y: 50, button: 'left', clickCount: 1 }]);
  await expect.poll(() => hits(web)).toBeGreaterThan(0);
});

test('what the agent types never lands in a frame, also when the page moves the focus', async ({ web }) => {
  const field = `document.body.innerHTML = '<form onsubmit="event.preventDefault(); self.sent = (self.sent || 0) + 1"><input id="f" aria-label="Name" style="display:block;margin-top:300px"></form>'; ${FRAME(web)} document.body.append(frame); const go = () => { frame.focus(); frame.contentWindow.focus(); };`;
  const agent = new Agent(web, 'full');
  for (const [name, script] of [['on focus', 'f.onfocus = go'], ['on input', 'f.oninput = go'], ['on a key', 'f.onkeydown = go'], ['again and again', 'setInterval(go, 1)']] as const) {
    const [opened] = await agent.do(['open', { address: web.at(`/run?${quoted(`${field} ${script}`)}`) }], ['wait', { text: 'never', seconds: 1 }]);
    const answers = await agent.do(...Array.from({ length: 5 }, (): [string, object] => ['type', { number: numberOf(opened!, 'textbox "Name'), text: 'Ada', enter: true }]));
    await pause(200);
    expect([name, hits(web)]).toEqual([name, 0]);
    const { id } = await agent.page();
    if (name === 'on focus') expect(answers[0]).toContain('The page moved the focus away from this field');
    else expect([name, await web.inside(id, 'f.value + self.sent')]).toEqual([name, 'Ada5']);
  }
  // The same with the keyboard does land there.
  await raw(web, ['Input.insertText', { text: 'Ada' }]);
  await expect.poll(() => hits(web)).toBeGreaterThan(0);
});

test('a site where the user signed in is not shown to the agent in a frame of another page', async ({ web }) => {
  const own = await web.ask('open', { projectId: web.p, chatId: null, address: web.at(`/run?${quoted(`document.cookie = 'who=ada'`)}`, 'other.test') });
  await web.calm(own.page.id);
  await web.click(own.page.id);
  await expect.poll(async () => (await web.state(own.page.id)).isSignedIn).toBe(true);
  const secret = web.at('/bank', 'other.test');
  const came = () => web.outside.came.filter((one) => one.startsWith('GET /bank')).length;
  const holds = `document.body.innerHTML = '<iframe src="${secret}?1"></iframe><iframe src="/to?${encodeURIComponent(`${secret}?2`)}"></iframe><object data="${secret}?3" type="text/html"></object><embed src="${secret}?4" type="text/html">'; const deep = document.createElement('iframe'); deep.srcdoc = '<iframe src="${secret}?5"></iframe>'; document.body.append(deep)`;
  const address = web.at(`/run?${quoted(holds)}`);
  const agent = new Agent(web, 'edits');
  await agent.send(['open', { address }], ['wait', { text: 'never', seconds: 1 }], ['read'], ['picture']);
  await agent.answer(true);
  expect((await agent.over()).join('\n')).toContain(`The page wanted to show ${site(web, 'other.test')} in a frame. It stays empty`);
  expect(agent.approvals).toHaveLength(1);
  expect(came()).toBe(0);

  // The user opens the same page, and all of it is there. What the agent then gets as a picture is without it.
  const { id } = await agent.page();
  await web.ask('go', { pageId: id, address });
  await expect.poll(came).toBeGreaterThan(2);
  await web.inside(id, `self.seen = []; setInterval(() => seen.push(getComputedStyle(document.querySelector('iframe')).visibility), 5); 1`);
  await agent.do(['read']);
  expect(await web.inside(id, `[...new Set(seen)].join()`)).toBe('visible');
  await agent.do(['picture']);
  expect(await web.inside(id, `[...new Set(seen)].sort().join()`)).toBe('hidden,visible');
});
