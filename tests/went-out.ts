import { expect } from 'vitest';
import type { Done } from '../src/protocol/index.ts';
import type { TestClient } from './engine-client.ts';

/** What the record says that went out, the oldest first. */
export const doneOf = async (client: TestClient): Promise<Done[]> => (await client.ask('listDone', {})).all.reverse();
/** Such as "itself: push". None of it has a word of these. */
export async function wentOut(client: TestClient, ...words: string[]): Promise<string[]> {
  const all = await doneOf(client);
  for (const word of words) expect(JSON.stringify(all)).not.toContain(word);
  return all.map(({ by, what }) => `${by}: ${what}`);
}
