import type { Vec2 } from '../geo/vec2';
import { mix32 } from '../render/lighting';
import { overWater } from '../render/style';
import type { Tree } from '../render/vegetation';
import type { City } from '../schema';
import type { Terrain } from './terrain';

// Wooded banks on terrain: ground too steep to build on (a gorge's walls, a ravine, a bluff) is
// in a temperate town nearly always grown over with trees, though the map rarely says so. Where
// the ground turns steeper than about 22 degrees it starts to green (`slopeCover`, the terrain
// ground's tint in context.ts), and from 30 degrees it is wood. Flat cities have no slope, so
// none of this applies to them.

const slopeFromRad = (22 * Math.PI) / 180;
const slopeWoodRad = (30 * Math.PI) / 180;

/** How far ground whose upward normal is `ny` (its slope's cosine) has turned to wooded bank,
 * 0 below 22 degrees to 1 from 30, smoothly between. */
export function slopeCover(ny: number) {
  const a = Math.cos(slopeFromRad),
    b = Math.cos(slopeWoodRad);
  const t = Math.min(1, Math.max(0, (a - ny) / (a - b)));
  return t * t * (3 - 2 * t);
}

type Features = NonNullable<City['context']>['features'];

/** Land use that is paved or kept open whatever its slope, with what lies over the water
 * (`overWater`: beaches, sand, shingle, dunes and mud by their land cover). */
const kept = new Set([
  'commercial',
  'retail',
  'industrial',
  'railway',
  'construction',
  'pier',
  'apron',
]);

/** Trees on the terrain's steep ground: a jittered grid of `stepM`, each spot kept by its slope's
 * `slopeCover`, seeded by its position so a rebuild keeps every tree. `clear(p, r)` keeps crowns
 * off roads, paths, buildings, water, parking, pitches and track beds; hard land use and the
 * crowns of `existing` trees (a mapped wood's own) keep theirs too. At most `budget`. No grid, no
 * trees. */
export function slopeTrees(
  terrain: Pick<Terrain, 'grid' | 'groundAt'>,
  features: Features,
  clear: (p: Vec2, radius: number) => boolean,
  existing: readonly Tree[],
  budget: number,
  stepM = 7,
): Tree[] {
  const grid = terrain.grid;
  if (!grid) return [];
  const cell = 8;
  const taken = new Set<string>();
  for (const t of existing)
    taken.add(`${Math.floor(t.pos.x / cell)},${Math.floor(t.pos.y / cell)}`);
  const hard = features.flatMap((f) =>
    f.kind === 'area' &&
    f.class === 'landuse' &&
    (kept.has(f.sub ?? '') || overWater(f)) &&
    f.rings[0]
      ? [f.rings]
      : [],
  );
  const boxes = hard.map((rings) => {
    const xs = rings[0]!.map((p) => p.x),
      ys = rings[0]!.map((p) => p.y);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
  });
  const inHard = (p: Vec2) =>
    hard.some(
      (rings, i) =>
        p.x >= boxes[i]![0] &&
        p.y >= boxes[i]![1] &&
        p.x <= boxes[i]![2] &&
        p.y <= boxes[i]![3] &&
        inside(rings[0]!, p) &&
        !rings.slice(1).some((r) => inside(r, p)),
    );
  const d = grid.cellM / 2;
  const trees: Tree[] = [];
  const x0 = grid.originM.x,
    y0 = grid.originM.y,
    x1 = x0 + (grid.cols - 1) * grid.cellM,
    y1 = y0 + (grid.rows - 1) * grid.cellM;
  for (let gx = Math.ceil(x0 / stepM) * stepM; gx < x1 && trees.length < budget; gx += stepM)
    for (let gy = Math.ceil(y0 / stepM) * stepM; gy < y1 && trees.length < budget; gy += stepM) {
      let h = mix32((Math.imul(gx | 0, 0x27d4eb2f) ^ Math.imul(gy | 0, 0x165667b1)) >>> 0);
      const u = () => (h = mix32(h + 0x6d2b79f5)) / 4294967296;
      const p = { x: gx + (0.1 + 0.8 * u()) * stepM, y: gy + (0.1 + 0.8 * u()) * stepM };
      const sx = (terrain.groundAt(p.x + d, p.y) - terrain.groundAt(p.x - d, p.y)) / (2 * d),
        sy = (terrain.groundAt(p.x, p.y + d) - terrain.groundAt(p.x, p.y - d)) / (2 * d);
      const cover = slopeCover(1 / Math.hypot(sx, sy, 1));
      if (cover === 0 || u() >= cover) continue;
      const key = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
      if (taken.has(key)) continue;
      const crownM = 4 + 3 * u();
      if (inHard(p) || !clear(p, crownM / 2)) continue;
      taken.add(key);
      trees.push({
        pos: p,
        heightM: 9 + 8 * u(),
        crownM,
        leafType: u() < 0.2 ? 'needleleaved' : 'broadleaved',
        source: 'wood',
      });
    }
  return trees;
}

function inside(ring: readonly Vec2[], p: Vec2) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      hit = !hit;
  }
  return hit;
}
