import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Changes when the engine or the protocol changes. An app that meets an engine from
// another build knows by this that the engine has to be replaced.
function engineBuild() {
  const hash = createHash('sha256');
  for (const file of globSync('src/{engine,plugin-api,platform,plugins,protocol,system}/**/*.ts').sort()) hash.update(file).update(readFileSync(file));
  return hash.digest('hex').slice(0, 12);
}

const define = { __BUILD__: JSON.stringify(engineBuild()) };

// Only in the built page: the development server needs inline scripts.
const contentPolicy = {
  name: 'content-policy',
  apply: 'build' as const,
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content:
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'",
      },
      injectTo: 'head-prepend' as const,
    },
  ],
};

export default defineConfig({
  main: {
    define,
    build: {
      // Its files import each other in a way that only a bundler understands.
      externalizeDeps: { exclude: ['@material/material-color-utilities'] },
      rollupOptions: { input: { app: 'src/app/main.ts', engine: 'src/engine/main.ts' } },
    },
  },
  preload: {
    define,
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { preload: 'src/app/preload.ts', panel: 'src/app/panels/preload.ts', kit: 'src/app/panels/kit/kit.ts' },
        // A sandboxed preload has to be one CommonJS file.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: 'src/ui',
    plugins: [react(), contentPolicy],
    build: { rollupOptions: { input: resolve('src/ui/index.html') } },
  },
});
