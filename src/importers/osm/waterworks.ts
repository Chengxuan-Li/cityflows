import { pointInPolygon, segmentDistance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { ContextFeature } from '../../schema';
import { contains, type Bounds } from './clip';
import { measurement } from './context';
import type { OsmData, OsmTags } from './parse';
import { osmRef } from './ref';

/** Weirs, dams and lock gates across the water (query version 17). */
export type Barrier = 'weir' | 'dam' | 'lock_gate';
const barriers = new Set<string>(['weir', 'dam', 'lock_gate']);
const concrete = new Set(['concrete', 'reinforced_concrete', 'stone', 'masonry', 'steel']);
const gone = (value: string | undefined) => !!value && value !== 'no';

/** The barrier a way or node is (`waterway=weir|dam|lock_gate`), unless ruined or abandoned. */
export function barrierClass(tag: OsmTags): Barrier | undefined {
  if (!barriers.has(tag.waterway ?? '') || gone(tag.ruins) || gone(tag.abandoned)) return;
  return tag.waterway as Barrier;
}

/** A dam mapped as an area: a closed way (not `area=no`) or a multipolygon. */
export const damArea = (tag: OsmTags) => barrierClass(tag) === 'dam' && tag.area !== 'no';

/** A barrier's tagged `height` and `width` (its thickness along the flow), and a dam's material:
 * `concrete` (concrete, stone, masonry, steel) or `wood` (a beaver dam), else none (earth). */
export function barrierDetails(tag: OsmTags) {
  const heightM = measurement(tag.height),
    widthM = measurement(tag.width);
  const material = tag.material?.trim().toLowerCase() ?? '';
  const sub =
    tag.waterway !== 'dam'
      ? undefined
      : concrete.has(material)
        ? 'concrete'
        : material === 'wood'
          ? 'wood'
          : undefined;
  return {
    ...(sub && { sub }),
    ...(widthM !== undefined && { widthM }),
    ...(heightM !== undefined && { heightM }),
  };
}

/** The waterways the context draws (context.ts `lineClass`): open rivers, streams and canals. */
const drawnWaterway = (tag: OsmTags) =>
  ['river', 'stream', 'canal'].includes(tag.waterway ?? '') && !gone(tag.tunnel);

/** How far a span across the water reaches into each bank, and at most toward each bank. */
const INTO_BANK_M = 0.5;
const REACH_M = 150;
/** A lock's own gate lies within this of its end. */
const GATE_M = 5;

/**
 * Barriers mapped as a node of a drawn waterway, and the gates a lock implies. A node becomes a
 * line square to its waterway through it (its direction from the node's neighbours), spanning the
 * water: to the nearest edge of the smallest water area around it each way (at most `REACH_M`),
 * else the waterway's `width`, else 6 m for a river, 8 m for a canal and 2 m for a stream (the
 * numbers of render/style.ts `waterwayWidthM`); each end then `INTO_BANK_M` further. A node that is
 * also a vertex of a barrier way of its kind is that way's. A waterway tagged `lock=yes` with no
 * lock gate (way or node) within `GATE_M` of either end has a gate at each end.
 */
export function barrierNodes(
  data: OsmData,
  positions: Map<number, Vec2>,
  bounds: Bounds,
  features: readonly ContextFeature[],
  round: (line: Vec2[]) => Vec2[],
): ContextFeature[] {
  const waters = features
    .filter(
      (f): f is Extract<ContextFeature, { kind: 'area' }> =>
        f.kind === 'area' && f.class === 'water',
    )
    .map((f) => ({ rings: f.rings, area: Math.abs(signedArea(f.rings[0]!)) }))
    .sort((a, b) => a.area - b.area);
  const waterways = data.way.filter((way) => drawnWaterway(way.tag));
  const onWays = new Map<Barrier, Set<number>>();
  for (const way of data.way) {
    const kind = barrierClass(way.tag);
    if (!kind) continue;
    const ids = onWays.get(kind) ?? new Set<number>();
    for (const id of way.nd) ids.add(id);
    onWays.set(kind, ids);
  }
  const out: ContextFeature[] = [];
  /** The line across `way` at its `i`th node, or undefined where its direction is unknown. */
  const across = (way: OsmData['way'][number], i: number) => {
    const p = positions.get(way.nd[i]!),
      before = positions.get(way.nd[Math.max(0, i - 1)]!),
      after = positions.get(way.nd[Math.min(way.nd.length - 1, i + 1)]!);
    if (!p || !before || !after) return;
    const length = Math.hypot(after.x - before.x, after.y - before.y);
    if (!length) return;
    const dx = (after.x - before.x) / length,
      dy = (after.y - before.y) / length;
    const n = { x: -dy, y: dx };
    // At a waterway's end, a point a metre into it, so a gate on the shared edge of two areas (a
    // lock's chamber and the river) finds the area the waterway runs on into.
    const end = i === 0 ? 1 : i === way.nd.length - 1 ? -1 : 0;
    const q = { x: p.x + dx * end, y: p.y + dy * end };
    const holds = (r: Vec2) => (w: (typeof waters)[number]) =>
      pointInPolygon(r, w.rings[0]!) && !w.rings.slice(1).some((h) => pointInPolygon(r, h));
    const water = waters.find(holds(q)) ?? waters.find(holds(p));
    const half =
      (measurement(way.tag.width) ??
        ({ river: 6, canal: 8 } as Record<string, number>)[way.tag.waterway ?? ''] ??
        2) / 2;
    // A side whose edge lies beyond `REACH_M` takes the waterway's half width.
    const [left, right] = [1, -1].map(
      (side) =>
        (water ? (hit(q, { x: n.x * side, y: n.y * side }, water.rings) ?? half) : half) +
        INTO_BANK_M,
    ) as [number, number];
    return round([
      { x: p.x + n.x * left, y: p.y + n.y * left },
      { x: p.x - n.x * right, y: p.y - n.y * right },
    ]);
  };
  for (const node of data.node) {
    const kind = barrierClass(node.tag);
    const p = kind && positions.get(node.id);
    if (!kind || !p || !contains(bounds, p) || onWays.get(kind)?.has(node.id)) continue;
    // A lock's own waterway before one that leads to it.
    const way =
      waterways.find((w) => w.tag.lock === 'yes' && w.nd.includes(node.id)) ??
      waterways.find((w) => w.nd.includes(node.id));
    const line = way && across(way, way.nd.indexOf(node.id));
    if (line && line.length === 2)
      out.push({
        kind: 'line',
        class: kind,
        line,
        ref: osmRef('node', node.id),
        ...barrierDetails(node.tag),
      });
  }
  const gates = [...features, ...out].flatMap((f) =>
    f.kind === 'line' && f.class === 'lock_gate' ? [f.line] : [],
  );
  const gated = (p: Vec2) =>
    gates.some((line) =>
      line.some((a, k) => k > 0 && segmentDistance(p, line[k - 1]!, a) < GATE_M),
    );
  for (const way of waterways) {
    if (way.tag.lock !== 'yes') continue;
    const ends = [0, way.nd.length - 1];
    // A lock with a gate mapped at either end is mapped: Griesheim's approach canals are tagged
    // `lock=yes` too, from a chamber's gate to where they join the river.
    if (ends.some((i) => positions.has(way.nd[i]!) && gated(positions.get(way.nd[i]!)!))) continue;
    for (const i of ends) {
      const p = positions.get(way.nd[i]!);
      if (!p || !contains(bounds, p)) continue;
      const line = across(way, i);
      // A gate we infer at the end of a mapped lock: a piece of the lock's way, at that node.
      if (line && line.length === 2)
        out.push({
          kind: 'line',
          class: 'lock_gate',
          line,
          ref: `${osmRef('way', way.id)}#node/${way.nd[i]}`,
        });
    }
  }
  return out;
}

function signedArea(ring: readonly Vec2[]) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/** How far from `p` along the unit `dir` the nearest edge of `rings` lies, if within `REACH_M`. */
function hit(p: Vec2, dir: Vec2, rings: readonly (readonly Vec2[])[]) {
  let best: number | undefined;
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!,
        b = ring[i]!;
      const ex = b.x - a.x,
        ey = b.y - a.y,
        wx = a.x - p.x,
        wy = a.y - p.y;
      const den = dir.x * ey - dir.y * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = (wx * ey - wy * ex) / den,
        u = (wx * dir.y - wy * dir.x) / den;
      if (t >= 0 && t <= REACH_M && t < (best ?? Infinity) && u >= 0 && u <= 1) best = t;
    }
  return best;
}
