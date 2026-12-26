import { useEffect, useState } from 'react';
import { say, showSnack } from './state.ts';

/** Whether it worked. When not, the user hears it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    say('Copied');
    return true;
  } catch {
    showSnack('This could not be copied. Select the text and copy it yourself.');
    return false;
  }
}

/** Copies a text, and tells for a moment that it is copied. */
export function useCopy(text: string): [isCopied: boolean, copy: () => void] {
  const [isCopied, setCopied] = useState(false);

  useEffect(() => {
    if (!isCopied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [isCopied]);

  const copy = async () => {
    if (await copyText(text)) setCopied(true);
  };
  return [isCopied, () => void copy()];
}
