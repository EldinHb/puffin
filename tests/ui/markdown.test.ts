import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { expect, test } from 'vitest';
import { LONG_REPLY } from '../../src/engine/agents/fake.ts';
import { settle, splitBlocks } from '../../src/ui/chat/markdown/blocks.ts';
import { extras } from '../../src/ui/chat/markdown/extras.ts';
import { highlight } from '../../src/ui/chat/markdown/highlight.ts';

const draw = (text: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [extras], children: text }));
const plain = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

test('blocks end at blank lines, but not inside code or lists', () => {
  expect(splitBlocks('a\n\nb')).toEqual(['a', 'b']);
  expect(splitBlocks('```\na\n\nb\n```\n\nc')).toEqual(['```\na\n\nb\n```', 'c']);
  expect(splitBlocks('1. a\n\n   more\n\n2. b\n\nc')).toEqual(['1. a\n\n   more\n\n2. b', 'c']);
  expect(splitBlocks('````\n```\n\nx\n````\n\ny')).toHaveLength(2);
  expect(splitBlocks('see [a]\n\n[a]: http://x.y')).toHaveLength(1);
});

test('drawing in blocks gives the same page as drawing at once', () => {
  const inBlocks = splitBlocks(LONG_REPLY).map(draw).join('\n');
  expect(inBlocks).toBe(draw(LONG_REPLY));
});

test('text that is still written never shows marks that vanish again', () => {
  const half = (text: string) => settle(text);
  expect(half('some **bo')).toBe('some **bo**');
  expect(half('some **bold*')).toBe('some **bold**');
  expect(half('run `npm te')).toBe('run `npm te`');
  expect(half('see [the docs](https://ex')).toBe('see the docs');
  expect(half('text\n-')).toBe('text');
  expect(half('text\n---')).toBe('text');
  expect(half('| Zone | Day |')).toBe('');
  expect(half('```ts\nlet a;\n``')).toBe('```ts\nlet a;');
});

test('while a reply grows, the words on the page only grow', () => {
  const text = `${LONG_REPLY}\n\nThen *this*, ~~that~~ and [one](https://a.b) more \`x|y\`.\n\n1. first\n2. second\n\n> quote\n\n\`\`\`sh\nls | wc\n\`\`\`\nend`;
  let before = '';
  let shrunk = 0;
  for (let length = 1; length <= text.length; length += 3) {
    const now = plain(splitBlocks(settle(text.slice(0, length))).map(draw).join(' '));
    // A few letters may still be taken back, never a line.
    if (now.length < before.length - 4) shrunk++;
    before = now;
  }
  expect(shrunk).toBe(0);
});

test('tables, tasks, strikethrough and bare addresses', () => {
  const table = draw('Look:\n| Zone | `a|b` | N |\n| :-- | --- | --: |\n| *Paris* | x \\| y | 1 |\n| Tokyo |');
  expect(table).toContain('<p>Look:</p>');
  expect(table).toContain('<th style="text-align:left">Zone</th>');
  expect(table).toContain('<code>a|b</code>');
  expect(table).toContain('<em>Paris</em>');
  expect(table).toContain('x | y');
  expect(table.match(/<td/g)).toHaveLength(6);
  expect(draw('a | b\nis not a table')).not.toContain('<table');
  expect(draw('- [x] done\n- [ ] open')).toMatch(/checked="".*done[\s\S]*open/);
  expect(draw('~~old~~ new')).toContain('<del>old</del> new');
  expect(draw('See https://example.com/a_b(c). Then')).toContain('href="https://example.com/a_b(c"');
  expect(draw('[https://a.b](https://c.d)').match(/<a /g)).toHaveLength(1);
});

test('HTML stays text, and dangerous links lose their address', () => {
  const html = draw('<img src=x onerror=alert(1)> <script>alert(1)</script>\n\n<div onclick="x">hi</div>\n\n[go](javascript:alert(1))');
  expect(html).not.toMatch(/<(img|script|div)/);
  expect(html).toContain('&lt;script&gt;');
  expect(html).not.toContain('href="javascript');
});

test('colours in code never change the code', () => {
  const samples: [string, string][] = [
    ['ts', 'const a = "x // y"; // note\nreturn `b ${1}` + call(2);'], ['py', 'def f(x):  # note\n  return "a"'], ['sh', 'npm test -- --watch # go'],
    ['json', '{ "a": [1, true, "b"] }'], ['yaml', 'on: push\njobs:\n  - a: "b" # c'], ['html', '<a href="x">y</a><!-- z -->'],
    ['css', 'a { color: #fff; margin: 0 4px; }'], ['sql', "SELECT * FROM t WHERE a = 'b' -- c"], ['diff', '--- a\n+++ b\n-x\n+y\n z'], ['unknown', 'x'], ['go', 'func main() {}'],
  ];
  for (const [language, code] of samples) expect(highlight(code, language).map((piece) => piece.text).join('')).toBe(code);
  const kinds = Object.fromEntries(highlight('const a = "x // y"; // note', 'ts').map(({ text, kind }) => [text, kind]));
  expect(kinds).toMatchObject({ const: 'key', '"x // y"': 'str', '// note': 'dim' });
  expect(highlight('/'.repeat(20_000) + '"'.repeat(20_000), 'ts').length).toBeGreaterThan(0);
});
