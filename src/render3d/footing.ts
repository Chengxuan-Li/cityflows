import { areaD } from 'clipper2-ts';
import type { Vec2 } from '../geo/vec2';
import { terrainLattice, type Terrain } from './terrain';

/** How a building meets sloping ground. On terrain its outline's ground falls by some drop from
 * the uphill side to the downhill side. The ground floor (the base every storey, roof and roof
 * prop counts from) is set at the uphill ground while the drop is a storey or less, so no door or
 * window is buried and the downhill side shows a plinth up to a storey tall (a walk-out
 * basement). Over a storey the plinth stays a storey and the uphill side is dug in; over two, the
 * base is the middle of the drop, so neither the plinth nor the dug-in depth is more than half the
 * drop (no base keeps both lower). On level ground the base is the ground, as before. */
export const footingSize = {
  /** The plinth the downhill side may show before the uphill side is dug in: a storey. */
  plinthM: 3,
  /** The plinth runs this far below the ground, so the drawn terrain (lowered a few centimetres
   * under some overlays) never shows a gap under it. */
  sinkM: 0.25,
  /** A plinth lower than this is not drawn. */
  minimumM: 0.02,
};

/** The lowest and highest drawn ground (`surfaceAt`) along `a` to `b`. Exact: the surface is
 * linear between the grid's lines and the cells' folds (x + y constant), so its extremes on the
 * segment lie at those crossings or the ends. */
export function edgeGround(a: Vec2, b: Vec2, terrain: Terrain): [number, number] {
  const grid = terrainLattice(
      terrain,
      Math.min(a.x, b.x),
      Math.min(a.y, b.y),
      Math.max(a.x, b.x),
      Math.max(a.y, b.y),
    ),
    step = grid.cellM;
  let low = Infinity,
    high = -Infinity;
  const sample = (t: number) => {
    const h = terrain.surfaceAt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    if (h < low) low = h;
    if (h > high) high = h;
  };
  sample(0);
  sample(1);
  const cross = (u0: number, u1: number, origin: number) => {
    const to = Math.max(u0, u1);
    for (let k = Math.ceil((Math.min(u0, u1) - origin) / step); origin + k * step < to; k++) {
      const t = (origin + k * step - u0) / (u1 - u0);
      if (t > 0 && t < 1) sample(t);
    }
  };
  cross(a.x, b.x, grid.originM.x);
  cross(a.y, b.y, grid.originM.y);
  cross(a.x + a.y, b.x + b.y, grid.originM.x + grid.originM.y);
  return [low, high];
}

/** A building's base on terrain by the rule above, from the ground along its outline's rings
 * (closed, as the context's rings are; courtyards meet the ground too). */
export function buildingBase(rings: readonly (readonly Vec2[])[], terrain: Terrain) {
  let low = Infinity,
    high = -Infinity;
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const [l, h] = edgeGround(ring[i - 1]!, ring[i]!, terrain);
      if (l < low) low = l;
      if (h > high) high = h;
    }
  if (!Number.isFinite(low)) return 0;
  const drop = high - low,
    { plinthM } = footingSize;
  return low + (drop <= plinthM ? drop : Math.max(plinthM, drop / 2));
}

/** The exposed basement under a building whose `base` stands above the ground: a wall down each
 * edge of its rings from the base to below the lowest ground along that edge, facing out as the
 * facade's walls do, as triangles' corners (x, height, y) pushed to `positions`. The terrain hides
 * what lies under it, so the wall meets the ground all along the edge; an edge wholly under the
 * ground has none. Returns `positions`. */
export function plinthWalls(
  rings: readonly (readonly Vec2[])[],
  base: number,
  terrain: Terrain,
  positions: number[] = [],
) {
  rings.forEach((ring, r) => {
    const outward = areaD(ring as Vec2[]) > 0 === (r === 0);
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = outward ? [ring[i - 1]!, ring[i]!] : [ring[i]!, ring[i - 1]!];
      const [ground] = edgeGround(a, b, terrain);
      if (base - ground < footingSize.minimumM) continue;
      const low = ground - footingSize.sinkM;
      positions.push(a.x, low, a.y, a.x, base, a.y, b.x, base, b.y);
      positions.push(a.x, low, a.y, b.x, base, b.y, b.x, low, b.y);
    }
  });
  return positions;
}
