// Part 3 of from-before.test.ts: see parts.ts.
import { asPart } from './parts.ts';

asPart(3);
await import('./from-before.test.ts');
