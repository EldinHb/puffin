import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build, type InlineConfig, type Plugin } from 'vite';
import { KIT_COPIES } from './src/system/panel-kit.ts';

// Changes when the engine or the protocol changes. An app that meets an engine from
// another build knows by this that the engine has to be replaced.
function engineBuild() {
  const hash = createHash('sha256');
  // Also what the engine serves to panels on other devices.
  for (const file of globSync(['src/{engine,plugin-api,platform,plugins,protocol,system}/**/*.ts', 'src/app/panels/kit/*', 'src/web/panel.ts']).sort()) hash.update(file).update(readFileSync(file));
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

// The icons of a home screen, from the logo.
const icons: Plugin = {
  name: 'web-icons',
  generateBundle() {
    for (const [file, from] of [['icon.svg', 'puffin-icon.svg'], ['icon-180.png', 'puffin-web-180.png'], ['icon-192.png', 'puffin-web-192.png'], ['icon-512.png', 'puffin-web-512.png']] as const) {
      this.emitFile({ type: 'asset', fileName: file, source: readFileSync(resolve('design/logo', from)) });
    }
  },
};

// The kit of panels, beside the preloads: the app and the engine read it there.
const panelKit: Plugin = {
  name: 'panel-kit',
  buildStart() {
    for (const from of Object.values(KIT_COPIES)) this.addWatchFile(resolve(from));
  },
  generateBundle() {
    for (const [name, from] of Object.entries(KIT_COPIES)) this.emitFile({ type: 'asset', fileName: `kit/${name}`, source: readFileSync(resolve(from)) });
  },
};

// The page for other devices, into out/web, which the engine serves. Its policy about scripts comes with it as a header, so it has no inline ones.
const webClient = (isWatching: boolean): Plugin => {
  let isBegun = false;
  const config: InlineConfig = {
    configFile: false,
    logLevel: 'warn',
    root: resolve('src/web'),
    define,
    plugins: [react(), icons],
    build: {
      outDir: resolve('out/web'),
      emptyOutDir: true,
      modulePreload: { polyfill: false },
      // With `npm run dev` it is made again after each change. Load the page again to see it.
      watch: isWatching ? {} : null,
    },
  };
  return {
    name: 'web-client',
    async closeBundle() {
      if (isBegun) return;
      isBegun = true;
      await build(config);
    },
  };
};

export default defineConfig(({ command }) => ({
  main: {
    define,
    plugins: [webClient(command === 'serve')],
    build: {
      // Its files import each other in a way that only a bundler understands.
      externalizeDeps: { exclude: ['@material/material-color-utilities'] },
      rollupOptions: { input: { app: 'src/app/main.ts', engine: 'src/engine/main.ts' } },
    },
  },
  preload: {
    define,
    plugins: [panelKit],
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { preload: 'src/app/preload.ts', other: 'src/app/others/preload.ts', panel: 'src/app/panels/preload.ts', kit: 'src/app/panels/kit/kit.ts', far: 'src/web/panel.ts' },
        // A sandboxed preload has to be one CommonJS file.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: 'src/ui',
    plugins: [react(), contentPolicy],
    build: { rollupOptions: { input: { index: resolve('src/ui/index.html'), away: resolve('src/ui/away.html') } } },
  },
}));
