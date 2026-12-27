import { watch } from 'node:fs';
import { stat } from 'node:fs/promises';
import { sep } from 'node:path';
import { disk } from '../platform/index.ts';

/** How long it stays quiet before it tells, and the longest that it waits for that, in milliseconds. */
const QUIET = 50;
const LONGEST = 500;
/** How often it looks whether the folder itself is still there. */
const LOOK = 1000;

/** A file that Puffin is still writing, beside the one that it replaces. */
export const PASSING = '.puffin-writes-';
/** What git writes all the time and that says nothing about files or branches, and what Puffin itself is writing. */
const NOISE = /(^|\/)\.git(\/(objects|logs|puffin-[^/]*|refs\/puffin)(\/.*)?|\/.*\.lock)?$|(^|\/)\.puffin-writes-/;

/** For tests, as a system that misses changes: each so many of them is not told, and with 1 none. */
const MISSED = Number(process.env.PUFFIN_MISSED_CHANGES) || Infinity;
let count = 0;

/**
 * Tells what changed in a folder, at any depth, with paths from there. Without a name when the system
 * does not say what, or the folder itself is gone: then look at everything. It can miss changes or tell them
 * late, so it only goes together with `looking`. Returns what ends it.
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
  const watcher = begin(folder, (path) => ++count % MISSED !== 0 && saw(path));
  watcher?.on('error', () => saw(null));
  // The system says nothing when the folder itself, or one above it, is moved away or replaced.
  // Without holding up anything else when the disk is slow, and never two at a time.
  let hasEnded = false;
  let was: number | null | undefined;
  let isLooking = false;
  const visit = async () => {
    if (isLooking) return;
    isLooking = true;
    const now = await stat(folder).then((on) => disk.idOf(on), () => null);
    isLooking = false;
    if (hasEnded) return;
    if (was !== undefined && now !== was) saw(null);
    was = now;
  };
  void visit();
  const look = setInterval(() => void visit(), LOOK);
  return () => {
    hasEnded = true;
    clearTimeout(timer);
    watcher?.close();
    clearInterval(look);
  };
}

/** Null when the system has no watcher left, or none for this disk. */
function begin(folder: string, saw: (path: string | null) => void) {
  try {
    return watch(folder, { recursive: true }, (_, path) => saw(path === null ? null : path.split(sep).join('/')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
    return null;
  }
}
