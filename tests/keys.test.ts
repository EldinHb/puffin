import { expect, test } from 'vitest';
import { isSecret, withoutKeys } from '../src/protocol/index.ts';

test('what looks like a key or a password goes, and the words around it stay', () => {
  const all: Record<string, string> = {
    'GET /list?q=roses&access_token=abc123&page=2': 'GET /list?q=roses&access_token=(hidden)&page=2',
    '{"name":"rose","password":"a\\"b","beds":2}': '{"name":"rose","password":"(hidden)","beds":2}',
    '{"body":"{\\"token\\":\\"abc\\",\\"beds\\":2}"}': '{"body":"{\\"token\\":\\"(hidden)\\",\\"beds\\":2}"}',
    'Authorization: Bearer abcdefgh.ijkl': 'Authorization: Bearer (hidden)',
    'https://ada:secret1@example.com/x': 'https://(hidden)@example.com/x',
    '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY----- done': '(hidden) done',
    [`at ghp_${'a'.repeat(36)} end`]: 'at (hidden) end',
    'The author wrote 3 tokens of thanks': 'The author wrote 3 tokens of thanks',
    'const authors = 2; key = "beds"': 'const authors = 2; key = "beds"',
  };
  for (const [text, left] of Object.entries(all)) expect(withoutKeys(text)).toBe(left);
  for (const name of ['Cookie', 'Set-Cookie', 'authorization', 'Proxy-Authorization', 'x-api-key', 'X-Amz-Signature', 'x-csrf-token']) expect([name, isSecret(name)]).toEqual([name, true]);
  for (const name of ['content-type', 'author', 'etag', 'x-beds']) expect([name, isSecret(name)]).toEqual([name, false]);
});

test('a text that a page made for it does not hold it up', () => {
  const size = 200_000;
  const parts = ['a', 'token', 'token=', '"token":"', '\\"token\\":\\"', 'auth-', '-----BEGIN PRIVATE KEY-----', '://a', '://a:', 'eyJaaaaaaaaaaa.', 'Bearer ', '"', "token:'\\", '.-', 'secret ', 'AKIA', 'session', ' '];
  for (const part of parts) {
    const began = performance.now();
    withoutKeys(part.repeat(size / part.length));
    expect([part, performance.now() - began < 1500]).toEqual([part, true]);
  }
});
