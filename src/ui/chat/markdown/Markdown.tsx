import { memo, useMemo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { linkProps } from '../../shell/links.ts';
import { OpenHere } from '../../remote/OpenHere.tsx';
import { splitBlocks, settle } from './blocks.ts';
import { CodeBlock } from './CodeBlock.tsx';
import { extras } from './extras.ts';

/**
 * What an agent wrote. HTML in it stays visible as text and never becomes part of the page, and
 * pictures are not loaded, because that would tell a server that you read this.
 */
export const Markdown = memo(function Markdown({ text, isStreaming }: { text: string; isStreaming: boolean }) {
  const blocks = useMemo(() => splitBlocks(isStreaming ? settle(text) : text), [text, isStreaming]);
  return (
    <div className="md">
      {blocks.map((block, index) => (
        <Block key={index} text={block} />
      ))}
    </div>
  );
});

const Block = memo(function Block({ text }: { text: string }) {
  return (
    <div className="block">
      <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

const PLUGINS = [extras];

function Link({ href, children }: { href?: string | undefined; children?: ReactNode }) {
  const isOutside = /^(https?|mailto):/i.test(href ?? '');
  if (!href || !isOutside) return <span>{children}</span>;
  return (
    <>
      <a href={href} data-tip={href} {...linkProps(href)} draggable={false}>
        {children}
      </a>
      <OpenHere address={href} />
    </>
  );
}

const COMPONENTS: Components = {
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
  img: ({ src, alt }) => <Link href={typeof src === 'string' ? src : undefined}>{alt || 'Picture'}</Link>,
  pre: ({ children }) => children,
  code: ({ className, children }) => {
    const code = typeof children === 'string' ? children : '';
    const isBlock = className?.startsWith('language-') || code.endsWith('\n');
    return isBlock ? <CodeBlock code={code.replace(/\n$/, '')} language={className?.replace('language-', '') ?? ''} /> : <code>{children}</code>;
  },
  table: ({ children }) => (
    <div className="table">
      <table>{children}</table>
    </div>
  ),
};
