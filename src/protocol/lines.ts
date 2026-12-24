/** On the socket, each message is one line of JSON. Returns a function that takes pieces of text as they arrive. */
export function readLines(onLine: (line: string) => void) {
  let rest = '';
  return (piece: string) => {
    const lines = (rest + piece).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) if (line) onLine(line);
  };
}
