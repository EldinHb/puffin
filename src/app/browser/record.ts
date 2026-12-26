import { isSecret, visible, withoutKeys } from '../../protocol/index.ts';
import { shownAddress } from './addresses.ts';
import { within, type Ask } from './point.ts';

// What a page writes in its console and asks of servers, while an agent has it. Each knows from which site it is,
// because a page can go elsewhere and can hold frames of others: an agent only gets what is of the page where it may look.

const MOST_MESSAGES = 300;
const MOST_REQUESTS = 300;
const LONGEST_MESSAGE = 1000;
const LONGEST_BODY = 10_000;
/** Before keys are looked for. */
const LONGEST_RAW = 200_000;
const MOST_HEADERS = 60;
/** Of one body and of all together, that Chromium keeps for a question later. In bytes. */
const KEEPS = { maxResourceBufferSize: 5_000_000, maxTotalBufferSize: 30_000_000, maxPostDataSize: 100_000 };

interface Message {
  site: string;
  level: string;
  text: string;
  /** Address, line and column. Empty when nobody knows. */
  place: string;
  /** The page was loaded again since, so it can be repaired. */
  isBefore?: boolean;
}

interface Asked {
  number: number;
  id: string;
  /** Of the document that asked. */
  site: string;
  url: string;
  method: string;
  kind: string;
  status: number | null;
  type: string;
  /** In seconds, as Chromium counts. */
  began: number;
  ended: number | null;
  size: number;
  /** Why it failed. */
  fault: string;
  sent: Record<string, string>;
  got: Record<string, string>;
  hasBody: boolean;
  body: string;
  /** Another request took its place. What was answered is gone. */
  isRedirected: boolean;
}

interface Remote {
  type: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  preview?: Preview;
}
interface Preview {
  subtype?: string;
  overflow: boolean;
  properties: { name: string; type: string; value?: string; valuePreview?: Preview }[];
}
interface Frame {
  url: string;
  lineNumber: number;
  columnNumber: number;
}

export class PageRecord {
  private messages: Message[] = [];
  private requests: Asked[] = [];
  /** The documents that scripts run in, by the number that Chromium gives them. */
  private readonly contexts = new Map<number, { site: string; unique: string; frame: string; isOfPage: boolean }>();
  private count = 0;
  private lost = 0;
  /** What Puffin itself reads through the page, for a source map. */
  readonly ours = new Set<string>();

  constructor(
    private readonly ask: Ask,
    /** The site of the page now, and whether it alone is there. */
    private readonly now: () => { site: string; isAlone: boolean },
  ) {}

  async begin() {
    await within(this.ask('Network.enable', KEEPS)).catch(() => {});
  }

  end() {
    this.messages = [];
    this.requests = [];
    this.contexts.clear();
    this.count = this.lost = 0;
    void within(this.ask('Network.disable')).catch(() => {});
  }

  /** The page's own world in this frame, by a name that no other document ever gets. */
  worldOf(frame: string, site: string): string | null {
    return [...this.contexts.values()].findLast((one) => one.isOfPage && one.frame === frame && one.site === site)?.unique ?? null;
  }

  hear(name: string, given: object) {
    if (name.startsWith('Network.')) return this.hearRequest(name, given);
    if (name === 'Runtime.executionContextCreated') {
      const { context } = given as { context: { id: number; origin: string; uniqueId: string; auxData?: { isDefault?: boolean; frameId?: string } } };
      this.contexts.set(context.id, { site: siteOf(context.origin), unique: context.uniqueId, frame: context.auxData?.frameId ?? '', isOfPage: context.auxData?.isDefault === true });
    } else if (name === 'Runtime.executionContextDestroyed') this.contexts.delete((given as { executionContextId: number }).executionContextId);
    else if (name === 'Runtime.executionContextsCleared') {
      this.contexts.clear();
      for (const one of this.messages) one.isBefore = true;
    } else if (name === 'Runtime.exceptionThrown') {
      const { exceptionDetails: one } = given as { exceptionDetails: { text: string; url?: string; lineNumber: number; columnNumber: number; executionContextId?: number; exception?: Remote } };
      const of = this.contexts.get(one.executionContextId ?? 0);
      if (of && !of.isOfPage) return;
      this.add({ site: of?.site ?? siteOf(one.url ?? ''), level: 'error', text: `Error: ${one.exception?.description ?? one.text}`, place: placeOf(one.url ? { url: one.url, lineNumber: one.lineNumber, columnNumber: one.columnNumber } : undefined) });
    } else if (name === 'Runtime.consoleAPICalled') {
      const { type, args, executionContextId, stackTrace } = given as { type: string; args: Remote[]; executionContextId: number; stackTrace?: { callFrames: Frame[] } };
      const of = this.contexts.get(executionContextId);
      if (!of?.isOfPage || type === 'clear' || type === 'endGroup') return;
      this.add({ site: of.site, level: type === 'assert' ? 'error' : type, text: `${type === 'assert' ? 'Assertion failed: ' : ''}${said(args)}`, place: placeOf(stackTrace?.callFrames[0]) });
    } else if (name === 'Log.entryAdded') {
      const { entry } = given as { entry: { level: string; text: string; url?: string; lineNumber?: number; networkRequestId?: string } };
      const { site, isAlone } = this.now();
      const request = entry.networkRequestId && this.requests.findLast(({ id }) => id === entry.networkRequestId);
      // Of what a frame of another site did, only the address tells.
      const of = request ? request.site : isAlone ? site : siteOf(entry.url ?? '');
      this.add({ site: of, level: entry.level, text: entry.text, place: entry.url ? withoutQuery(entry.url) + (entry.lineNumber === undefined ? '' : `:${entry.lineNumber + 1}`) : '' });
    }
  }

