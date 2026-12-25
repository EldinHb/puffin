const partsOf = (path: string) => path.split('/').filter((part) => part && part !== '.');

/**
 * The one that a source map means with `file`. That can be the path from the top of a site, a disk or a package, so
 * one of the two has to end with the whole of the other. Only a name is not enough, unless that is all there is.
 */
export function matching<T extends { path: string }>(all: T[], file: string): T | null {
  const wanted = partsOf(file);
  if (!wanted.length || wanted.includes('..')) return null;
  const found = all.flatMap((one) => {
    const parts = partsOf(one.path);
    const shortest = Math.min(parts.length, wanted.length);
    const isSame = parts.slice(-shortest).join('/') === wanted.slice(-shortest).join('/');
    return isSame && (shortest > 1 || parts.length === wanted.length) ? [{ one, isWhole: parts.length === wanted.length, length: shortest }] : [];
  });
  const best = Math.max(...found.map(({ length }) => length));
  const whole = found.filter(({ isWhole }) => isWhole);
  const left = whole.length ? whole : found.filter(({ length }) => length === best);
  return left.length === 1 ? left[0]!.one : null;
}
