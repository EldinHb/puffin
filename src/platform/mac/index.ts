import type { EngineHalf, WindowHalf } from '../types.ts';
import { copies } from './copies.ts';
import { desktop } from './desktop.ts';
import { disk } from './disk.ts';
import { host } from './host.ts';
import { pictures } from './pictures.ts';
import { ports } from './ports.ts';
import { processes } from './processes.ts';
import { sandbox } from './sandbox.ts';
import { shell } from './shell.ts';

export const mac: EngineHalf & WindowHalf = { processes, ports, copies, sandbox, shell, disk, pictures, desktop, host };
