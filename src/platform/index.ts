import { elsewhere } from './elsewhere.ts';
import { mac } from './mac/index.ts';

// The one place in Puffin that asks which system this is.

export const { processes, ports, copies, sandbox, shell, disk, desktop, host } = process.platform === 'darwin' ? mac : elsewhere;

export type { Batch, Listener, Reason, Rules, Start } from './types.ts';
