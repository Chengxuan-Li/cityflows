import type { Tags } from '../streets';
import { add, dist, left, scale, sub, unit, type Point } from './geometry';
import { ROLES } from './network';
import type { KerbLayout, Layout, Network, ParkingArea, ParkingRules, StreetRole } from './types';

/**
 * TASK-560: parking along the kerb. A morphology names a layout per street role
 * (`ParkingRules.onStreet`); the street is tagged with it (`parking:both=lane` and
 * `parking:both:orientation`, the scheme `importers/osm/strips.ts` reads), so that the importer
 * lays the bays itself, clear of junctions, drives and crossings (`network/strips.ts`). A role
 * left out is not tagged (the importer reads a residential street as parallel bays on both sides);
 * `none` tags it `parking:both=no`.
 *
 * A layout needs its depth beside the carriageway, inside the role's clearance less its sidewalk
 * (`network.ts`, `ROLES`): parallel 2 m, angled 4.5 m, perpendicular 5 m (`network/strips.ts`).
 * One that does not fit steps down. The bands drawn here are the plan's: each street side less
 * its ends near junctions and drives, with the bays the importer's pitch gives.
 */

const DEPTH: Record<Exclude<KerbLayout, 'none'>, number> = {
  parallel: 2,
  angled: 4.5,
  perpendicular: 5,
};
/** Metres of kerb per bay (`stripPitch`). */
const PITCH: Record<Exclude<KerbLayout, 'none'>, number> = {
  parallel: 5.5,
  angled: 2.8,
  perpendicular: 2.5,
};
const ORIENTATION: Record<Exclude<KerbLayout, 'none'>, string> = {
  parallel: 'parallel',
  angled: 'diagonal',
  perpendicular: 'perpendicular',
};
const SIDEWALK_M = 2.5;
/** A band ends this far, plus the crossing street's clearance, from a junction. */
const JUNCTION_M = 5;
/** And this far either side of a drive's mouth (the importer's 3 m, and half the drive). */
const MOUTH_M = 6;

/** Half the carriageway of a role, by the importer's lane widths (3 m on residential and service
 * roads, 3.5 m on others). */
export function halfCarriageway(role: StreetRole): number {
  const r = ROLES[role];
  const width = ['residential', 'living_street', 'service'].includes(r.highway) ? 3 : 3.5;
  return (r.lanes * width) / 2;
}

/** The layout a role takes: the one asked for, stepped down to one that fits; undefined when
 * the morphology leaves the role to the importer. */
export function kerbLayout(role: StreetRole, rules: ParkingRules): KerbLayout | undefined {
  const asked = rules.onStreet?.[role];
  if (!asked || asked === 'none') return asked;
  const r = ROLES[role];
  const room = r.clearance - halfCarriageway(role) - (r.sidewalk ? SIDEWALK_M : 0);
  const order = ['perpendicular', 'angled', 'parallel'] as const;
  for (const layout of order.slice(order.indexOf(asked)))
    if (DEPTH[layout] <= room + 1e-9) return layout;
  return 'none';
}

/** The tags a street of the role carries. */
export function kerbTags(role: StreetRole, rules: ParkingRules): Tags {
  const layout = kerbLayout(role, rules);
  if (!layout) return [];
  if (layout === 'none') return [['parking:both', 'no']];
  return [
    ['parking:both', 'lane'],
    ['parking:both:orientation', ORIENTATION[layout]],
  ];
}

