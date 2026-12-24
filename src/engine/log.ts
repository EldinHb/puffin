/**
 * Notes a fault in engine.log without its message: messages of git and other programs can hold
 * passwords and pieces of files. Where it happened is enough to find it.
 */
export function logFault(during: string, error: unknown) {
  const { name, code, message, stack = '' } = error instanceof Error ? (error as NodeJS.ErrnoException) : { name: typeof error, message: '', code: undefined };
  // The stack begins with the message, which can have lines that look like places.
  const end = stack.indexOf(message);
  const places = end < 0 ? [] : stack.slice(end + message.length).split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 8);
  console.error([`${new Date().toISOString()} ${during}: ${name}${code === undefined ? '' : ` ${code}`}`, ...places].join('\n'));
}
