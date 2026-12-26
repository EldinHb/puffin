import { session, type OnBeforeRequestListenerDetails, type Session, type WebContents } from 'electron';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Reach } from '../../protocol/index.ts';
import { farthest, isNearer } from '../../system/reach.ts';
import { hostOf } from './addresses.ts';
import { STAY, Door, type LookUp } from './door.ts';

/** What a page has to say about requests and downloads that are its own. */
export interface Owner {
  /** From where Puffin itself began the navigation that comes now. Null when it did not. Asking takes it. */
  startedFrom(): Reach | null;
  /** The document that it has now. */
  readonly reach: Reach;
  /** Whether what it goes to now is sent for with a form. */
  isForm: boolean;
  refusedRequest(url: URL, reach: Reach, isPage: boolean): void;
  /** Whether its agent may be there. */
  mayVisit(url: URL): Promise<boolean>;
  /** The same for a frame in the page. */
  mayFrame(url: URL): Promise<boolean>;
  /** Its document is on this computer, and may ask nothing of others without a yes, because the agent has no network either. Not for a page that the user wants to go to. */
  isBound(isPage: boolean): Promise<boolean>;
  /** What is loaded into it now, an agent in the sandbox can have made or changed. */
  isTouched(isPage: boolean): boolean;
  /** Whether its document is from there. */
  isAt(origin: string | undefined): boolean;
  /** Whether there is one, and otherwise it says so. For a document that is bound. Before any name is looked up. */
  mayAsk(url: URL, isPage: boolean): Promise<boolean>;
  /** Until then nothing is loaded in it. */
  readonly ready: Promise<unknown>;
  download(event: Electron.Event, item: Electron.DownloadItem): void;
}

/** `origin` is for a worker, which is of no page: then one that is bound and has a document from there. */
export type OwnerOf = (page: WebContents | undefined, origin?: string) => Owner | undefined;

/**
 * So many minutes after it is certain that nothing of an agent in the sandbox runs, what it touched is open again.
 * Chromium goes on sending reports of a page that is gone for a quarter of an hour.
 */
const QUIET = 17;

const PREFIX = 'browser-';
/** Where Electron keeps them, in the data folder. */
const PARTITIONS = 'Partitions';

/** The projects of which something is kept in this data folder, also from before a crash. */
export const keptProfiles = async (folder: string) =>
  (await readdir(join(folder, PARTITIONS)).catch(() => [])).filter((name) => name.startsWith(PREFIX)).map((name) => name.slice(PREFIX.length));

/** Only for one that was not opened since Puffin started. */
export const deleteProfile = (folder: string, projectId: string) => rm(join(folder, PARTITIONS, PREFIX + projectId), { recursive: true, force: true, maxRetries: 3 });

/** What one project keeps of its browser, on this computer and apart from everything else. */
export class Profile {
  readonly session: Session;
  /** From where each request came until now, over its redirects. */
  private readonly routes = new Map<number, { from: Reach; isBound: boolean }>();
  /** Certificates of servers on this computer that the user accepted, until Puffin quits. */
  private readonly accepted = new Set<string>();

  /**
   * Servers on this computer of which an agent in the sandbox had a page, by origin. What such a page leaves behind
   * can go on without it, such as a service worker, so that stays as closed as the page was. Until nothing of it
   * can be left (`isGone`), or until Puffin quits: at the next start no worker is left.
   */
  private readonly touched = new Set<string>();
  /**
   * Minutes since nothing of such a page ran any more, and null while that is not certain. A worker that began since then
   * is of the user. Counted and not looked up, because Chromium's own time stands still while a Mac sleeps.
   */
  private quiet: number | null = null;
  private readonly minutes: NodeJS.Timeout;

  private constructor(
    projectId: string,
    private readonly door: Door,
    private readonly ownerOf: OwnerOf,
    /** Whether a page of an agent in the sandbox is open. */
    private readonly hasConfined: () => boolean,
  ) {
    if (!/^[\w-]+$/.test(projectId)) throw new Error('This cannot be the id of a project.');
    this.session = session.fromPartition(`persist:${PREFIX}${projectId}`);
    this.minutes = setInterval(() => this.count(), 60_000);
  }

  static async open(projectId: string, ownerOf: OwnerOf, hasConfined: () => boolean, lookUp?: LookUp): Promise<Profile> {
    // The proxy of the system, as Chromium itself finds it.
    const upstream = async (url: string) => {
      const [first] = (await session.defaultSession.resolveProxy(url)).split(';');
      return /^\s*PROXY (\S+)/.exec(first ?? '')?.[1] ?? null;
    };
    const profile = new Profile(projectId, new Door(upstream, lookUp), ownerOf, hasConfined);
    await profile.prepare();
    return profile;
  }

