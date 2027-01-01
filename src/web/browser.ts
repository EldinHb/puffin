import { FarBrowserMethod, type Afar, type Bridge, type BridgeEvent, type BrowserReply, type FarBrowserEvent, type PagePicture, type PageSize, type Problem } from '../protocol/index.ts';

// The browser of the computer that the engine is on, for a page from another device. A connection that breaks ends all that
// it followed, and so does the app there when it closes. So what is in view is followed again each time that they are back.

interface Look {
  size: PageSize;
  draw: (picture: PagePicture) => unknown;
  refused: (problem: Problem) => void;
}

/** How long after a picture that could not be drawn a new one is asked for, in milliseconds. The page may not change, and then none comes by itself. */
const ANEW = 1000;
/** These come by themselves again, so nobody has to hear of them here. */
const PASSING: Problem['code'][] = ['offline', 'app-closed'];

export function makeBrowser(request: Bridge['request']) {
  const looks = new Map<string, Look>();
  let tell: (event: FarBrowserEvent) => void = () => {};
  /** Counts the connections. A picture of the one before is not to be answered on the next. */
  let connection = 0;
  /** Whether the app is open there. Null while nobody can know. */
  let isThere: boolean | null = null;

  function app(is: boolean) {
    isThere = is;
    tell({ type: 'app', isThere: is });
    if (is) for (const [pageId, look] of looks) void follow(pageId, look);
  }

  async function begin() {
    const mine = ++connection;
    isThere = null;
    const reply = await request('followBrowser', {});
    if (reply.ok && mine === connection) app(reply.value.isThere);
  }

  async function follow(pageId: string, look: Look) {
    if (!isThere) return;
    const reply = await request('followPage', { pageId, ...look.size });
    if (!reply.ok && !PASSING.includes(reply.problem.code) && looks.get(pageId) === look) look.refused(reply.problem);
  }

  async function show(picture: PagePicture) {
    const { pageId, number } = picture;
    const look = looks.get(pageId);
    if (!look) return;
    const mine = connection;
    try {
      await look.draw(picture);
    } catch {
      // One that cannot be drawn may not stop the next. Who draws takes no clicks until then.
      setTimeout(() => {
        if (mine !== connection || looks.get(pageId) !== look) return;
        void request('leavePage', { pageId });
        void follow(pageId, look);
      }, ANEW);
    }
    if (mine === connection && looks.get(pageId) === look) void request('drewPicture', { pageId, number });
  }

  const followPage: Afar['followPage'] = (pageId, size, draw, refused) => {
    const look: Look = { size, draw, refused };
    // Who comes second gets a whole new start, or it would wait for the next change to see anything.
    if (looks.has(pageId)) void request('leavePage', { pageId });
    looks.set(pageId, look);
    void follow(pageId, look);
    return {
      resize(next) {
        if (looks.get(pageId) !== look || (next.width === look.size.width && next.height === look.size.height && next.scale === look.size.scale)) return;
        look.size = next;
        void follow(pageId, look);
      },
      end() {
        if (looks.get(pageId) !== look) return;
        looks.delete(pageId);
        void request('leavePage', { pageId });
      },
    };
  };

  return {
    /** Takes what is about the browser out of what the engine says. True when nobody else has to hear it. */
    hear(event: BridgeEvent): boolean {
      if (event.type === 'welcome') void begin();
      else if (event.type === 'offline') {
        connection++;
        isThere = null;
      } else if (event.type === 'picture') void show(event);
      else if (event.type === 'browser') {
        if (event.event.type === 'app') app(event.event.isThere);
        else tell(event.event);
      }
      return event.type === 'picture' || event.type === 'browser';
    },
    browse: (async (method, params) => {
      const far = FarBrowserMethod.safeParse(method);
      if (!far.success) return { ok: true, value: {} }; // Where it is in the window there, which is no matter of this one.
      const reply = await request('browse', { method: far.data, params });
      return reply.ok ? { ok: true, value: reply.value.value } : reply;
    }) as (method: string, params: unknown) => Promise<BrowserReply<never>>,
    onBrowser: (listener: typeof tell) => {
      tell = listener;
      if (isThere !== null) tell({ type: 'app', isThere });
    },
    followPage,
  };
}
