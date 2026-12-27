import { PRODUCT } from '../protocol/index.ts';
import { mac } from './mac/index.ts';
import { copiesWith } from './mac/copies.ts';
import type { EngineHalf, WindowHalf } from './types.ts';

// A system that has no folder yet: what macOS shares with others, and an honest no to the rest. It goes when
// Linux and Windows have theirs.

export const elsewhere: EngineHalf & WindowHalf = {
  ...mac,
  copies: { ...copiesWith('cp -fP --reflink=auto'), unlock: () => Promise.resolve() },
  sandbox: {
    ...mac.sandbox,
    can: (what) => ({
      message: what === 'commands' ? 'Puffin can run this in a sandbox only on macOS. Turn the sandbox off for this project to run it.' : `${PRODUCT} can only seal off the code of a plugin on macOS, so it does not run here.`,
    }),
  },
  desktop: { ...mac.desktop, proxySettings: () => '', markDownload: () => Promise.resolve(true), isShiftHeld: () => Promise.resolve(false) },
};
