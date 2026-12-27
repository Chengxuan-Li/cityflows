import { boxOf, pointInPolygon, segmentDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City, ContextFeature } from '../schema';
import type { Airport } from '../schema/airport';

/**
 * TASK-588: an airport's terminal buildings, by one rule, so the 3D view draws every concourse
 * as a terminal (a flat roof, a glass facade, lit through at night) whatever its `building` tag.
 * A building is a terminal where
 * - it is tagged `building=terminal`;
 * - most of its outline lies within one of the airport's terminal areas (`aeroway=terminal` or
 *   `building=terminal`, importers/osm/airport.ts), unless its tag says it is something else (a
 *   canopy, a car park, a hangar, a control tower, a house: `hallKinds` lists the tags taken);
 * - it is a station hall (`building=transportation` or `train_station`) within `JOIN_M` of a
 *   terminal area or of a building so found, step by step: FRA's Terminal 1 piers and Terminal 2
 *   carry no `aeroway=terminal` but stand against those that do. (Zurich tags its airside
 *   workshops and huts `transportation` too, away from the terminals: they stay as they are.)
 * - it is a hall mostly within a terminal building so found (an outline mapped twice).
 * Its `sub` becomes `terminal`, and so does that of each of its parts tagged as nothing in
 * particular (`yes`): a part's own kind (a tower, a canopy) stays.
 */
export const TERMINAL = 'terminal';
/** How near a station hall stands to the terminal to be part of it: the importer's terminal
 * groups' reach (`terminalGroupM`). */
export const JOIN_M = 30;

const stationKinds = new Set(['transportation', 'train_station']);
/** The tags a building within a terminal area may carry and still be the terminal's hall. */
const hallKinds = new Set([
  'yes',
  'building',
  TERMINAL,
  'transportation',
  'train_station',
  'commercial',
  'retail',
  'office',
  'public',
  'civic',
]);
/** A part's tags that read as the terminal's own fabric. */
const partKinds = new Set(['yes', 'building']);

type Area = Extract<ContextFeature, { kind: 'area' }>;
type Box = ReturnType<typeof boxOf>;
type Region = { ring: Vec2[]; box: Box };

const closed = (ring: readonly Vec2[]) =>
  ring.length && (ring[0]!.x !== ring.at(-1)!.x || ring[0]!.y !== ring.at(-1)!.y)
    ? [...ring, ring[0]!]
    : [...ring];
const region = (ring: readonly Vec2[]): Region => {
  const r = closed(ring);
  return { ring: r, box: boxOf(r) };
};
const apart = (a: Box, b: Box, pad: number) =>
  a.maxX < b.minX - pad || a.minX > b.maxX + pad || a.maxY < b.minY - pad || a.minY > b.maxY + pad;

/** Whether most of an outline's corners lie within one of `areas` (a metre's grace: outlines and
 * areas are drawn apart), so a curved pier whose middle lies off its own floor still counts. */
function mostlyWithin(own: Region, areas: readonly Region[]) {
  const corners = own.ring.slice(0, -1);
  return areas.some((a) => {
    if (apart(own.box, a.box, 1)) return false;
    let within = 0;
    for (const p of corners)
      if (!apart({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, a.box, 1))
        if (pointInPolygon(p, a.ring, 1)) within++;
    return within * 2 > corners.length;
  });
}

/** Whether two closed rings come within `gap` metres of each other. */
function near(a: Region, b: Region, gap: number) {
  if (apart(a.box, b.box, gap)) return false;
  const reach = (from: Vec2[], to: Vec2[]) =>
    from.some((p) => to.some((q, i) => i > 0 && segmentDistance(p, to[i - 1]!, q) <= gap));
  return reach(a.ring, b.ring) || reach(b.ring, a.ring);
}

/** `features` with the terminal buildings' (and their plain parts') `sub` set to `terminal`; the
 * same array where there are none. */
export function terminalBuildings(
  features: readonly ContextFeature[],
  airport: Pick<Airport, 'terminals'> | undefined,
): readonly ContextFeature[] {
  const areas = Object.values(airport?.terminals ?? {}).map((t) => region(t.rings[0]!));
  const outlines = new Map<number, Region>();
  const own = (i: number) => {
    let r = outlines.get(i);
    if (!r) outlines.set(i, (r = region((features[i] as Area).rings[0]!)));
    return r;
  };
  const isBuilding = (f: ContextFeature): f is Area => f.kind === 'area' && f.class === 'building';
  const found = new Set<number>();
  features.forEach((f, i) => {
    if (!isBuilding(f)) return;
    const kind = f.sub ?? 'yes';
    if (kind === TERMINAL || (areas.length && hallKinds.has(kind) && mostlyWithin(own(i), areas)))
      found.add(i);
  });
  // The station halls joined to the terminal, a step at a time.
  const stations = features.flatMap((f, i) =>
    isBuilding(f) && stationKinds.has(f.sub ?? '') && !found.has(i) ? [i] : [],
  );
  let reached = [...areas, ...[...found].map(own)];
  while (reached.length) {
    const next: Region[] = [];
    for (const i of stations) {
      if (found.has(i) || !reached.some((r) => near(own(i), r, JOIN_M))) continue;
      found.add(i);
      next.push(own(i));
    }
    reached = next;
  }
  if (!found.size) return features;
  // Halls mostly within a terminal building (an outline mapped twice, a hall in a concourse).
  const halls = [...found].map(own);
  features.forEach((f, i) => {
    if (!isBuilding(f) || found.has(i) || !hallKinds.has(f.sub ?? 'yes')) return;
    if (mostlyWithin(own(i), halls)) found.add(i);
  });
  let changed = false;
  const out = features.map((f, i) => {
    if (!found.has(i) || !isBuilding(f)) return f;
    if (f.sub === TERMINAL && !f.parts?.some((p) => partKinds.has(p.sub ?? ''))) return f;
    changed = true;
    const marked: Area = { ...f, sub: TERMINAL };
    if (f.parts)
      marked.parts = f.parts.map((p) => (partKinds.has(p.sub ?? '') ? { ...p, sub: TERMINAL } : p));
    return marked;
  });
  return changed ? out : features;
}

/** `source` with its terminal buildings marked (`terminalBuildings`); the same object where it
 * has none. The 3D view's source as drawn, beside `withRoundaboutIslands`. */
const markedCache = new WeakMap<readonly ContextFeature[], readonly ContextFeature[]>();
export function withTerminals<
  T extends { context?: City['context']; airport?: Pick<Airport, 'terminals'> },
>(source: T): T {
  const features = source.context?.features;
  if (!features) return source;
  // Once per feature list, the same marked array every time: the scene asks again each frame for
  // its style extras and keys its built density and extras on the array.
  let marked = markedCache.get(features);
  if (!marked) markedCache.set(features, (marked = terminalBuildings(features, source.airport)));
  return marked === features
    ? source
    : { ...source, context: { ...source.context, features: marked as ContextFeature[] } };
}
