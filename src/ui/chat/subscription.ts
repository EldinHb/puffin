import type { Agent } from '../../protocol/index.ts';
import { moment } from '../lib/text.ts';

/** What is used of a subscription, in words. A limit that started again since it was read says nothing any more. */
export const usesOf = (subscription: Agent['subscription']) =>
  (subscription?.windows ?? [])
    .filter(({ resetsAt }) => resetsAt === null || resetsAt > Date.now())
    .map(({ name, usedPercent, resetsAt }) => {
      const percent = Math.min(100, Math.max(0, Math.round(usedPercent)));
      return { percent, text: `${name}: ${percent}% used${resetsAt === null ? '' : `, starts again ${moment(resetsAt)}`}` };
    });
