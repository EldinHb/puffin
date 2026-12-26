import 'react';

declare module 'react' {
  interface CSSProperties {
    /** Our own variables, such as how deep something is in a tree. */
    [name: `--${string}`]: string | number;
  }
}
