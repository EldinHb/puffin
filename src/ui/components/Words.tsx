/** A sentence from the engine. What is between backticks in it is something to type, and looks like code. */
export function Words({ text }: { text: string }) {
  return text.split('`').map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part));
}
