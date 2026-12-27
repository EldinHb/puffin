import type { RepliesTo as Reply } from '../../protocol/index.ts';

/** Above the words of the user: what they answer with them. */
export const RepliesTo = ({ to: { text } }: { to: Reply }) => (
  <blockquote className="repliesto" aria-label="Replies to">
    {text}
  </blockquote>
);