  private add(message: Message) {
    if (message.text.startsWith('%cElectron Security Warning') || message.text.startsWith('Electron Security Warning')) return; // Not of the page, and only from the source.
    this.messages.push({ ...message, text: visible(withoutKeys(message.text.slice(0, LONGEST_RAW))).slice(0, LONGEST_MESSAGE), place: visible(message.place).slice(0, 500) });
    if (this.messages.length > MOST_MESSAGES) this.lost += this.messages.splice(0, this.messages.length - MOST_MESSAGES).length;
  }

  /** Those that nobody asked for before, the oldest first and as many as fit. It does not give them again. `all` is what has to be in them, or null for only errors. */
  taken(all: string | null, room: number): { lines: string[]; left: number; lost: number } {
    const { site } = this.now();
    const word = (all ?? '').toLowerCase();
    const said = ({ level, text, place, isBefore }: Message) => `${isBefore ? '(before the page was loaded again) ' : ''}${all === null ? '' : `${level}: `}${text}${place && ` (${place})`}`;
    const wanted = this.messages.filter((one) => one.site === site && (all === null ? one.level === 'error' : said(one).toLowerCase().includes(word)));
    const lines: string[] = [];
    for (const line of wanted.map(said)) {
      if (lines.length && (room -= line.length + 1) < 0) break;
      lines.push(line);
    }
    const given = new Set(wanted.slice(0, lines.length));
    this.messages = this.messages.filter((one) => !given.has(one));
    const { lost } = this;
    this.lost = 0;
    return { lines, left: wanted.length - lines.length, lost };
  }

  // Requests.

  private hearRequest(name: string, given: object) {
    const { requestId: id, timestamp } = given as { requestId: string; timestamp: number };
    const known = this.requests.findLast((one) => one.id === id);
    if (name === 'Network.requestWillBeSent') {
      const { request, documentURL, type, redirectResponse } = given as { request: { url: string; method: string; headers: Record<string, string>; postData?: string; hasPostData?: boolean }; documentURL: string; type?: string; redirectResponse?: Answer };
      if (known && redirectResponse) {
        answered(known, redirectResponse);
        known.ended = timestamp;
        known.isRedirected = true;
      }
      if (!/^https?:/.test(request.url) || this.ours.has(request.url)) return;
      this.keep({
        id, site: siteOf(documentURL), url: request.url, method: request.method, kind: (type ?? 'Other').toLowerCase(), began: timestamp,
        sent: request.headers, hasBody: request.hasPostData === true, body: request.postData ?? '',
      });
    } else if (name === 'Network.webSocketCreated') {
      const { url } = given as { url: string };
      const { site, isAlone } = this.now();
      if (isAlone) this.keep({ id, site, url, method: 'GET', kind: 'websocket', began: NaN, sent: {}, hasBody: false, body: '' });
    } else if (!known) return;
    else if (name === 'Network.responseReceived') answered(known, (given as { response: Answer }).response);
    else if (name === 'Network.webSocketHandshakeResponseReceived') known.status = (given as { response: { status: number } }).response.status;
    else if (name === 'Network.dataReceived') known.size += (given as { dataLength: number }).dataLength;
    else if (name === 'Network.loadingFinished') known.ended = timestamp;
    else if (name === 'Network.loadingFailed') {
      known.ended = timestamp;
      known.fault = (given as { errorText: string }).errorText;
    }
  }

  private keep(one: Pick<Asked, 'id' | 'site' | 'url' | 'method' | 'kind' | 'began' | 'sent' | 'hasBody' | 'body'>) {
    this.requests.push({ ...one, number: ++this.count, status: null, type: '', ended: null, size: 0, fault: '', got: {}, isRedirected: false });
    if (this.requests.length > MOST_REQUESTS) this.requests.shift();
  }

  /** Requests of the page after this number that went wrong. */
  failedAfter(number: number): number[] {
    const { site } = this.now();
    return this.requests.filter((one) => one.number > number && one.site === site && !one.isRedirected && (one.fault !== '' || (one.status ?? 0) >= 400)).map((one) => one.number);
  }

  /** How many errors of the page as it is now nobody has asked for yet. */
  get errors(): number {
    const { site } = this.now();
    return this.messages.filter((one) => one.site === site && one.level === 'error' && !one.isBefore).length;
  }

