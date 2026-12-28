import type { Source } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { linkProps } from '../shell/links.ts';
import { canRead, nameOf, openSource } from '../plugins/git/github.ts';

/** Of these the repository is said, because there is more than one. */
export const isMixed = (all: Source[]) => new Set(all.map(({ repository }) => repository)).size > 1;

/** The issue or pull request that something is about. Its title is of someone else, so it is only text. */
export function SourceLink({ source, withRepository = false }: { source: Source; withRepository?: boolean }) {
  const link = linkProps(source.url);
  return (
    <button type="button" className="sourcelink" data-tip={`${nameOf(source)} in ${source.repository}`} {...link} onClick={(event) => (canRead() && !event.metaKey ? openSource(source) : link.onClick(event))}>
      <Icon name={source.kind === 'issue' ? 'adjust' : 'merge'} />
      <span>
        {nameOf(source)}
        {withRepository && ` in ${source.repository.split('/').at(-1)}`}: {source.title}
      </span>
    </button>
  );
}
