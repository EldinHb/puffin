/**
 * On the socket, each message is one line of JSON. Returns a function that takes pieces of text as
 * they arrive. A line longer than `limit` characters is never kept: `onTooLong` has to end the connection.
 */
export function readLines(onLine: (line: string) => void, limit: number, onTooLong: () => void) {
  let rest = '';
  let isEnded = false;
  return (piece: string) => {
    if (isEnded) return;
    const lines = (rest + piece).split('\n');
    rest = lines.pop() ?? '';
    if (rest.length > limit || lines.some((line) => line.length > limit)) {
      isEnded = true;
      rest = '';
      onTooLong();
      return;
    }
    for (const line of lines) if (line) onLine(line);
  };
}
