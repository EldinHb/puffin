/**
 * Runs in the process of a plugin before anything of it does, as plain JavaScript. It gives the plugin its own files
 * from memory, a few harmless modules of Node, and `puffin`. The sandbox around it is what keeps it in; this keeps
 * away what tells about the user, such as their name, which the sandbox cannot hide from a program.
 */
export const INSIDE = String.raw`(() => {
  'use strict';
  const { registerHooks } = require('node:module');
  const { runInNewContext } = require('node:vm');
  const { Worker } = require('node:worker_threads');
  const { stdin, stdout, exit, nextTick } = process;
  const on = process.on.bind(process);
  const write = stdout.write.bind(stdout);
  const { stringify, parse } = JSON;
  const say = (message) => void write(stringify(message) + '\n');
  const wordsOf = (error) => String(error?.message ?? error).slice(0, 300);
  const NODE = new Set(['assert', 'buffer', 'crypto', 'events', 'path', 'path/posix', 'querystring', 'stream', 'stream/promises', 'string_decoder', 'timers', 'timers/promises', 'url', 'util', 'zlib']);
  // What it finds without an import: JavaScript itself, and this. Node also puts all of its modules there, such as os.
  const GLOBAL = new Set([
    ...runInNewContext('Object.getOwnPropertyNames(globalThis)'), 'global', 'process', 'console', 'puffin', 'Buffer', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'atob', 'btoa', 'crypto', 'structuredClone',
    'queueMicrotask', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'AbortController', 'AbortSignal', 'Event', 'EventTarget', 'DOMException',
  ]);
  const clear = () => {
    for (const name of Object.getOwnPropertyNames(globalThis)) if (!GLOBAL.has(name)) delete globalThis[name];
  };
  // When the engine is gone, this process ends. Code in an endless loop keeps this thread from seeing that, so another one looks.
  const watcher = new Worker("setInterval(() => process.ppid === 1 && process.kill(process.pid, 'SIGKILL'), 1000)", { eval: true, env: {}, resourceLimits: { maxOldGenerationSizeMb: 8 } });
  const isWatched = new Promise((resolve) => watcher.once('online', resolve));
  watcher.unref();
  const OWN = 'puffin:///';
  let files = {};

  registerHooks({
    resolve(name, { parentURL, importAttributes }) {
      const bare = name.replace(/^node:/, '');
      if (NODE.has(bare)) return { url: 'node:' + bare, format: 'builtin', shortCircuit: true };
      if (!/^(\.\.?\/|puffin:\/\/\/)/.test(name)) throw new Error('There is no module “' + name + '” for a plugin. Libraries have to be in its folder.');
      const url = new URL(name, parentURL).href;
      if (!Object.hasOwn(files, decodeURIComponent(url.slice(OWN.length)))) throw new Error('There is no file “' + name + '” in the folder of this plugin.');
      return { url, format: /\.json$/.test(url) ? 'json' : 'module', importAttributes, shortCircuit: true };
    },
    load(url, context, next) {
      if (!url.startsWith(OWN)) return next(url, context);
      return { format: /\.json$/.test(url) ? 'json' : 'module', source: files[decodeURIComponent(url.slice(OWN.length))], shortCircuit: true };
    },
  });

  const waiting = new Map();
  const followed = new Map();
  const own = new Map();
  let count = 0;
  const puffin = Object.freeze({
    call: (plugin, name, params = {}) => new Promise((resolve) => {
      const id = ++count;
      const question = stringify({ id, call: [String(plugin), String(name), params] });
      waiting.set(id, resolve);
      write(question + '\n');
    }),
    watch: (plugin, topic, params, onValue, onEnd = () => {}) => {
      const id = ++count;
      const question = stringify({ id, watch: [String(plugin), String(topic), params ?? {}] });
      followed.set(id, { onValue, onEnd });
      write(question + '\n');
      return () => {
        if (followed.delete(id)) say({ unwatch: id });
      };
    },
    on: (name, work) => {
      if (typeof work !== 'function') throw new Error('puffin.on needs a function.');
      own.set(String(name), work);
    },
  });

  // A program can ask the system who the user is and what their computer is called. No sandbox of macOS takes that away.
  // So all ways to ask are taken away, also from the real process, in case a plugin gets hold of that. Its argv0 cannot be
  // changed. Every object of Node passes through emit, that one too, so nobody can put something else there.
  const { EventEmitter } = require('node:events');
  Object.defineProperty(EventEmitter.prototype, 'emit', { writable: false, configurable: false });
  const real = process;
  const { node } = real.versions;
  for (const name of Object.keys(real.env)) delete real.env[name];
  for (const name of ['getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', 'report', 'mainModule']) Reflect.deleteProperty(real, name);
  for (const name of ['execPath', 'argv', 'execArgv', '_eval', 'title']) Object.defineProperty(real, name, { value: '' });
  clear();
  globalThis.process = Object.freeze({ env: Object.freeze({}), platform: 'darwin', versions: Object.freeze({ node }), nextTick });
  const quiet = () => {};
  globalThis.console = Object.freeze({ log: quiet, info: quiet, debug: quiet, warn: quiet, error: quiet, trace: quiet });
  globalThis.puffin = puffin;

  on('uncaughtException', (error) => {
    say({ fault: wordsOf(error) });
    exit(1);
  });

  const hear = {
    files: async (message) => {
      files = message.files;
      await isWatched;
      clear();
      import(OWN + message.main).then(() => say({ ready: true }));
    },
    to: ({ to, reply }) => {
      const resolve = waiting.get(to);
      waiting.delete(to);
      resolve?.(reply);
    },
    value: ({ value, is }) => followed.get(value)?.onValue(is),
    over: ({ over, problem }) => {
      const one = followed.get(over);
      followed.delete(over);
      one?.onEnd(problem);
    },
    do: async ({ do: id, name, params }) => {
      try {
        const work = own.get(name);
        if (!work) throw new Error('It does not know “' + name + '”.');
        say({ done: id, value: (await work(params)) ?? null });
      } catch (error) {
        say({ done: id, problem: wordsOf(error) });
      }
    },
  };
  let rest = '';
  stdin.setEncoding('utf8');
  stdin.on('data', (text) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const message = parse(line);
      const kind = Object.keys(hear).find((one) => Object.hasOwn(message, one));
      void hear[kind](message);
    }
  });
  stdin.on('end', () => exit(0));
})();`;
