import { globSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { expect, test } from 'vitest';

// Which folder in src may import which other folder, and which packages. Every folder is listed here.
// "node" stands for everything built into Node.
const RULES: Record<string, { folders: string[]; packages: string[] }> = {
  protocol: { folders: [], packages: ['zod'] },
  platform: { folders: ['protocol'], packages: ['node'] },
  system: { folders: ['protocol', 'platform'], packages: ['node'] },
  'plugin-api': { folders: ['protocol'], packages: ['zod', 'react'] },
  plugins: { folders: ['protocol', 'platform', 'plugin-api'], packages: ['node', 'zod'] },
  engine: { folders: ['protocol', 'platform', 'system', 'plugin-api', 'plugins'], packages: ['node', 'zod'] },
  app: { folders: ['protocol', 'platform', 'system'], packages: ['node', 'electron'] },
  // The page for other devices: the interface, and what stands in for the app under it.
  web: { folders: ['protocol', 'ui'], packages: ['zod'] },
  ui: {
    folders: ['protocol', 'plugin-api', 'plugins'],
    packages: [
      'react', 'react-dom', 'react-markdown', 'qrcode-generator', '@material/material-color-utilities',
      '@codemirror/commands', '@codemirror/language', '@codemirror/language-data', '@codemirror/merge', '@codemirror/search', '@codemirror/state', '@codemirror/view', '@lezer/highlight',
    ],
  },
};

// The SDK of an agent stays inside its adapter, and a terminal inside its plugin, so that each can be replaced.
const TERMINAL = join('src', 'plugins', 'terminal', 'engine.ts');
const SCREEN = join('src', 'ui', 'plugins', 'terminal', 'screen.ts');
const ONLY_IN: Record<string, string> = {
  ws: join('src', 'engine', 'remote', 'door.ts'),
  '@anthropic-ai/claude-agent-sdk': join('src', 'engine', 'agents', 'claude.ts'),
  'node-pty': TERMINAL, '@xterm/headless': TERMINAL, '@xterm/addon-serialize': TERMINAL,
  '@xterm/xterm': SCREEN, '@xterm/addon-fit': SCREEN, '@xterm/addon-web-links': SCREEN, '@xterm/addon-webgl': SCREEN,
};

// What the look of the window is counted with. The app needs the same for the picture of a theme that an agent makes. These
// are only numbers and text: they know nothing of a page, and import nothing but the protocol, the colours and each other.
const PURE = ['colour.ts', 'shapes.ts', 'tokens.ts'].map((name) => join('src', 'ui', 'theme', name));

// `ObjC.import` is of a script for macOS, and gets a part of the system.
const IMPORT = /(?:(?<!['"])from\s*|(?<!ObjC\.)import\s*\(?\s*)(['"])([^'"\n]+)\1/g;

function forbiddenImports(file: string, source: string): string[] {
  const folder = file.split(sep)[1]!;
  const rule = RULES[folder];
  if (!rule) return [`src/${folder} has no rule in tests/imports.test.ts`];
  return [...source.matchAll(IMPORT)]
    .map((match) => match[2]!)
    .filter((target) => {
      if (target.startsWith('.')) {
        if (/\.(woff2|png)\?asset$/.test(target)) return false; // A font or a picture is no code.
        const path = relative('.', join(dirname(file), target));
        const [top, inside] = path.split(sep);
        if (PURE.includes(path) && folder === 'app') return false;
        if (PURE.includes(file)) return !PURE.includes(path) && inside !== 'protocol';
        // The window gets what a plugin says and offers, never what runs in the engine.
        if (folder === 'ui' && inside === 'plugins') return !target.endsWith('/contract.ts');
        return top !== 'src' || (inside !== folder && !rule.folders.includes(inside!));
      }
      const name = target.startsWith('@') ? target.split('/').slice(0, 2).join('/') : target.split('/')[0]!;
      const isNode = target.startsWith('node:') || builtinModules.includes(name);
      if (name in ONLY_IN) return file !== ONLY_IN[name];
      if (PURE.includes(file)) return name !== '@material/material-color-utilities';
      return !rule.packages.includes(isNode ? 'node' : name);
    })
    .map((target) => `${file} may not import ${target}`);
}

test('folders import only what they may', () => {
  const files = globSync('src/**/*.{ts,tsx}');
  expect(files.length).toBeGreaterThan(10);
  expect(files.flatMap((file) => forbiddenImports(file, readFileSync(file, 'utf8')))).toEqual([]);
});

test('the guard notices a forbidden import', () => {
  const ui = join('src', 'ui', 'App.tsx');
  expect(forbiddenImports(ui, `import { Store } from '../engine/store.ts';`)).toHaveLength(1);
  expect(forbiddenImports(ui, `import fs from 'fs';\nconst x = await import("electron");`)).toHaveLength(2);
  expect(forbiddenImports(ui, `import '../../tests/x.ts';`)).toHaveLength(1);
  expect(forbiddenImports(join('src', 'engine', 'chats.ts'), `import '@anthropic-ai/claude-agent-sdk';`)).toHaveLength(1);
  expect(forbiddenImports(join('src', 'extra', 'x.ts'), '')).toHaveLength(1);
  expect(forbiddenImports(join('src', 'app', 'main.ts'), `import icon from '../../design/logo/puffin-icon.png?asset';`)).toEqual([]);
  const app = join('src', 'app', 'panels', 'try.ts');
  expect(forbiddenImports(app, `import { coloursOf } from '../../ui/theme/colour.ts';`)).toEqual([]);
  expect(forbiddenImports(app, `import { coloursOf } from '../../ui/theme/theme.ts';`)).toHaveLength(1);
  expect(forbiddenImports(PURE[0]!, `import { engineState } from '../client.ts';\nimport { useState } from 'react';`)).toHaveLength(2);
  expect(forbiddenImports(ui, `import { useState } from 'react';\nimport { PRODUCT } from '../protocol/index.ts';`)).toEqual([]);
});