  private async prepare() {
    const { session: own, door } = this;
    const port = await door.listen();
    await own.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' });
    // As the browser that it is. Some sites do not let “Electron” sign in, and none needs to know of Puffin.
    own.setUserAgent(own.getUserAgent().replace(/ (?!Chrome|Safari|AppleWebKit|Mozilla|Version)[\w.-]+\/[\w.-]+(?= |$)/g, ''));
    own.setSpellCheckerEnabled(false);
    // What ran here before must not run again under a name that means another computer by now.
    await own.clearCache();
    await own.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] });
    own.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
    own.setPermissionCheckHandler(() => false);
    own.setDevicePermissionHandler(() => false);
    own.setDisplayMediaRequestHandler(null);
    own.webRequest.onBeforeRequest((details, answer) => {
      const isPage = details.resourceType === 'mainFrame';
      if (isPage && details.url === STAY) return answer({});
      const no = isPage ? { redirectURL: STAY } : { cancel: true };
      this.mayGo(details).then((may) => answer(may ? {} : no), () => answer(no));
    });
    const forget = ({ id }: { id: number }) => void this.routes.delete(id);
    own.webRequest.onCompleted(forget);
    own.webRequest.onErrorOccurred(forget);
    own.on('will-download', (event, item, page) => {
      const owner = this.ownerOf(page);
      if (owner) owner.download(event, item);
      else event.preventDefault();
    });
  }

  /** The one place that decides whether a request may be made. What the door sees has been here first. */
  private async mayGo({ id, url: address, resourceType, method, webContents, initiatorOrigin }: OnBeforeRequestListenerDetails): Promise<boolean> {
    const url = new URL(address);
    if (['data:', 'blob:', 'about:'].includes(url.protocol)) return true;
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return false;
    const owner = this.ownerOf(webContents);
    const isPage = resourceType === 'mainFrame';
    // Read before anything is waited for: frames and pages go on.
    const document = owner?.reach ?? 'internet';
    // Only what Puffin itself began has nobody who asked for it.
    const started = isPage && initiatorOrigin === undefined ? (owner?.startedFrom() ?? null) : null;
    const keeper = owner ?? this.ownerOf(undefined, initiatorOrigin);
    // Of no page, or of one that went elsewhere meanwhile. Without a name nobody knows whose it is.
    const isLeft = !owner?.isAt(initiatorOrigin) && (initiatorOrigin !== undefined && URL.canParse(initiatorOrigin) ? this.touched.has(initiatorOrigin) : !owner && this.touched.size > 0);
    let route = this.routes.get(id);
    if (!route) {
      let from: Reach;
      if (initiatorOrigin === undefined) from = started ?? document;
      else if (URL.canParse(initiatorOrigin)) from = await this.door.originOf(hostOf(new URL(initiatorOrigin)));
      else from = 'internet'; // A sandboxed frame or a `data:` page, which can hold anything.
      // A frame of a site that the user allowed is not bound, but one without a name is.
      const isBound = (from === 'computer' || initiatorOrigin === undefined || !URL.canParse(initiatorOrigin)) && (isLeft || ((await keeper?.isBound(isPage)) ?? false));
      route = { from, isBound };
    }
    const { from, isBound } = route;
    if (isBound && this.door.knownOf(hostOf(url)) !== 'computer' && !(await keeper?.mayAsk(url, isPage))) return false;
    const to = await this.door.reachOf(hostOf(url));
    if (isNearer(to, from)) {
      owner?.refusedRequest(url, to, isPage);
      return false;
    }
    if (isPage && owner && !(await owner.mayVisit(url))) return false;
    if ((resourceType === 'subFrame' || resourceType === 'object') && owner && !(await owner.mayFrame(url))) return false;
    // After a redirect, who sent it there asks.
    this.routes.set(id, { from: farthest([from, to]), isBound });
    if (to === 'computer' && (isBound || owner?.isTouched(isPage))) {
      this.touched.add(url.origin);
      if (keeper?.isTouched(isPage)) this.quiet = null; // And not for a worker of the user.
    }
    if (isPage) await owner?.ready;
    this.door.admit(url, to);
    if (isPage && owner) owner.isForm = method !== 'GET';
    return true;
  }

  reachOf = (host: string) => this.door.reachOf(host);
  originOf = (host: string) => this.door.originOf(host);
  /** Without looking it up. */
  knownOf = (host: string) => this.door.knownOf(host);
  faultOf = (url: URL) => this.door.faultOf(url);
  /** Of its own door, for the question that the door asks. */
  isDoor = ({ isProxy, host, port }: Electron.AuthInfo) => isProxy && host === '127.0.0.1' && port === this.door.port;
  keys = (): [string, string] => [this.door.user, this.door.password];

  touch(origin: string) {
    if (URL.canParse(origin) && this.door.knownOf(hostOf(new URL(origin))) === 'computer') {
      this.touched.add(origin);
      this.quiet = null;
    }
  }

  /** Whether it is worth a look if anything that an agent began still runs. */
  mayBeGone = () => this.touched.size > 0 && this.quiet === null && !this.hasConfined();

  /** Nothing of it runs any more. */
  isGone() {
    if (this.mayBeGone()) this.quiet = 0;
  }

  private count() {
    if (this.quiet === null) return;
    if (this.hasConfined()) this.quiet = null;
    else if (++this.quiet >= QUIET) {
      this.touched.clear();
      this.quiet = null;
    }
  }

  /** Ends the workers of these servers and of all that an agent in the sandbox touched, with what they keep to answer in the place of the server. */
  async sweep(origins: string[] = []) {
    await Promise.all(this.withTouched(origins).map((origin) => this.session.clearStorageData({ origin, storages: ['serviceworkers', 'cachestorage'] }).catch(() => {})));
  }

  withTouched = (origins: string[]) => [...new Set([...this.touched, ...origins])].filter((one) => /^https?:/.test(one));

  accept(host: string, fingerprint: string) {
    this.accepted.add(`${host} ${fingerprint}`);
  }

  hasAccepted = (host: string, fingerprint: string) => this.accepted.has(`${host} ${fingerprint}`);

  /** Everything that it keeps. */
  async forget() {
    this.accepted.clear();
    await this.session.closeAllConnections();
    await this.session.clearData();
    await this.session.clearStorageData();
    await this.session.clearCache();
    await this.session.clearAuthCache();
    await this.session.clearHostResolverCache();
    await this.session.cookies.flushStore();
  }

  close() {
    clearInterval(this.minutes);
    this.door.close();
  }
}
