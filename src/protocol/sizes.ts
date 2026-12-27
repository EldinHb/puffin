// Sizes of files, counted as macOS does, so that a limit and what the user sees are never two different numbers.

export const KB = 1000;
export const MB = 1000 * KB;

/** Of a file with a message, in bytes. */
export const LARGEST_FILE = 500 * MB;
/** Of one without a path, such as something pasted, because it travels as text. */
export const LARGEST_PASTED = 20 * MB;

const UNITS = ['kB', 'MB', 'GB', 'TB'];

/** "24 kB" or "1.9 GB". */
export function fileSize(bytes: number): string {
  if (bytes < KB) return bytes === 1 ? '1 byte' : `${bytes} bytes`;
  let value = bytes / KB;
  let unit = 0;
  for (; value >= 999.5 && unit < UNITS.length - 1; unit++) value /= 1000;
  return `${value.toFixed(value < 10 && unit > 0 ? 1 : 0).replace(/\.0$/, '')} ${UNITS[unit]}`;
}

/** For one above a limit, so upwards: “501 MB, and a file can be 500 MB”. */
export const sizeAbove = (bytes: number) => `${Math.ceil(bytes / MB)} MB`;
