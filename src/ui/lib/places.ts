interface Placed {
  id: string;
  name: string;
  folder: string;
}

/** For a folder that shares its name with another one: the part of the path above it that tells them apart. */
export function placeOf(project: Placed, all: Placed[]): string | null {
  const above = ({ folder }: Placed) => folder.split(/[\\/]/).filter(Boolean).slice(0, -1);
  const twins = all.filter(({ id, name }) => id !== project.id && name === project.name).map(above);
  if (!twins.length) return null;
  const own = above(project);
  for (let count = 1; count < own.length; count++) {
    const end = own.slice(-count).join('/');
    if (twins.every((twin) => twin.slice(-count).join('/') !== end)) return end;
  }
  return own.join('/');
}
