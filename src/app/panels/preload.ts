import { ipcRenderer } from 'electron';

// The only code of Puffin beside a panel, in a world of its own that the panel cannot reach. A panel that
// does not let this answer is stuck.
ipcRenderer.on('there', (_, count: number) => ipcRenderer.send('here', count));
