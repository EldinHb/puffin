// Outlines for the marks of agents. All have the same number of points, so one can melt into the next.

const POINTS = 72;

/** The distance to the middle, for an angle. 1 touches the edge of the box. */
type Outline = (angle: number) => number;

export const wave =
  (bumps: number, depth: number, turn = 0): Outline =>
  (angle) =>
    1 - depth + depth * Math.cos(bumps * angle + turn);

export const square: Outline = (angle) => 0.82 / Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle)));

export const corners =
  (count: number, turn = 0): Outline =>
  (angle) => {
    const part = (2 * Math.PI) / count;
    const within = ((((angle + turn) % part) + part) % part) - part / 2;
    return Math.cos(Math.PI / count) / Math.cos(within);
  };

export function polygon(outline: Outline): string {
  const points = Array.from({ length: POINTS }, (_, index) => {
    const angle = (index / POINTS) * 2 * Math.PI;
    const radius = Math.min(outline(angle), 1.42) * 50;
    return `${(50 + radius * Math.cos(angle)).toFixed(1)}% ${(50 + radius * Math.sin(angle)).toFixed(1)}%`;
  });
  return `polygon(${points.join()})`;
}
