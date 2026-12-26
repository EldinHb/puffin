import { memo, useMemo } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { BlockButtons } from '../../plugins/outside/BlockButtons.tsx';
import { useCopy } from '../../shell/copy.ts';
import { highlight } from './highlight.ts';

export const CodeBlock = memo(function CodeBlock({ code, language }: { code: string; language: string }) {
  const pieces = useMemo(() => highlight(code, language), [code, language]);
  return (
    <div className="code">
      <pre>
        <code>
          {pieces.map(({ text, kind }, index) =>
            kind ? (
              <span key={index} className={`c-${kind}`}>
                {text}
              </span>
            ) : (
              text
            ),
          )}
        </code>
      </pre>
      <div className="tools">
        <CopyButton text={code} />
        <BlockButtons code={code} language={language} />
      </div>
    </div>
  );
});

function CopyButton({ text }: { text: string }) {
  const [isCopied, copy] = useCopy(text);
  return (
    <button type="button" className="icon" aria-label="Copy this code" data-tip="Copy" onClick={copy}>
      <Icon name={isCopied ? 'check' : 'content_copy'} />
    </button>
  );
}
