// Part 2 of from-before.test.ts: see parts.ts.
import { asPart } from './parts.ts';

asPart(2);
await import('./from-before.test.ts');
