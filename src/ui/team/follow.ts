import { useMemo } from 'react';
import type { ClientState } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';

/**
 * Follows something small that is made from the state. A team writes many words a second, and what is
 * drawn from them mostly stays the same: this only gives another value when it really is one.
 */
export function useMade<T>(make: (state: ClientState) => T): T {
  const text = useEngine((state) => JSON.stringify(make(state)));
  return useMemo(() => JSON.parse(text) as T, [text]);
}
