// Part 2 of watch-own-work.test.ts: see parts.ts.
import { asPart } from './parts.ts';

asPart(2);
await import('./watch-own-work.test.ts');
