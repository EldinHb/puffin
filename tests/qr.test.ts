import jsQR from 'jsqr';
import { expect, test } from 'vitest';
import { modulesOf, QUIET } from '../src/ui/remote/qr.ts';

/** The code as a screen shows it: black on white, with the white around it. */
function picture(modules: boolean[][], scale: number) {
  const size = (modules.length + 2 * QUIET) * scale;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  modules.forEach((row, y) =>
    row.forEach((isDark, x) => {
      if (!isDark) return;
      for (let dy = 0; dy < scale; dy++) {
        const at = (((y + QUIET) * scale + dy) * size + (x + QUIET) * scale) * 4;
        for (let dx = 0; dx < scale; dx++) pixels.fill(0, at + dx * 4, at + dx * 4 + 3); // Not the fourth, which lets nothing through.
      }
    }),
  );
  return { pixels, size };
}

test('a reader gets the link back from the code', () => {
  for (const link of ['http://127.0.0.1:50123/#pair=7KQ4M-X2R9T', `https://${'a-long-name'.repeat(5)}.some-tailnet-name.ts.net:8463/#pair=7KQ4M-X2R9T`]) {
    const { pixels, size } = picture(modulesOf(link), 4);
    expect(jsQR(pixels, size, size)?.data).toBe(link);
  }
});
