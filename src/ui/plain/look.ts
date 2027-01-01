import { coloursOf } from '../theme/colour.ts';
import { tokensOf } from '../theme/tokens.ts';
import '../styles/base.css';
import './plain.css';

/** For a page without the interface: always Puffin's own look, light or dark as the system has it. */
export function plainLook() {
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    const root = document.documentElement;
    const { colours } = coloursOf(null, '#1c7c8c', dark.matches, matchMedia('(prefers-contrast: more)').matches);
    for (const [token, value] of Object.entries({ ...tokensOf(null), ...colours })) root.style.setProperty(`--${token}`, value);
  };
  apply();
  dark.addEventListener('change', apply);
}
