import { add, contains, cross, dot, left, scale, sub, unit, type Point } from './geometry';
import { insertPoint } from './network';
import type { Context, Layout, ParkingArea, ParkingForm } from './types';

/**
 * TASK-556: parking, one generator per form. Phase 1 builds the surface lot (a commercial block's
 * lot in front of its building, reached by a drive from the side street, one aisle through it, as
 * `land-use.ts` writes a shop block's lot). The other forms are phase 2's (docs/tasks/TASK-556.md):
 * they place nothing yet, and no morphology of phase 1 lists them.
 */
export const PARKING: Record<ParkingForm, (ctx: Context, layout: Layout) => ParkingArea[]> = {
  'surface-lot': surfaceLots,
  'on-street': () => [],
  driveway: () => [],
  garage: () => [],
  underground: () => [],
};

const rect = (u: Point, n: Point, a0: number, a1: number, b0: number, b1: number): Point[] => [
  add(scale(u, a0), n, b0),
  add(scale(u, a1), n, b0),
  add(scale(u, a1), n, b1),
  add(scale(u, a0), n, b1),
];

/** Where the line p + t·u first meets the polyline; null if it does not. */
function hit(p: Point, u: Point, line: Point[]): { at: Point; t: number } | null {
  let best: { at: Point; t: number } | null = null;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1]!,
      d = sub(line[k]!, a);
    const c = cross(u, d);
    if (Math.abs(c) < 1e-9) continue;
    const t = cross(sub(a, p), d) / c;
    const s = cross(sub(a, p), u) / c;
    if (s < 0 || s > 1) continue;
    if (!best || Math.abs(t) < Math.abs(best.t)) best = { at: add(p, u, t), t };
  }
  return best;
}

/** A commercial block's lot: between its arterial front and its building, reached from the side. */
function surfaceLots(_ctx: Context, layout: Layout): ParkingArea[] {
  const out: ParkingArea[] = [];
  for (const plot of layout.plots) {
    const block = layout.blocks[plot.block]!;
    if (block.use !== 'commercial' || !block.lot) continue;
    const building = layout.buildings.find((b) => b.plot === plot.id && b.role === 'mall');
    if (!building) continue;
    const lot = block.lot;
    // The front: the arterial edge of the lot line; the building's long side runs along it.
    const fronts = lot
      .map((a, i) => ({ a, b: lot[(i + 1) % lot.length]!, i }))
      .filter(({ i }) => block.edgeRoles[i] === 'arterial');
    if (!fronts.length) continue;
    const front = fronts.reduce((p, q) =>
      dot(sub(q.b, q.a), sub(q.b, q.a)) > dot(sub(p.b, p.a), sub(p.b, p.a)) ? q : p,
    );
    const u = unit(sub(front.b, front.a)),
      n = left(u);
    const frontN = dot(front.a, n) + 2;
    const bn = building.ring.map((p) => dot(p, n));
    const bu = building.ring.map((p) => dot(p, u));
    const lotN1 = Math.min(...bn) - 6;
    let a0 = Math.min(...bu),
      a1 = Math.max(...bu);
    let ring: Point[] | null = null,
      depth = 0;
    for (let attempt = 0; attempt < 8 && a1 - a0 > 30 && lotN1 - frontN > 16; attempt++) {
      const r = rect(u, n, a0, a1, frontN, lotN1);
      if (contains(plot.ring, r)) {
        ring = r;
        depth = lotN1 - frontN;
        break;
      }
      a0 += 3;
      a1 -= 3;
    }
    if (!ring) continue;
    // The drive: along the lot's middle from the side street nearer its end.
    const mid = add(scale(u, 0), n, (frontN + lotN1) / 2);
    let access: ParkingArea['access'];
    let best = Infinity;
    for (const [i, role] of block.edgeRoles.entries()) {
      if (role === 'arterial' || role === 'alley') continue;
      const street = block.edgeStreets[i]!;
      const line = layout.network.streets[street]!.nodes.map((k) => layout.network.points[k]!);
      for (const dir of [1, -1]) {
        const from = add(mid, u, dir > 0 ? a1 : a0);
        const h = hit(from, scale(u, dir), line);
        if (!h || h.t <= 0 || h.t > 40 || h.t >= best) continue;
        best = h.t;
        access = {
          street,
          mouth: h.at,
          entry: add(from, u, -dir * 3),
          end: add(from, u, -dir * (a1 - a0 - 4)),
        };
      }
    }
    if (!access) continue;
    insertPoint(layout.network, access.street, access.mouth);
    out.push({
      form: 'surface-lot',
      ring,
      plot: plot.id,
      access,
      rules: [
        'Surface lot between the arterial and the building',
        `${Math.round(a1 - a0)} × ${Math.round(depth)} m, one aisle, a drive from the side street`,
      ],
    });
  }
  return out;
}
