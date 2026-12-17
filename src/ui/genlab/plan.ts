import type { Generated } from '../../citygen/morphology/types';
import { planLonLat } from '../../citygen/xml';
import { lonLatToLocal } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import type { City } from '../../schema';

// TASK-556: the generated plan in the imported city's frame, for the overlay and the camera.

export type Picked = { kind: 'building'; id: number } | { kind: 'plot'; id: number } | null;

export interface Shapes {
  streets: Vec2[][];
  lots: Vec2[][];
  plots: { id: number; ring: Vec2[] }[];
  buildings: { id: number; ring: Vec2[]; heightM: number }[];
  parking: Vec2[][];
  greens: Vec2[][];
  trees: Vec2[];
}

/** The plan's rings in the imported city's frame (x east, y south), through the degrees the plan
 *  was written in. */
export function planShapes(g: Generated, city: City): Shapes {
  const geo = city.geo;
  if (!geo) throw new Error('The generated city has no geographic reference');
  const local = (p: { x: number; y: number }) => lonLatToLocal(geo, planLonLat(g.country, p));
  const ring = (r: { x: number; y: number }[]) => r.map(local);
  const levels = (tags: [string, string][]) =>
    Number(new Map(tags).get('building:levels') ?? '1') || 1;
  return {
    streets: g.network.streets.map((s) => s.nodes.map((i) => local(g.network.points[i]!))),
    lots: g.blocks.flatMap((b) => (b.lot ? [ring(b.lot)] : [])),
    plots: g.plots.map((p) => ({ id: p.id, ring: ring(p.ring) })),
    buildings: g.buildings.map((b) => ({
      id: b.id,
      ring: ring(b.ring),
      heightM: levels(b.tags) * 3,
    })),
    parking: g.parking.map((p) => ring(p.ring)),
    greens: g.greenery.flatMap((x) => (x.ring ? [ring(x.ring)] : [])),
    trees: g.greenery.flatMap((x) => (x.points ?? []).map(local)),
  };
}
