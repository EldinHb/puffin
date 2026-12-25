import { lookup } from 'node:dns/promises';
import { appendFileSync, readFileSync } from 'node:fs';
import type { Reach } from '../../protocol/index.ts';
import type { LookUp } from './door.ts';

/**
 * For a hidden test run from the source, and never for a user: plays the internet with servers on this
 * computer. The file names hosts and how far they are, such as `{ "outside.test": "internet" }`. It is
 * read each time, so that a test can let a name move. Beside it comes a list of the names that were looked up.
 */
export const testNames = (file: string | undefined): LookUp | undefined =>
  file
    ? async (host) => {
        appendFileSync(`${file}.looked`, `${host}\n`);
        const reach = (JSON.parse(readFileSync(file, 'utf8')) as Record<string, Reach>)[host];
        return reach ? [{ address: '127.0.0.1', reach }] : lookup(host, { all: true, verbatim: true });
      }
    : undefined;
