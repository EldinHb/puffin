import { expect, test } from 'vitest';
import { exactPieces } from '../../src/ui/chat/exact.ts';

const shown = (text: string) => exactPieces(text).map((piece) => (piece.isHidden ? `[${piece.text}]` : piece.text)).join('');

test('characters that hide or turn text around are written out', () => {
  expect(shown('rm \u202Egpj.exe')).toBe('rm [⟨U+202E⟩]gpj.exe');
  expect(shown('a\u200Bb\uFEFFc\u00ADd\u2066e\u061Cf')).toBe('a[⟨U+200B⟩]b[⟨U+FEFF⟩]c[⟨U+00AD⟩]d[⟨U+2066⟩]e[⟨U+061C⟩]f');
  expect(shown('echo ok\rrm -rf ~\u001B[2K')).toBe('echo ok[⟨U+000D⟩]rm -rf ~[⟨U+001B⟩][2K');
  expect(shown('a\u00A0b\u3000c\u2028d\u3164e\u2800f\u{E0041}g')).toBe('a[⟨U+00A0⟩]b[⟨U+3000⟩]c[⟨U+2028⟩]d[⟨U+3164⟩]e[⟨U+2800⟩]f[⟨U+E0041⟩]g');
  expect(shown('open report⟨U+202E⟩fdp.sh')).toBe('open report[⟨U+202E⟩]fdp.sh'); // The engine wrote it out.
});

test('ordinary text of any language stays as it is', () => {
  for (const text of ['git commit -m "één, 日本語, שלום"\n\tline 2', '']) expect(shown(text)).toBe(text);
});
