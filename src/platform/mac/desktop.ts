import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { PRODUCT } from '../../protocol/index.ts';
import type { Desktop } from '../types.ts';

const SHIFT = 1 << 17;
/** Asking takes about 150 ms. A system that says nothing cannot hold up the window. */
const LONGEST = 1500;

export const desktop: Desktop = {
  words: { system: 'macOS' },
  safe: { isReal: true, closed: { message: 'The keychain of this Mac did not open.', fix: 'Unlock it, then try again.' } },

  proxySettings() {
    try {
      return execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 2000 });
    } catch {
      return '';
    }
  },

  /** As with other browsers. Electron does not do it. */
  markDownload(path) {
    const time = Math.floor(Date.now() / 1000).toString(16);
    return promisify(execFile)('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${time};${PRODUCT};`, path]).then(() => true, () => false);
  },

  isShiftHeld: () =>
    new Promise((resolve) => {
      execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import(`Cocoa`); String($.NSEvent.modifierFlags)'], { timeout: LONGEST }, (error, flags) => resolve(!error && (Number(flags) & SHIFT) !== 0));
    }),
};
