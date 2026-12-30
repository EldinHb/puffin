// Part 3 of setup-taken-back.test.ts: see parts.ts.
import { asPart } from './parts.ts';

asPart(3);
await import('./setup-taken-back.test.ts');
