import { contextBridge, ipcRenderer, webFrame } from 'electron';
import type { InApp } from '../../protocol/index.ts';

// For the window of a Puffin on another Mac. Its page comes from that Mac and is a stranger here: it gets this, and nothing of
// what our own window can. The app checks for each of these which window asks, and what it has in it.

const given = (name: string) => decodeURIComponent(process.argv.find((one) => one.startsWith(`--puffin-${name}=`))?.split('=')[1] ?? '');

const inApp: InApp = {
  name: given('name'),
  notify: (notice) => ipcRenderer.send('other:notify', notice),
  onNotice: (listener) => void ipcRenderer.on('other:notice', (_, what: 'shown' | 'failed' | 'clicked') => listener(what)),
  onMenu: (listener) => void ipcRenderer.on('other:menu', (_, commandId: string) => listener(commandId)),
  openLink: (address) => ipcRenderer.invoke('other:open-link', address) as Promise<void>,
  zoom: (factor) => void (Number.isFinite(factor) && webFrame.setZoomFactor(Math.min(3, Math.max(0.5, factor)))),
  onAwake: (listener) => void ipcRenderer.on('other:awake', () => listener()),
};

// The page of the app itself, for when the other Mac has none.
if (location.href.split('?')[0] === given('away')) {
  contextBridge.exposeInMainWorld('puffinAway', {
    retry: () => ipcRenderer.invoke('other:retry') as Promise<void>,
    close: () => ipcRenderer.send('other:close'),
  });
} else contextBridge.exposeInMainWorld('puffinApp', inApp);
