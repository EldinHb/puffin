import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Tailscale } from '../types.ts';

const APP = 'Applications/Tailscale.app/Contents/MacOS/Tailscale';

export const tailscale: Tailscale = {
  places: () => [join('/', APP), join(homedir(), APP)],
  env: { TAILSCALE_BE_CLI: '1' },
};
