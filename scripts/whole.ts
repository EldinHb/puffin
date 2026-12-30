// Everything takes the better part of an hour, so only the user starts it: in a terminal, or an agent that they told to.
const ASKED = '--the-user-asked';

/** The arguments without that option. Ends the program when it is not the user. */
export function ofTheUser(args: string[], instead: string): string[] {
  if (process.stdin.isTTY || args.includes(ASKED)) return args.filter((arg) => arg !== ASKED);
  console.error(`This runs all tests, and that is only for when the user asks for it. ${instead}\nWhen the user did ask for all tests in this conversation, add: -- ${ASKED}`);
  process.exit(1);
}
