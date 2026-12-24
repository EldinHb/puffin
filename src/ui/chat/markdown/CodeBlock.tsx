import { memo, useEffect, useMemo, useState } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { say, showSnack } from '../../shell/state.ts';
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
      <CopyButton text={code} />
    </div>
  );
});

function CopyButton({ text }: { text: string }) {
  const [isCopied, setCopied] = useState(false);

  useEffect(() => {
    if (!isCopied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [isCopied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      say('Copied');
    } catch {
      showSnack('This could not be copied. Select the text and copy it yourself.');
    }
  };

  return (
    <button type="button" className="icon" aria-label="Copy this code" data-tip="Copy" onClick={() => void copy()}>
      <Icon name={isCopied ? 'check' : 'content_copy'} />
    </button>
  );
}
