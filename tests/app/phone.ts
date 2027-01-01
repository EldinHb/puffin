import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, type BrowserMethod, type BrowserParams, type BrowserResult, type Choices, type EngineMessage, type FarBrowserEvent, type Method, type Paired, type PageInput, type PagePicture, type Params, type Reply, type Result } from '../../src/protocol/index.ts';
import { expect, type Browsing, type Global } from './browsing.ts';

/** A device of the user that came over the played network, and uses the browser from there. */
export class Phone {
  readonly events: FarBrowserEvent[] = [];
  readonly pictures: PagePicture[] = [];
  /** Says of each picture at once that it is on the screen. */
  draws = true;
  private readonly replies = new Map<number, (reply: Reply<never>) => void>();
  private count = 0;

  private constructor(
    readonly deviceId: string,
    readonly address: string,
    readonly headers: Record<string, string>,
    private readonly socket: WebSocket,
  ) {
    socket.on('message', (data) => this.hear(JSON.parse((data as Buffer).toString()) as EngineMessage));
  }

  static async pair(web: Browsing, name = 'Phone'): Promise<Phone> {
    await Phone.there(web, 'setRemote', { isOn: true });
    await expect.poll(() => Phone.there(web, 'startPairing', {}).then(() => true, () => false)).toBe(true); // Once it is on.
    const { code, link } = await Phone.there(web, 'startPairing', {});
    const { origin: address } = new URL(link);
    const answer = await fetch(`${address}/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name, kind: 'app', wantsToken: true }) });
    const reply = (await answer.json()) as { ok: true; value: Paired };
    expect(reply.ok).toBe(true);
    return Phone.connect(reply.value.deviceId, address, { authorization: `Bearer ${reply.value.token}` });
  }

  static async connect(deviceId: string, address: string, headers: Record<string, string>): Promise<Phone> {
    const phone = new Phone(deviceId, address, headers, new WebSocket(`${address.replace(/^http/, 'ws')}/socket`, { headers }));
    await new Promise((resolve, reject) => phone.socket.once('open', resolve).once('error', reject));
    phone.socket.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, build: 'phone', since: null }));
    expect(await phone.ask('followBrowser', {})).toEqual({ isThere: true });
    return phone;
  }

  /** What the window on the Mac asks. */
  static async there<M extends Method>(web: Browsing, method: M, params: Params<M>): Promise<Result<M>> {
    const reply = (await web.window.evaluate(([method, params]) => (globalThis as Global).puffin.request(method as 'loadChat', params as never), [method, params] as const)) as unknown as Reply<M>;
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value;
  }

  reply<M extends Method>(method: M, params: Params<M>): Promise<Reply<M>> {
    return new Promise((resolve) => {
      const id = ++this.count;
      this.replies.set(id, resolve);
      this.socket.send(JSON.stringify({ type: 'request', id, method, params }));
    });
  }

  async ask<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    const reply = await this.reply(method, params);
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value;
  }

  async browse<M extends BrowserMethod>(method: M, params: BrowserParams<M>): Promise<BrowserResult<M>> {
    return (await this.ask('browse', { method: method as 'go', params })).value as BrowserResult<M>;
  }

  async follow(pageId: string, width = 390, height = 700) {
    const before = this.pictures.length;
    await this.ask('followPage', { pageId, width, height });
    await expect.poll(() => this.pictures.slice(before).some((one) => one.pageId === pageId)).toBe(true);
  }

  async input(pageId: string, input: PageInput | { type: 'click'; x: number; y: number } | { type: 'key'; key: string } | { type: 'text'; text: string } | { type: 'scroll'; x: number; y: number; down: number }): Promise<Choices | null> {
    return (await this.ask('inputPage', { pageId, input: input })).choices;
  }

  get last(): PagePicture {
    return this.pictures.at(-1)!;
  }

  of<T extends FarBrowserEvent['type']>(type: T) {
    return this.events.filter((event): event is Extract<FarBrowserEvent, { type: T }> => event.type === type);
  }

  drew({ pageId, number }: PagePicture) {
    void this.reply('drewPicture', { pageId, number });
  }

  get isClosed() {
    return this.socket.readyState === WebSocket.CLOSED;
  }

  close() {
    this.socket.close();
  }

  private hear(message: EngineMessage) {
    if (message.type === 'reply') this.replies.get(message.id)?.(message.reply as Reply<never>);
    if (message.type === 'browser') this.events.push(message.event);
    if (message.type !== 'picture') return;
    this.pictures.push(message);
    if (this.draws) this.drew(message);
  }
}