  /** What the document of the page asked, the oldest first. Of another site only where and how it ended. */
  list(filter: string): string[] {
    const { site } = this.now();
    return this.requests.filter((one) => one.site === site).map((one) => lineOf(one, siteOf(one.url) === site)).filter((line) => line.toLowerCase().includes(filter.toLowerCase()));
  }

  /** Null when there is no such request of this page. */
  async details(number: number): Promise<string | null> {
    const { site } = this.now();
    const one = this.requests.find((request) => request.number === number && request.site === site);
    if (!one) return null;
    if (siteOf(one.url) !== site) return `${lineOf(one, false)}\n\nIt went to another site, so Puffin does not show more of it.`;
    const sent = one.body || !one.hasBody ? one.body : await within(this.ask('Network.getRequestPostData', { requestId: one.id })).then((found) => (found as { postData: string }).postData, () => '(not kept)');
    return [lineOf(one, true), part('Sent headers', headers(one.sent)), sent && part('Sent', bodyOf(sent)), part('Answered headers', headers(one.got)), part('Answered', await this.answerOf(one))].filter(Boolean).join('\n\n');
  }

  private async answerOf(one: Asked): Promise<string> {
    if (one.isRedirected) return '(sent on to another address)';
    if (one.fault) return `(${one.fault})`;
    if (one.ended === null) return '(not all of it is here yet)';
    const got = (await within(this.ask('Network.getResponseBody', { requestId: one.id })).catch(() => null)) as { body: string; base64Encoded: boolean } | null;
    if (!got) return '(not kept)';
    if (!got.base64Encoded) return bodyOf(got.body);
    const bytes = Buffer.from(got.body, 'base64');
    return `(${bytes.length} bytes that are no text)`;
  }
}

interface Answer {
  status: number;
  mimeType: string;
  headers: Record<string, string>;
}

function answered(one: Asked, { status, mimeType, headers }: Answer) {
  one.status = status;
  one.type = mimeType;
  one.got = headers;
}

const siteOf = (address: string) => (/^(https?|wss?):/.test(address) && URL.canParse(address) ? new URL(address).host : '');
const part = (title: string, text: string) => `${title}:\n${text || '(nothing)'}`;
const withoutQuery = (address: string) => address.split(/[?#]/)[0]!;
const placeOf = (frame: Frame | undefined) => (frame?.url ? `${withoutQuery(frame.url)}:${frame.lineNumber + 1}:${frame.columnNumber + 1}` : '');
const plain = (text: string, longest: number) => visible(withoutKeys(text)).slice(0, longest);

function lineOf({ number, method, url, status, fault, kind, type, began, ended, size }: Asked, isOwn: boolean): string {
  const address = plain(shownAddress(url.replace(/^ws/, 'http')).replace(/^http/, url.startsWith('ws') ? 'ws' : 'http'), 500);
  const how = fault ? `failed (${fault})` : (status ?? 'no answer yet');
  if (!isOwn) return `[${number}] ${withoutQuery(address)} ${how} (another site)`;
  const time = ended === null || Number.isNaN(began) ? '' : `${Math.round((ended - began) * 1000)} ms`;
  return `[${number}] ${visible(method).slice(0, 20)} ${address} ${how} (${[visible(kind), visible(type), time, `${size} bytes`].filter(Boolean).join(', ')})`;
}

function headers(all: Record<string, string>): string {
  return Object.entries(all).slice(0, MOST_HEADERS).map(([name, value]) => `${visible(name).slice(0, 100)}: ${isSecret(name) ? '(hidden)' : plain(String(value), 500)}`).join('\n');
}

function bodyOf(text: string): string {
  const all = visible(withoutKeys(text.slice(0, LONGEST_RAW)));
  return all.length > LONGEST_BODY ? `${all.slice(0, LONGEST_BODY)}\n(cut off: it has ${text.length} characters)` : all;
}

/** As the console shows it: `%s` and the like filled in, and an object by what is in it. */
function said(args: Remote[]): string {
  const [first, ...rest] = args;
  if (typeof first?.value !== 'string') return args.map(shown).join(' ');
  const text = first.value.replace(/%([sdifoOc%])/g, (sign, kind: string) => {
    if (kind === '%') return '%';
    const next = rest.shift();
    return !next ? sign : kind === 'c' ? '' : shown(next);
  });
  return [text, ...rest.map(shown)].join(' ');
}

const shown = ({ type, value, unserializableValue, description, preview }: Remote): string => {
  if (typeof value === 'string') return value;
  if (preview && preview.subtype !== 'error') return previewed(preview);
  if (value !== undefined) return JSON.stringify(value);
  return unserializableValue ?? description ?? type;
};

function previewed({ subtype, properties, overflow }: Preview): string {
  const isList = subtype === 'array' || subtype === 'typedarray';
  const all = properties.map(({ name, type, value, valuePreview }) => {
    const text = valuePreview ? previewed(valuePreview) : type === 'string' ? JSON.stringify(value ?? '') : (value ?? type);
    return isList ? text : `${JSON.stringify(name)}: ${text}`;
  });
  if (overflow) all.push('…');
  return isList ? `[${all.join(', ')}]` : `{${all.join(', ')}}`;
}
