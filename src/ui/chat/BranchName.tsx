const END = 9;

/** Cut in the middle where there is no room, because the end tells branches apart. The tip has all of it. */
export const BranchName = ({ name, hasTip = true }: { name: string; /** Only shown when the name is cut. */ hasTip?: boolean }) => (
  <span className="mid" data-tip={hasTip ? name : undefined} data-tip-if-cut={hasTip || undefined}>
    <span>{name.slice(0, -END)}</span>
    <span>{name.slice(-END)}</span>
  </span>
);
