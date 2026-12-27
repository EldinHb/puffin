// Loaded by unsent.spec.ts into the app, which gives it to the engine. While the file that PUFFIN_SLOW names is there, looking at a file takes seconds.
const { existsSync } = require('node:fs');
const files = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');
const process = require('node:process');
const { setTimeout: sleep } = require('node:timers/promises');

const { stat } = files;
files.stat = async (path, ...rest) => {
  if (String(path).endsWith('.png') && existsSync(process.env.PUFFIN_SLOW)) await sleep(3000);
  return stat(path, ...rest);
};
syncBuiltinESMExports();
