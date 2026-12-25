import type { Place } from '../protocol/index.ts';

const WARNING = `export function frostWarning(garden: Garden, now: Date) {
  const today = now.toISOString().slice(0, 10);
  return garden.lows[today] < 2;
}
`;

/** Twenty thousand lines, to see that a large file is quick. */
const PLANTS = Array.from({ length: 20_000 }, (_, line) => `export const plant${line} = { row: ${line}, name: "Bean" };\n`).join('');

/** What is in each place, by path. Null is a file that is not text. The fakes of Files and Search use the same. */
export class FakeFiles {
  private readonly places = new Map<string, Map<string, string | null>>();

  in(place: Place): Map<string, string | null> {
    const key = JSON.stringify(place);
    let files = this.places.get(key);
    if (!files) {
      files = new Map<string, string | null>([
        ['README.md', '# Garden\n\nWarns for frost.\n'],
        ['package.json', '{\n  "name": "garden"\n}\n'],
        ['node_modules/date-fns/index.js', 'export {};\n'],
        ['public/icon.png', null],
        ['src/frost/warning.ts', place.kind === 'copy' ? WARNING.replace('now.toISOString().slice(0, 10)', 'dayIn(garden.timeZone, now)') : WARNING],
        ['src/frost/old-day.ts', 'export const today = () =>\n  new Date().toISOString();\n'],
        ['src/plants.ts', PLANTS],
      ]);
      if (place.kind === 'copy') files.set('src/frost/zones.ts', 'export const dayIn = (timeZone: string, now: Date) =>\n  new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);\n');
      this.places.set(key, files);
    }
    return files;
  }
}

export const isIgnored = (path: string) => path.startsWith('node_modules');
