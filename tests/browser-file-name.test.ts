import { expect, test } from 'vitest';
import { fileName } from '../src/app/browser/file-name.ts';

test('a file from the web gets a plain name, whatever the site says', () => {
  for (const [given, name] of [
    ['garden.zip', 'garden.zip'], ['Tuin é 花.tar.gz', 'Tuin é 花.tar.gz'], ['../../.ssh/authorized_keys', 'authorized_keys'], ['C:\\Windows\\x.exe', 'x.exe'],
    ['.zshrc', 'zshrc'], ['...', 'download'], ['', 'download'], ['a/', 'download'], ['invoice\u202Efdp.command', 'invoicefdp.command'], ['a\u0000b\u0007\n.txt', 'ab.txt'],
    ['\u200B.x.txt', 'x.txt'], ['a:b.txt', 'a b.txt'], ['x.txt\u00A0\u3000 .command', 'x.txt.command'], ['  a.txt. ', 'a.txt'], [`${'a'.repeat(300)}.pdf`, `${'a'.repeat(120)}.pdf`], [`x.${'b'.repeat(300)}`, `x.${'b'.repeat(118)}`],
  ] as const) expect([given, fileName(given)]).toEqual([given, name]);
});
