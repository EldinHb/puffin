import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import { PROTOCOL_VERSION, type Bare, type Bridge, type BridgeEvent, type BrowserEvent, type ClientMessage, type FreshStartReply, type Other, type PanelEvent, type Problem, type Reply, type Stills, type SystemEvent } from '../protocol/index.ts';
import type { LinkEvent } from './engine-link.ts';

declare const __BUILD__: string;

const OFFLINE: Problem = {
  code: 'offline',
  message: 'There is no connection to the engine.',
  fix: 'Puffin reconnects by itself. Check whether this went through, then try again.',
};

const waiting = new Map<number, (reply: Reply<never>) => void>();
/**
 * Which connection this page follows. Events of an earlier one, also from before a reload, can still
 * arrive. Taking them would make us skip changes of this one.
 */
let connection = 0;
let lastRequest = 0;
let online = false;
/** The number of the last change this page has seen. */
let seq: number | null = null;
let listener: (event: BridgeEvent) => void = () => {};

const send = (message: ClientMessage) => ipcRenderer.send('engine:send', connection, message);

function goOffline() {
  online = false;
  for (const answer of waiting.values()) answer({ ok: false, problem: OFFLINE });
  waiting.clear();
}

ipcRenderer.on('engine:event', (_, from: number, event: LinkEvent) => {
  if (from !== connection) return;
  switch (event.type) {
    case 'open':
      return send({ type: 'hello', protocol: PROTOCOL_VERSION, build: __BUILD__, since: seq });
    case 'reply':
      waiting.get(event.id)?.(event.reply as Reply<never>);
      waiting.delete(event.id);
      return;
    case 'pong':
      return;
    case 'welcome':
      online = true;
      if (event.snapshot) seq = event.seq;
      break;
    case 'change':
      seq = event.seq;
      break;
    case 'refused':
    case 'offline':
      goOffline();
      break;
  }
  listener(event);
});

const bridge: Bridge = {
  bare: ipcRenderer.sendSync('bare') as Bare | null, // The page needs it before it draws anything.
  here: { mac: null, secrets: true, finder: true, repair: true, zoom: true, folderDialog: true, browser: true },
  afar: null,
  listen(onEvent) {
    goOffline();
    listener = onEvent;
    seq = null; // This listener knows nothing yet, so it needs a snapshot.
    connection = Date.now() + Math.random(); // Also different from the ones before a reload.
    ipcRenderer.send('engine:connect', connection);
  },
  request(method, params) {
    if (!online) return Promise.resolve({ ok: false, problem: OFFLINE });
    return new Promise((resolve) => {
      const id = ++lastRequest;
      waiting.set(id, resolve);
      send({ type: 'request', id, method, params });
    });
  },
  setPluginKey: (given) => ipcRenderer.invoke('set-plugin-key', given) as ReturnType<Bridge['setPluginKey']>,
  signIn: (given) => ipcRenderer.invoke('sign-in', 'begin', given) as ReturnType<Bridge['signIn']>,
  signInWith: (address) => ipcRenderer.invoke('sign-in', 'came-back', address) as ReturnType<Bridge['signInWith']>,
  cancelSignIn: () => ipcRenderer.invoke('sign-in', 'cancel') as ReturnType<Bridge['cancelSignIn']>,
  chooseFolder: () => ipcRenderer.invoke('choose-folder') as Promise<string | null>,
  chooseFiles: () => ipcRenderer.invoke('choose-files') as Promise<string[]>,
  pathOf: (file) => webUtils.getPathForFile(file),
  stillsOf: (video) => ipcRenderer.invoke('stills-of', video) as Promise<Stills>,
  previewFile: async (fileId) => {
    const reply = await bridge.request('loadFile', { fileId });
    return reply.ok && reply.value.path !== null && ((await ipcRenderer.invoke('preview-file', reply.value.path)) as boolean);
  },
  restartEngine: () => ipcRenderer.invoke('restart-engine') as Promise<void>,
  startFresh: () => ipcRenderer.invoke('start-fresh') as Promise<FreshStartReply>,
  openLink: (address) => ipcRenderer.invoke('open-link', address) as Promise<void>,
  showInFinder: (path) => ipcRenderer.invoke('show-in-finder', path) as Promise<void>,
  zoom: (factor) => webFrame.setZoomFactor(factor),
  opensAtLogin: () => ipcRenderer.invoke('opens-at-login') as Promise<boolean | null>,
  setOpensAtLogin: (isOn) => ipcRenderer.invoke('opens-at-login', isOn) as Promise<boolean | null>,
  notify: (notice) => ipcRenderer.send('notify', notice),
  onSystem: (onEvent) => {
    ipcRenderer.on('system', (_, event: SystemEvent) => onEvent(event));
    ipcRenderer.send('system:listen');
  },
  browse: (method, params) => ipcRenderer.invoke('browse', method, params) as ReturnType<Bridge['browse']> as Promise<never>,
  onBrowser: (onEvent) => {
    ipcRenderer.on('browser', (_, event: BrowserEvent) => onEvent(event));
  },
  panel: (method, params) => ipcRenderer.invoke('panel', method, params) as ReturnType<Bridge['panel']> as Promise<never>,
  onPanel: (onEvent) => {
    ipcRenderer.on('panel', (_, event: PanelEvent) => onEvent(event));
  },
  others: (onEvent) => {
    ipcRenderer.on('others', (_, others: Other[]) => onEvent(others));
    ipcRenderer.send('others:listen');
  },
  addOther: (link) => ipcRenderer.invoke('others:add', link) as ReturnType<Bridge['addOther']>,
  openOther: (id) => ipcRenderer.invoke('others:open', id) as ReturnType<Bridge['openOther']>,
  renameOther: (id, name) => ipcRenderer.invoke('others:rename', id, name) as ReturnType<Bridge['renameOther']>,
  forgetOther: (id) => ipcRenderer.invoke('others:forget', id) as ReturnType<Bridge['forgetOther']>,
  onMenu: (onCommand) => {
    ipcRenderer.on('menu', (_, commandId: string) => onCommand(commandId));
  },
};

contextBridge.exposeInMainWorld('puffin', bridge);
