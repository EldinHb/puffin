import { hostname } from 'node:os';
import { PRODUCT } from '../protocol/index.ts';
import { mac } from './mac/index.ts';
import { copiesWith } from './mac/copies.ts';
import type { EngineHalf, WindowHalf } from './types.ts';

// A system that has no folder yet: what macOS shares with others, and an honest no to the rest. It goes when
// Linux and Windows have theirs.

const nothing = () => Promise.resolve(new Set<number>());

export const elsewhere: EngineHalf & WindowHalf = {
  ...mac,
  processes: { ...mac.processes, marked: nothing, workingIn: nothing },
  copies: { ...copiesWith('cp -fP --reflink=auto', '-p', '-pR'), unlock: () => Promise.resolve() },
  sandbox: {
    ...mac.sandbox,
    can: (what) => ({
      message: what === 'commands' ? 'Puffin can run this in a sandbox only on macOS. Turn the sandbox off for this project to run it.' : `${PRODUCT} can only seal off the code of a plugin on macOS, so it does not run here.`,
    }),
  },
  disk: { ...mac.disk, computerName: () => Promise.resolve(hostname().replace(/\..*/, '')) },
  shell: { ...mac.shell, utf8: 'C.UTF-8' },
  desktop: { ...mac.desktop, safe: { ...mac.desktop.safe, isReal: false }, proxySettings: () => '', markDownload: () => Promise.resolve(true), isShiftHeld: () => Promise.resolve(false) },
};
