import { elsewhere } from './elsewhere.ts';
import { mac } from './mac/index.ts';

// The one place in Puffin that asks which system this is.

export const { processes, ports, copies, sandbox, shell, disk, pictures, tailscale, opener, desktop, host } = process.platform === 'darwin' ? mac : elsewhere;

export type { Batch, FileId, Listed, Listener, Process, Reason, Rules, Start } from './types.ts';
