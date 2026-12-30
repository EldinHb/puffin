// Part 2 of setup-taken-back.test.ts: see parts.ts.
import { asPart } from './parts.ts';

asPart(2);
await import('./setup-taken-back.test.ts');
