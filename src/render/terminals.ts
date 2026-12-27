import { boxOf, pointInPolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City, ContextFeature } from '../schema';
import type { Airport } from '../schema/airport';

/**
 * TASK-588: an airport's terminal buildings, by one rule, so the 3D view draws every concourse
 * as a terminal (a flat roof, a glass facade, lit through at night) whatever its `building` tag.
 * A building is a terminal where
 * - it is tagged `building=terminal`, anywhere;
 * - it is tagged `building=transportation` or `train_station` and stands within an aerodrome's
 *   outline (FRA's Terminal 1 piers and Terminal 2 carry no `aeroway=terminal`);
 * - most of its outline lies within one of the airport's terminal areas (`aeroway=terminal` or
 *   `building=terminal`, importers/osm/airport.ts), unless its tag says it is something else
 *   (a canopy, a car park, a hangar, a control tower, a house: `hallKinds` lists the tags taken).
 * Its `sub` becomes `terminal`, and so does that of each of its parts tagged as nothing in
 * particular (`yes`): a part's own kind (a tower, a canopy) stays.
 */
export const TERMINAL = 'terminal';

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
type Region = { ring: Vec2[]; box: ReturnType<typeof boxOf> };

const closed = (ring: readonly Vec2[]) =>
  ring.length && (ring[0]!.x !== ring.at(-1)!.x || ring[0]!.y !== ring.at(-1)!.y)
    ? [...ring, ring[0]!]
    : [...ring];
const region = (ring: readonly Vec2[]): Region => {
  const r = closed(ring);
  return { ring: r, box: boxOf(r) };
};
const inBox = (p: Vec2, { box }: Region, pad = 0) =>
  p.x >= box.minX - pad && p.x <= box.maxX + pad && p.y >= box.minY - pad && p.y <= box.maxY + pad;

/** The middle of an outline (the mean of its corners, the closing one once). */
function middle(ring: readonly Vec2[]): Vec2 {
  const n =
    ring.length -
    (ring.length > 1 && ring[0]!.x === ring.at(-1)!.x && ring[0]!.y === ring.at(-1)!.y ? 1 : 0);
  let x = 0,
    y = 0;
  for (let i = 0; i < n; i++) [x, y] = [x + ring[i]!.x, y + ring[i]!.y];
  return { x: x / n, y: y / n };
}

/** Whether most of an outline's corners lie within one of `areas` (a metre's grace: outlines and
 * areas are drawn apart), so a curved pier whose middle lies off its own floor still counts. */
function mostlyWithin(ring: readonly Vec2[], areas: readonly Region[]) {
  const corners = closed(ring).slice(0, -1);
  const own = boxOf(corners);
  return areas.some((a) => {
    if (own.maxX < a.box.minX - 1 || own.minX > a.box.maxX + 1) return false;
    if (own.maxY < a.box.minY - 1 || own.minY > a.box.maxY + 1) return false;
    let within = 0;
    for (const p of corners) if (inBox(p, a, 1) && pointInPolygon(p, a.ring, 1)) within++;
    return within * 2 > corners.length;
  });
}

/** The rule's test of one building (its `sub` and outer ring), from the airport's terminal areas
 * and aerodrome outline. */
export function terminalTest(airport: Pick<Airport, 'terminals' | 'boundary'> | undefined) {
  const areas = Object.values(airport?.terminals ?? {}).map((t) => region(t.rings[0]!));
  const [outer, ...holes] = (airport?.boundary ?? []).map(region);
  const onAerodrome = (p: Vec2) =>
    !!outer &&
    inBox(p, outer) &&
    pointInPolygon(p, outer.ring) &&
    !holes.some((h) => inBox(p, h) && pointInPolygon(p, h.ring, 0));
  return (sub: string | undefined, ring: readonly Vec2[]) => {
    const kind = sub ?? 'yes';
    if (kind === TERMINAL) return true;
    if (stationKinds.has(kind) && onAerodrome(middle(ring))) return true;
    return hallKinds.has(kind) && areas.length > 0 && mostlyWithin(ring, areas);
  };
}

/** `features` with the terminal buildings' (and their plain parts') `sub` set to `terminal`; the
 * same array where there are none. A building of `hallKinds` mostly within a terminal building
 * so found is one too (an outline mapped twice, a hall inside a concourse). */
export function terminalBuildings(
  features: readonly ContextFeature[],
  airport: Pick<Airport, 'terminals' | 'boundary'> | undefined,
): readonly ContextFeature[] {
  const isTerminal = terminalTest(airport);
  const building = (f: ContextFeature): f is Area => f.kind === 'area' && f.class === 'building';
  const found = features.map((f) => building(f) && isTerminal(f.sub, f.rings[0]!));
  const halls = features.flatMap((f, i) => (found[i] ? [region((f as Area).rings[0]!)] : []));
  if (!halls.length) return features;
  let changed = false;
  const out = features.map((f, i) => {
    if (!building(f)) return f;
    if (!found[i] && !(hallKinds.has(f.sub ?? 'yes') && mostlyWithin(f.rings[0]!, halls))) return f;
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
  T extends { context?: City['context']; airport?: Pick<Airport, 'terminals' | 'boundary'> },
>(source: T): T {
  const features = source.context?.features;
  if (!features) return source;
  // Once per feature list (the scene asks again each frame for its style extras).
  let marked = markedCache.get(features);
  if (!marked) markedCache.set(features, (marked = terminalBuildings(features, source.airport)));
  return marked === features
    ? source
    : { ...source, context: { ...source.context, features: [...marked] } };
}
