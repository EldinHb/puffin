// Part 3 of watch-again.test.ts: see parts.ts.
import { asPart } from './parts.ts';

asPart(3);
await import('./watch-again.test.ts');
