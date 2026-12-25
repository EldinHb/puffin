import { statSync, watch } from 'node:fs';
import { sep } from 'node:path';

/** How long it stays quiet before it tells, and the longest that it waits for that, in milliseconds. */
const QUIET = 50;
const LONGEST = 500;
/** How often it looks whether the folder itself is still there. */
const LOOK = 1000;

/** A file that Puffin is still writing, beside the one that it replaces. */
export const PASSING = '.puffin-writes-';
/** What git writes all the time and that says nothing about files or branches, and what Puffin itself is writing. */
const NOISE = /(^|\/)\.git(\/(objects|logs|puffin-[^/]*|refs\/puffin)(\/.*)?|\/.*\.lock)?$|(^|\/)\.puffin-writes-/;

/**
 * Tells what changed in a folder, at any depth, with paths from there. Without a name when the system
 * does not say what, or the folder itself is gone: then look at everything. Returns what ends it.
 */
export function watched(folder: string, changed: (paths: string[]) => void): () => void {
  let paths = new Set<string>();
  let isUnsure = false;
  let since = 0;
  let timer: NodeJS.Timeout | undefined;
  const tell = () => {
    const now = isUnsure ? [] : [...paths];
    paths = new Set();
    isUnsure = false;
    since = 0;
    changed(now);
  };
  const saw = (path: string | null) => {
    if (path !== null && NOISE.test(path)) return;
    if (path === null) isUnsure = true;
    else paths.add(path);
    since ||= Date.now();
    clearTimeout(timer);
    timer = setTimeout(tell, Math.max(0, Math.min(QUIET, since + LONGEST - Date.now())));
  };
  const watcher = watch(folder, { recursive: true }, (_, path) => saw(path === null ? null : path.split(sep).join('/')));
  watcher.on('error', () => saw(null));
  // The system says nothing when the folder itself, or one above it, is moved away or replaced.
  const number = () => statSync(folder, { throwIfNoEntry: false })?.ino;
  let was = number();
  const look = setInterval(() => {
    const now = number();
    if (now !== was) saw(null);
    was = now;
  }, LOOK);
  return () => {
    clearTimeout(timer);
    watcher.close();
    clearInterval(look);
  };
}

/** Runs this again for whoever asks while it runs, but once for all of them, and never two at a time. */
export function oneAtATime(work: () => Promise<void>, failed: (error: unknown) => void): () => void {
  let isRunning = false;
  let isWanted = false;
  return () => {
    isWanted = true;
    if (isRunning) return;
    isRunning = true;
    void (async () => {
      while (isWanted) {
        isWanted = false;
        await work().catch(failed);
      }
      isRunning = false;
    })();
  };
}
