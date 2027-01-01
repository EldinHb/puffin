import { useMemo } from 'react';
import { modulesOf, QUIET } from './qr.ts';

/** Black on white in every theme: many readers cannot do without. */
export function Qr({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const modules = modulesOf(text);
    return { size: modules.length + 2 * QUIET, path: modules.flatMap((row, y) => row.map((isDark, x) => (isDark ? `M${x + QUIET} ${y + QUIET}h1v1h-1z` : ''))).join('') };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code with the link. The link and the code stand beside it as text." shapeRendering="crispEdges">
      <path d={path} />
    </svg>
  );
}
