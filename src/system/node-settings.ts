import { close } from 'node:inspector';
import { processes } from '../platform/index.ts';

// Settings of Node in the user's environment. They are for the programs of the user, and not for the engine: NODE_OPTIONS
// can open a debugger, through which any program reads the keys in our memory, and NODE_DEBUG writes the headers of
// requests in the log. So the app gives them to the engine under another name, and the engine passes them on.

const NAMES = ['NODE_OPTIONS', 'NODE_DEBUG'];
const ASIDE = 'PUFFIN_NODE_SETTINGS';
let ofUser: NodeJS.ProcessEnv = {};

/** The environment to start the engine with. */
export function withoutNodeSettings(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const settings = Object.fromEntries(Object.entries(env).filter(([name]) => NAMES.includes(name)));
  return { ...Object.fromEntries(Object.entries(env).filter(([name]) => !(name in settings))), [ASIDE]: JSON.stringify(settings) };
}

/** Call it first in the engine. */
export function takeNodeSettings() {
  ofUser = JSON.parse(process.env[ASIDE] ?? '{}') as NodeJS.ProcessEnv;
  delete process.env[ASIDE];
}

/** What programs of the user get from the environment that Puffin was opened with. */
export const envOfUser = (): NodeJS.ProcessEnv => ({ ...process.env, ...ofUser });

/**
 * Node opens its debugger when it is started with that setting, and for every program that sends it a certain signal. Through it, such a
 * program could read what is in our memory and do all that we can do. With a listener of our own, Node leaves that signal alone.
 * It stays open only when it `isWanted`.
 */
export function noDebugger(isWanted = false) {
  process.on(processes.debugSignal, () => {});
  if (!isWanted) close();
}
