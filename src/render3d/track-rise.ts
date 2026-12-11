import Flatbush from 'flatbush';
import { pointAtDistance, preparePolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import type { RailHeights } from '../network/rail';
import { cityGrades } from '../render/grades';

/** The rail top above a track's rail height (the formation the structures and the flat paint lie
 * on), in meters: heavy rail on its ballast, sleepers and rails; a tram's grooved rails flush in
 * the street; a tram's rails on its own bed (TASK-135's 0.17 m rail top); and any track where it
 * crosses a road at grade, flush with the road (TASK-136's railheads at 0.085 m). Trains, the
 * contact wire and the 3D track (`track-detail.ts`) stand on it. */
export const railTopM = { rail: 0.44, tramStreet: 0.06, tramBed: 0.17, crossing: 0.085 };
/** A track dips from its own rail top to a crossing's over this length either side: a heavy-rail
 * track's ballast falls away over 15 m, a tram's bed ends at the kerb. */
export const crossingRampM = { rail: 15, tram: 2 };

/** The rail top above the rail height at station `s` of track `track` (compiled index). */
export type TrackRise = (track: number, s: number) => number;

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

export function baseRise(track: { kind: string; form?: string }) {
  if (track.kind !== 'tram') return railTopM.rail;
  return (track.form ?? 'embedded') === 'embedded' ? railTopM.tramStreet : railTopM.tramBed;
}

/**
 * Each track's rail top: its kind's, dipping to `railTopM.crossing` across a road at grade (a
 * mapped level crossing's rail span, or road or junction surface of the track's layer under its
 * centerline, sampled every metre on track at ground level), over `crossingRampM` either side.
 */
export function trackRise(city: CompiledCity, rails: RailHeights): TrackRise {
  const graph = city.rail;
  if (!graph) return () => 0;
  const { roadGrades, nodeGrades } = cityGrades(city);
  const surfaces = [
    ...city.roads.map((r) => ({ ring: r.surface, layer: roadGrades[r.idx]! })),
    ...city.nodes.map((n) => ({ ring: n.outline, layer: nodeGrades[n.idx]! })),
  ].filter((s) => s.ring.length >= 3);
  const index = new Flatbush(Math.max(1, surfaces.length));
  for (const { ring } of surfaces) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    index.add(minX, minY, maxX, maxY);
  }
  if (!surfaces.length) index.add(0, 0, 0, 0);
  index.finish();
  const inside: ((p: Vec2) => boolean)[] = [];
  const onRoad = (p: Vec2, layer: number) =>
    index.search(p.x, p.y, p.x, p.y).some((i) => {
      const s = surfaces[i];
      return !!s && s.layer === layer && (inside[i] ??= preparePolygon([...s.ring, s.ring[0]!]))(p);
    });
  const spans: [number, number][][] = graph.tracks.map(() => []);
  for (const facility of graph.facilities ?? [])
    for (const { track, fromM, toM } of facility.railSpans ?? []) spans[track]!.push([fromM, toM]);
  for (const t of graph.tracks) {
    if (baseRise(t) <= railTopM.crossing || rails.grades[t.idx] !== 'ground') continue;
    let start = -1;
    const n = Math.ceil(t.lengthM);
    for (let i = 0; i <= n; i++) {
      const s = Math.min(t.lengthM, i);
      const on = onRoad(pointAtDistance(t.line, t.cumulative, s), t.layer);
      if (on && start < 0) start = s;
      if ((!on || i === n) && start >= 0) {
        spans[t.idx]!.push([Math.max(0, start - 0.5), Math.min(t.lengthM, s + 0.5)]);
        start = -1;
      }
    }
  }
  const ramp = graph.tracks.map((t) =>
    t.kind === 'tram' ? crossingRampM.tram : crossingRampM.rail,
  );
  // Each span's ramp runs on through the nodes into the tracks beyond, as a span of no length
  // before their start or past their end.
  const own = spans.map((list) => [...list]);
  const onward = (node: number, from: number, d: number, reach: number) => {
    if (d >= reach) return;
    for (const i of graph.nodes[node]!.tracks) {
      if (i === from) continue;
      const u = graph.tracks[i]!;
      const atStart = u.fromNode === node;
      spans[i]!.push(atStart ? [-d, -d] : [u.lengthM + d, u.lengthM + d]);
      onward(atStart ? u.toNode : u.fromNode, i, d + u.lengthM, reach);
    }
  };
  for (const t of graph.tracks)
    for (const [from, to] of own[t.idx]!) {
      onward(t.fromNode, t.idx, from, ramp[t.idx]!);
      onward(t.toNode, t.idx, t.lengthM - to, ramp[t.idx]!);
    }
  const base = graph.tracks.map(baseRise);
  return (track, s) => {
    const top = base[track]!;
    let away = Infinity;
    for (const [from, to] of spans[track]!)
      away = Math.min(away, s < from ? from - s : s > to ? s - to : 0);
    return away === Infinity
      ? top
      : railTopM.crossing + (top - railTopM.crossing) * smooth(away / ramp[track]!);
  };
}
