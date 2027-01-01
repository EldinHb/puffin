import { describe, expect, test, vi } from 'vitest';
import type { BridgeEvent, FarBrowserEvent, Method, PagePicture, Problem } from '../src/protocol/index.ts';
import { makeBrowser } from '../src/web/browser.ts';

// The browser of the Mac in the page of another device, against a played engine.

const SIZE = { width: 390, height: 700, scale: 2 };
const refusal = (code: Problem['code']) => ({ ok: false as const, problem: { code, message: `Refused: ${code}.`, fix: null } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const picture = (number: number, pageId = 'p1'): BridgeEvent & PagePicture => ({ type: 'picture', pageId, number, picture: 'data:image/jpeg;base64,', width: 390, height: 700, sizedBy: null });

function start({ isThere = true }: { isThere?: boolean } = {}) {
  const asked: [Method, unknown][] = [];
  const answers: Partial<Record<Method, unknown>> = { followBrowser: { ok: true, value: { isThere } } };
  const browser = makeBrowser(((method: Method, params: unknown) => {
    asked.push([method, params]);
    return Promise.resolve(answers[method] ?? { ok: true, value: {} });
  }) as never);
  const events: FarBrowserEvent[] = [];
  browser.onBrowser((event) => events.push(event));
  const connect = async () => {
    browser.hear({ type: 'welcome', seq: 1, snapshot: null });
    await settle();
  };
  const take = (method: Method) => asked.filter(([one]) => one === method).map(([, params]) => params);
  const app = (is: boolean) => browser.hear({ type: 'browser', event: { type: 'app', isThere: is } });
  return { browser, asked, answers, events, connect, take, app };
}

describe('asking the browser', () => {
  test('passes on what it is asked, and gives the value or the refusal', async () => {
    const { browser, answers, take } = start();
    answers.browse = { ok: true, value: { value: { pages: [] } } };
    expect(await browser.browse('pages', {})).toEqual({ ok: true, value: { pages: [] } });
    expect(take('browse')).toEqual([{ method: 'pages', params: {} }]);
    answers.browse = refusal('app-closed');
    expect(await browser.browse('pages', {})).toMatchObject({ ok: false, problem: { code: 'app-closed' } });
  });

  test('does nothing for what is about the window there', async () => {
    const { browser, asked } = start();
    for (const method of ['place', 'focus', 'keys']) expect(await browser.browse(method, {})).toEqual({ ok: true, value: {} });
    expect(asked).toEqual([]);
  });
});

describe('the events', () => {
  test('are asked for on each connection, and begin with whether the app is open there', async () => {
    const { browser, events, connect, take, app } = start();
    await connect();
    expect(events).toEqual([{ type: 'app', isThere: true }]);
    expect(browser.hear({ type: 'browser', event: { type: 'closed', pageId: 'p1' } })).toBe(true);
    app(false);
    expect(events.slice(1)).toEqual([{ type: 'closed', pageId: 'p1' }, { type: 'app', isThere: false }]);
    expect(browser.hear({ type: 'offline', problem: null })).toBe(false); // The rest has to hear that too.
    await connect();
    expect(take('followBrowser')).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: 'app', isThere: true });
  });

  test('tell who listens late whether the app is open', async () => {
    const { browser, connect } = start({ isThere: false });
    await connect();
    const late = vi.fn();
    browser.onBrowser(late);
    expect(late).toHaveBeenCalledWith({ type: 'app', isThere: false });
  });
});

