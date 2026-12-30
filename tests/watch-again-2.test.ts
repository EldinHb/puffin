// Part 2 of watch-again.test.ts: see parts.ts.
import { asPart } from './parts.ts';

asPart(2);
await import('./watch-again.test.ts');
