import type { Face, ThemedBuilding, ThemeKit, ThemeWall } from './extras';

// What the themes' hooks (`Theme.extras`) and the parts of building types (parts.ts) both build with.

/** The longest street wall (else the longest back wall) at least `min` metres long. */
export function frontWall(b: ThemedBuilding, min: number, kind: ThemeWall['kind'] = 'street') {
  let best: ThemeWall | undefined;
  for (const w of b.walls)
    if (w.kind === kind && w.length >= min && (!best || w.length > best.length)) best = w;
  return best;
}

/** Storeys over the street storey, and the height of a storey's floor over the ground at `base`. */
export const floorY = (b: ThemedBuilding, s: number) =>
  b.base + b.low + b.layout!.streetH + s * b.layout!.pitch;

/** A porch on a street wall: a raised slab, two posts and a flat roof, `w` wide and `d` deep, its
 * middle `u` metres along the wall. */
const overhead: readonly Face[] = ['top', 'out', 'start', 'end'];
export function porch(
  b: ThemedBuilding,
  kit: ThemeKit,
  wall: ThemeWall,
  u: number,
  w: number,
  d: number,
  tone: number,
  roofTone: number,
) {
  const y = b.base + b.low;
  const c = kit.at(wall, u, d / 2);
  kit.box(c.x, y, c.y, wall.angle, { along: w, up: 0.4, across: d }, 0xb9b3a6, 0, overhead);
  const roofY = y + Math.min(2.7, b.layout!.streetH - 0.2);
  kit.box(c.x, roofY, c.y, wall.angle, { along: w + 0.3, up: 0.14, across: d + 0.2 }, roofTone, 0, [
    'top',
  ]);
  for (const side of [-1, 1]) {
    const p = kit.at(wall, u + (side * (w - 0.2)) / 2, d - 0.15);
    kit.box(
      p.x,
      y + 0.4,
      p.y,
      wall.angle,
      { along: 0.14, up: roofY - y - 0.4, across: 0.14 },
      tone,
    );
  }
}

/** A platform of a fire escape `w` wide and `d` deep with its floor at `y`, its middle `u` metres along
 * the wall: an iron floor, two rails and a post at each corner. */
export function platform(
  kit: ThemeKit,
  wall: ThemeWall,
  u: number,
  y: number,
  w: number,
  d: number,
  iron: number,
) {
  const slab = kit.at(wall, u, d / 2);
  kit.box(slab.x, y - 0.06, slab.y, wall.angle, { along: w, up: 0.06, across: d }, iron, 0, [
    'top',
  ]);
  const front = kit.at(wall, u, d - 0.02);
  kit.box(front.x, y + 0.95, front.y, wall.angle, { along: w, up: 0.04, across: 0.04 }, iron);
  kit.box(front.x, y + 0.4, front.y, wall.angle, { along: w, up: 0.03, across: 0.03 }, iron);
  for (const side of [-1, 1]) {
    const p = kit.at(wall, u + side * (w / 2 - 0.02), d - 0.02);
    kit.box(p.x, y, p.y, wall.angle, { along: 0.04, up: 0.95, across: 0.04 }, iron);
  }
}

/** A chimney stack inside a party wall, `length` along it by `thick`, from `foot` up to `high`; with `cap`
 * under a coping; near the camera a row of pots on it. `hash`: a number of its own for each pot. */
export function chimneyStack(
  b: ThemedBuilding,
  kit: ThemeKit,
  wall: ThemeWall,
  u: number,
  { length, thick, foot, high }: { length: number; thick: number; foot: number; high: number },
  colour: number,
  hash: (pot: number) => number,
  cap = true,
) {
  const inset = -(0.1 + thick / 2);
  const c = kit.at(wall, u, inset);
  kit.box(
    c.x,
    foot,
    c.y,
    wall.angle,
    { along: length, up: high - foot, across: thick },
    colour,
    0,
    ['top', 'out', 'in', 'start', 'end'],
  );
  if (cap)
    kit.box(
      c.x,
      high,
      c.y,
      wall.angle,
      { along: length + 0.1, up: 0.08, across: thick + 0.1 },
      0xbdb3a0,
    );
  if (!b.fine) return;
  const pots = Math.max(2, Math.floor(length / 0.34));
  for (let i = 0; i < pots; i++) {
    const p = kit.at(wall, u - length / 2 + (i + 0.5) * (length / pots), inset);
    kit.cylinder(p.x, high + 0.08, p.y, 0.1, 0.45 + 0.15 * hash(i), 0xb0633f);
  }
}
