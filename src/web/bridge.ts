import type { Afar, Allowance, Bridge, Me, Notice, Problem, SystemEvent, WentWell } from '../protocol/index.ts';
import { makeBrowser } from './browser.ts';
import { inApp } from './in-app.ts';
import { chooseFiles, fileAddress, upload } from './files.ts';
import { makeLink, type LinkOptions } from './link.ts';
import { makePanels } from './panels.ts';
import { stillsOf } from './stills.ts';

// `window.puffin` of the page that the engine serves to other devices. What only the app on its computer can do is
// refused here with "only-there", as the engine does.

const onlyThere = (mac: string): Problem => ({ code: 'only-there', message: `Only the Puffin app on ${mac} can do this.`, fix: null });

export function makeBridge(me: Me, options: Pick<LinkOptions, 'open' | 'isSame' | 'isPaired' | 'removed' | 'reload'>): Bridge {
  const mac = me.computer;
  const link = makeLink({ ...options, build: __BUILD__, mac });
  const browser = makeBrowser((method, params) => link.request(method, params));
  const panels = makePanels((method, params) => link.request(method, params));
  const refused: WentWell = { ok: false, problem: onlyThere(mac) };
  const there = () => Promise.resolve(refused);
  let tell: (event: SystemEvent) => void = () => {};
  let notice: Notification | null = null;
  /** What a click on the last one opens, in the app. */
  let opens: Notice['opens'] | null = null;

  const isFront = () => document.visibilityState === 'visible' && document.hasFocus();
  const front = () => tell({ type: 'front', isFront: isFront() });
  const back = () => {
    if (document.visibilityState !== 'visible') return;
    link.retry();
    tell({ type: 'awake' }); // A phone freezes a page that is not in view, so its timers are late.
  };

  const allowance = (): Allowance => (Notification.permission === 'granted' ? 'allowed' : Notification.permission === 'denied' ? 'refused' : 'ask');

  const afar: Afar = {
    deviceId: me.deviceId,
    upload,
    fileAddress,
    retry: () => link.retry(),
    followPage: browser.followPage,
    holdPanel: panels.hold,
    isInApp: inApp !== null,
    notifications: inApp
      ? { state: () => 'allowed', ask: () => Promise.resolve('allowed') }
      : typeof Notification === 'undefined'
        ? null
        : { state: allowance, ask: async () => (await Notification.requestPermission(), allowance()) },
  };

  function notify(next: Notice | null) {
    if (inApp) {
      opens = next?.opens ?? null;
      return inApp.notify(next && { title: next.title, text: next.text });
    }
    notice?.close();
    notice = null;
    if (!next || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      const mine = new Notification(`${mac}: ${next.title}`, { body: next.text, silent: true, tag: 'puffin', icon: '/icon-192.png' });
      mine.onshow = () => tell({ type: 'notice-shown', isShown: true });
      mine.onerror = () => tell({ type: 'notice-shown', isShown: false });
      mine.onclick = () => {
        window.focus();
        tell({ type: 'notice-clicked', opens: next.opens });
        mine.close();
      };
      notice = mine;
    } catch {
      tell({ type: 'notice-shown', isShown: false }); // Such as on Android, where only a service worker may show one.
    }
  }

  return {
    bare: 'afar',
    here: { mac, secrets: false, finder: false, repair: false, zoom: inApp !== null, folderDialog: false, browser: true },
    afar,
    listen(listener) {
      link.listen((event) => browser.hear(event) || panels.hear(event) || listener(event));
      document.addEventListener('visibilitychange', back);
      addEventListener('online', back);
      addEventListener('pageshow', back);
    },
    request: (method, params) => link.request(method, params),
    setPluginKey: there,
    signIn: there,
    signInWith: there,
    cancelSignIn: there,
    chooseFolder: () => Promise.resolve(null),
    chooseFiles,
    pathOf: () => '',
    stillsOf: (_, fileId) => (fileId ? stillsOf(fileAddress(fileId)) : Promise.resolve({ seconds: 0, hasSound: null, pictures: [] })),
    previewFile: () => Promise.resolve(false),
    openLink: (address) => {
      if (inApp) return inApp.openLink(address);
      if (URL.canParse(address)) {
        const { protocol, href } = new URL(address);
        if (['http:', 'https:', 'mailto:'].includes(protocol)) window.open(href, '_blank', 'noopener,noreferrer');
      }
      return Promise.resolve();
    },
    showInFinder: () => Promise.resolve(),
    zoom: (factor) => inApp?.zoom(factor),
    onMenu: (listener) => inApp?.onMenu(listener),
    notify,
    opensAtLogin: () => Promise.resolve(null),
    setOpensAtLogin: () => Promise.resolve(null),
    onSystem(listener) {
      tell = listener;
      for (const type of ['focus', 'blur']) addEventListener(type, front);
      document.addEventListener('visibilitychange', front);
      front();
      inApp?.onNotice((what) => {
        if (what !== 'clicked') tell({ type: 'notice-shown', isShown: what === 'shown' });
        else if (opens) tell({ type: 'notice-clicked', opens });
      });
      inApp?.onAwake(back);
    },
    browse: browser.browse,
    onBrowser: browser.onBrowser,
    panel: (method, params) => panels.ask(method, params),
    onPanel: (listener) => panels.on(listener),
    restartEngine: () => Promise.resolve(),
    startFresh: () => Promise.resolve({ ok: false, problem: onlyThere(mac) }),
    others: () => {},
    addOther: () => Promise.resolve({ ok: false, problem: onlyThere(mac) }),
    openOther: there,
    renameOther: there,
    forgetOther: () => Promise.resolve({ ok: false, problem: onlyThere(mac) }),
  };
}
