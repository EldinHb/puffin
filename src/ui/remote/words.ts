import { theMac } from '../lib/here.ts';

/** What the user says yes to when they add a device. */
export const canAll = () => `A device that you add can do everything that you can do here: read your code, run commands and agents on ${theMac()}, and change your safeguards.`;
