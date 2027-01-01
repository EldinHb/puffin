import type { Opener } from '../types.ts';

export const opener: Opener = {
  open(program, env) {
    const app = /^(\/.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(program)?.[1];
    return app === undefined ? null : ['/usr/bin/open', ['-g', ...Object.entries(env).flatMap(([name, value]) => ['--env', `${name}=${value}`]), '-a', app]];
  },
};