describe('the pictures of a page', () => {
  test('come one at a time: the next is asked for once the last is on the screen', async () => {
    const { browser, connect, take } = start();
    await connect();
    let drawn = () => {};
    const draw = vi.fn(() => new Promise<void>((resolve) => (drawn = resolve)));
    browser.followPage('p1', SIZE, draw, vi.fn());
    expect(take('followPage')).toEqual([{ pageId: 'p1', ...SIZE }]);
    expect(browser.hear(picture(1))).toBe(true);
    await settle();
    expect(draw).toHaveBeenCalledOnce();
    expect(take('drewPicture')).toEqual([]);
    drawn();
    await settle();
    expect(take('drewPicture')).toEqual([{ pageId: 'p1', number: 1 }]);
  });

  test('are asked for anew after one that cannot be drawn, as the page may not change again', async () => {
    const { browser, connect, take } = start();
    await connect();
    vi.useFakeTimers();
    browser.followPage('p1', SIZE, () => Promise.reject(new Error('No picture.')), vi.fn());
    browser.hear(picture(1));
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    expect(take('leavePage')).toHaveLength(1);
    expect(take('followPage')).toHaveLength(2);
  });

  test('go on after one that cannot be drawn', async () => {
    const { browser, connect, take } = start();
    await connect();
    browser.followPage('p1', SIZE, () => Promise.reject(new Error('No picture.')), vi.fn());
    browser.hear(picture(1));
    await settle();
    expect(take('drewPicture')).toEqual([{ pageId: 'p1', number: 1 }]);
  });

  test('are followed again after a break, and one of before is not answered', async () => {
    const { browser, connect, take } = start();
    let drawn = () => {};
    browser.followPage('p1', SIZE, () => new Promise<void>((resolve) => (drawn = resolve)), vi.fn());
    expect(take('followPage')).toEqual([]); // Nobody is connected yet.
    await connect();
    expect(take('followPage')).toHaveLength(1);
    browser.hear(picture(1));
    browser.hear({ type: 'offline', problem: null });
    await connect();
    drawn();
    await settle();
    expect(take('followPage')).toHaveLength(2);
    expect(take('drewPicture')).toEqual([]);
  });

  test('wait for the app to open there', async () => {
    const { browser, connect, take, app } = start({ isThere: false });
    await connect();
    browser.followPage('p1', SIZE, vi.fn(), vi.fn());
    expect(take('followPage')).toEqual([]);
    app(true);
    expect(take('followPage')).toHaveLength(1);
  });

  test('follow the size, and end', async () => {
    const { browser, connect, take } = start();
    await connect();
    const draw = vi.fn();
    const followed = browser.followPage('p1', SIZE, draw, vi.fn());
    followed.resize({ ...SIZE });
    followed.resize({ ...SIZE, width: 700, height: 390 });
    expect(take('followPage')).toEqual([{ pageId: 'p1', ...SIZE }, { pageId: 'p1', width: 700, height: 390, scale: 2 }]);
    followed.end();
    followed.end();
    followed.resize(SIZE);
    browser.hear(picture(1));
    await settle();
    expect(take('leavePage')).toEqual([{ pageId: 'p1' }]);
    expect(take('followPage')).toHaveLength(2);
    expect(draw).not.toHaveBeenCalled();
  });

  test('go to the last who follows the page, and the first cannot end that', async () => {
    const { browser, connect, asked } = start();
    await connect();
    const [one, two] = [vi.fn(), vi.fn()];
    const first = browser.followPage('p1', SIZE, one, vi.fn());
    browser.followPage('p1', SIZE, two, vi.fn());
    first.end();
    browser.hear(picture(1));
    await settle();
    expect(asked.map(([method]) => method)).toEqual(['followBrowser', 'followPage', 'leavePage', 'followPage', 'drewPicture']);
    expect(one).not.toHaveBeenCalled();
    expect(two).toHaveBeenCalledOnce();
  });

  test('say why there are none, but not for what passes by itself', async () => {
    const { browser, connect, answers } = start();
    await connect();
    const refused = vi.fn();
    answers.followPage = refusal('app-closed');
    browser.followPage('p1', SIZE, vi.fn(), refused);
    await settle();
    expect(refused).not.toHaveBeenCalled();
    answers.followPage = refusal('too-many');
    browser.followPage('p1', SIZE, vi.fn(), refused);
    await settle();
    expect(refused).toHaveBeenCalledWith(expect.objectContaining({ code: 'too-many' }));
  });
});
