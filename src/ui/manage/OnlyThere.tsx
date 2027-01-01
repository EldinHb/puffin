import type { ReactNode } from 'react';
import { Icon } from '../components/Icon.tsx';

/** For what only the app on the computer of the engine can do. */
export const OnlyThere = ({ children }: { children: ReactNode }) => (
  <p className="onlythere">
    <Icon name="laptop_mac" />
    <span>{children}</span>
  </p>
);
