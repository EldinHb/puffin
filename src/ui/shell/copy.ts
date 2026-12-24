import { useEffect, useState } from 'react';
import { say, showSnack } from './state.ts';

/** Copies a text, and tells for a moment that it is copied. */
export function useCopy(text: string): [isCopied: boolean, copy: () => void] {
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
  return [isCopied, () => void copy()];
}
