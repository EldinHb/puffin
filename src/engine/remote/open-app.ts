import { execFile } from 'node:child_process';
import { opener } from '../../platform/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import { logFault } from '../log.ts';

/** In milliseconds. The system answers as soon as the app begins to start. */
const LONGEST = 20_000;

/** What opens the app that this engine came with. Undefined when it runs from the source, where the program is a bare Electron. */
export function openerOf(script: string, program: string, home: string | undefined): (() => Promise<void>) | undefined {
  const start = /\.asar[\\/]/.test(script) ? opener.open(program, home === undefined ? {} : { PUFFIN_HOME: home }) : null;
  return start
    ? () =>
        new Promise((resolve, reject) => {
          execFile(...start, { timeout: LONGEST }, (error) => {
            if (!error) return resolve();
            logFault('opening the app for another device', error);
            reject(new ProblemError('command-failed', 'Puffin did not open on that computer.', 'Open it there yourself.'));
          });
        })
    : undefined;
}
