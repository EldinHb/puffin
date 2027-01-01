import { watch } from 'node:fs';
import { createServer } from 'vite';
import { expect, test } from 'vitest';
import { eventually } from './engine-client.ts';
import { accept, begin, git, project, write } from './worktree-client.ts';

test('a dev server and a file watcher in the project go on with the new files after an Accept', async () => {
  write('index.html', '<script type="module" src="/main.js"></script>\n');
  write('main.js', "import { word } from './word.js';\ndocument.title = word;\n");
  write('word.js', "export const word = 'old';\n");
  git('add', '.');
  git('commit', '-qm', 'page');
  const server = await createServer({ root: project, configFile: false, logLevel: 'silent', server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true } });
  const heard = new Set<string>();
  const watcher = watch(project, (_, name) => void heard.add(String(name)));
  try {
    const code = async (path: string) => (await server.transformRequest(path))?.code ?? '';
    expect([await code('/main.js'), await code('/word.js')].join()).toContain('old');
    const seen: string[] = [];
    server.watcher.on('all', (what, path) => void seen.push(`${what} ${path.slice(project.length + 1)}`));
    // macOS begins to tell a moment after it was asked to, and what changes before that is never heard of.
    // Each file can have a watcher of its own, so it is tried with the one that this is about.
    const before = await code('/word.js');
    let tries = 0;
    await eventually(() => {
      write('word.js', `export const word = 'trial ${tries++}';\n`);
      expect(heard).toContain('word.js');
      expect(seen).toContain('change word.js');
    });
    write('word.js', "export const word = 'old';\n");
    await eventually(async () => expect(await code('/word.js')).toBe(before));
    heard.clear();
    seen.length = 0;
    const begun = await begin(`echo "export const word = 'new';" > word.js; echo "export const more = 1;" > more.js`);
    expect(await accept(begun)).toMatchObject({ ok: true });
    await eventually(async () => {
      expect([await code('/word.js'), await code('/more.js')]).toEqual([expect.stringContaining('new'), expect.stringContaining('more')]);
      expect(seen).toContain('change word.js'); // Not as a file that went away and came back.
      expect(heard).toContain('word.js');
    });
    expect(await code('/main.js')).toContain('/word.js');
    expect(seen).not.toContain('unlink word.js');
  } finally {
    watcher.close();
    await server.close();
  }
});
