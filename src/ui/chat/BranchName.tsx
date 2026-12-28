import { visible } from '../../protocol/index.ts';

const END = 9;

/** Cut in the middle where there is no room, because the end tells branches apart. The tip has all of it. */
export const BranchName = ({ name, hasTip = true }: { name: string; /** Only shown when the name is cut. */ hasTip?: boolean }) => {
  const shown = visible(name);
  return (
    <span className="mid" data-tip={hasTip ? shown : undefined} data-tip-if-cut={hasTip || undefined}>
      <span>{shown.slice(0, -END)}</span>
      <span>{shown.slice(-END)}</span>
    </span>
  );
};
