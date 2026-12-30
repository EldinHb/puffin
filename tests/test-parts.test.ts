import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// A part without its file would be left out, and nothing else would say so.

const source = (name: string) => readFileSync(join(import.meta.dirname, name), 'utf8');

test('every part of a test file has a file that runs it, and no file runs another part than its name says', () => {
  const names = readdirSync(import.meta.dirname).filter((name) => name.endsWith('.test.ts'));
  const wrappers = names.filter((name) => /^asPart\(/m.test(source(name)));
  const expected = names.flatMap((name) => {
    const of = Number(/^const \{[^}]*\} = inParts\((\d+)\);/m.exec(source(name))?.[1] ?? 1);
    return Array.from({ length: of - 1 }, (_, index) => ({ file: name.replace('.test.ts', `-${index + 2}.test.ts`), of: name, part: index + 2 }));
  });
  expect(wrappers.sort()).toEqual(expected.map(({ file }) => file).sort());
  for (const { file, of, part } of expected) {
    expect(existsSync(join(import.meta.dirname, file)), file).toBe(true);
    expect(source(file), file).toContain(`asPart(${part});\nawait import('./${of}');`);
  }
});