/** The bands along every tagged street side, and their bays. */
export function kerbBands(layout: Layout, rules: ParkingRules, bounds: number): ParkingArea[] {
  const { network } = layout;
  const ends = junctionClearance(network);
  const mouths = new Set(
    (layout.parking ?? []).flatMap((p) =>
      p.drive ? [p.drive.mouth] : p.access ? [network.points.indexOf(p.access.mouth)] : [],
    ),
  );
  const out: ParkingArea[] = [];
  for (const [k, s] of network.streets.entries()) {
    const kind = kerbLayout(s.role, rules);
    if (!kind || kind === 'none') continue;
    const half = halfCarriageway(s.role),
      depth = DEPTH[kind],
      pitch = PITCH[kind];
    for (let i = 1; i < s.nodes.length; i++) {
      const ia = s.nodes[i - 1]!,
        ib = s.nodes[i]!;
      const a = network.points[ia]!,
        b = network.points[ib]!;
      const length = dist(a, b);
      if (length < pitch) continue;
      const u = unit(sub(b, a));
      // Trim at a junction by its clearance, at a drive's mouth by the drive's, at a bend by the
      // band's depth (the two segments' bands would overlap there).
      const trim = (id: number, first: boolean) =>
        ends.get(id) ??
        (mouths.has(id) ? MOUTH_M : (first ? i === 1 : i === s.nodes.length - 1) ? 0 : depth);
      const t0 = trim(ia, true),
        t1 = trim(ib, false);
      const run = length - t0 - t1;
      const count = Math.floor((run + 1e-9) / pitch);
      if (count < 1) continue;
      const inset = t0 + (run - count * pitch) / 2;
      for (const side of ['left', 'right'] as const) {
        const n = side === 'left' ? left(u) : scale(left(u), -1);
        const P = (x: number, y: number) => add(add(a, u, x), n, y);
        const mid = P(inset + (count * pitch) / 2, half + depth / 2);
        if (Math.abs(mid.x) > bounds || Math.abs(mid.y) > bounds) continue;
        // Angled bays lean 2.6 m forward (60 degrees): the band is a parallelogram.
        const lean = kind === 'angled' ? 2.6 : 0;
        const ring = [
          P(inset, half),
          P(inset + count * pitch, half),
          P(inset + count * pitch + lean, half + depth),
          P(inset + lean, half + depth),
        ];
        const bays: Point[][] = [];
        for (let j = 0; j < count; j++) {
          const x = inset + j * pitch;
          if (kind === 'parallel')
            bays.push([
              P(x + 0.25, half),
              P(x + 5.25, half),
              P(x + 5.25, half + 2),
              P(x + 0.25, half + 2),
            ]);
          else if (kind === 'perpendicular')
            bays.push([P(x, half), P(x + 2.5, half), P(x + 2.5, half + 5), P(x, half + 5)]);
          // 60 degrees: a parallelogram 2.8 along the kerb, its sides leaning 2.6 m forward.
          else
            bays.push([
              P(x, half),
              P(x + pitch, half),
              P(x + pitch + 2.6, half + 4.5),
              P(x + 2.6, half + 4.5),
            ]);
        }
        if (side === 'right') {
          ring.reverse();
          for (const bay of bays) bay.reverse();
        }
        out.push({
          form: 'on-street',
          ring,
          plot: -1,
          rules: [
            `${kind[0]!.toUpperCase()}${kind.slice(1)} bays along the ${s.role === 'cul-de-sac' ? 'cul-de-sac' : s.role}, ${count} on this side`,
            `Tagged parking:both=lane, orientation ${ORIENTATION[kind]}; the importer lays the bays`,
          ],
          bays,
          spaces: count,
          kerb: { street: k, side, layout: kind },
        });
      }
    }
  }
  return out;
}

/** Each junction point's clearance: 5 m beyond the widest clearance of its streets. */
function junctionClearance(network: Network): Map<number, number> {
  const uses = new Map<number, number[]>();
  for (const [k, s] of network.streets.entries())
    for (const id of new Set(s.nodes)) uses.set(id, [...(uses.get(id) ?? []), k]);
  const out = new Map<number, number>();
  for (const [id, list] of uses)
    if (list.length > 1)
      out.set(
        id,
        JUNCTION_M + Math.max(...list.map((k) => ROLES[network.streets[k]!.role].clearance)),
      );
  return out;
}
