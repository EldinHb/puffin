import type { Source } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { canRead, nameOf, openSource } from '../plugins/git/github.ts';

/** The issue or pull request that something is about. Its title is of someone else, so it is only text. */
export function SourceLink({ source }: { source: Source }) {
  const open = () => (canRead() ? openSource(source) : void window.puffin.openLink(source.url));
  return (
    <button type="button" className="sourcelink" data-tip={`${nameOf(source)} in ${source.repository}`} onClick={open}>
      <Icon name={source.kind === 'issue' ? 'adjust' : 'merge'} />
      <span>
        {nameOf(source)}: {source.title}
      </span>
    </button>
  );
}
