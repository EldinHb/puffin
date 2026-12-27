/**
 * Node opens its debugger for every program that sends this signal. Through that, such a program could read what is in our
 * memory and do all that we can do. With a listener of our own, Node leaves it alone.
 */
export const noDebugger = () => void process.on('SIGUSR1', () => {});
