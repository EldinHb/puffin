/**
 * Notes a fault in engine.log without its message: messages of git and other programs can hold
 * passwords and pieces of files. Where it happened is enough to find it.
 */
export function logFault(during: string, error: unknown) {
  const { name, code, message, ending, stack = '' } = error instanceof Error ? (error as NodeJS.ErrnoException & { ending?: string }) : { name: typeof error, message: '', code: undefined, ending: undefined };
  // The stack begins with the message, which can have lines that look like places.
  const end = stack.indexOf(message);
  const places = end < 0 ? [] : stack.slice(end + message.length).split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 8);
  // Only git has an ending, and then the message is just its command.
  const how = [name, ...(code === undefined ? [] : [code])].join(' ') + (ending === undefined ? '' : `, ${message}, ${ending}`);
  console.error([`${new Date().toISOString()} ${during}: ${how}`, ...places].join('\n'));
}
