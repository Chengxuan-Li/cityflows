import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import {
  layoutCallouts,
  type CalloutAnchor,
  type CalloutSlot,
  type PlacedCallout,
} from '../render/callout-layout';
import type { Occupancy } from '../render/labels';
import type { CityGeometry } from '../render/types';
import { Projector, type LabelView, type Occluders, type Spot } from './labels';
import { iconRules, seenPoint } from './map-icons';

/**
 * Plan v2, step 5 (owner, 2026-12-19): callouts for landmarks and key places. Until the city
 * file names landmarks (plan step 9), the key places are the stations, the airport, the named
 * schools and the named shopping places of some size. A callout is placed before the icons and
 * names; the interface draws it as a chip over the canvas (`src/ui/callouts.ts`), and a click
 * flies the camera there.
 */

export interface CalloutSubject {
  key: string;
  text: string;
  kind: 'station' | 'airport' | 'school' | 'retail';
  pos: Vec2;
  area?: readonly Vec2[];
  /** Hidden where the ground at its point is more than this many metres to a pixel. */
  maxMpp: number;
}

export interface Callout3D extends PlacedCallout {
  subject: CalloutSubject;
  /** The seen point the leader stands on. */
  anchor: Spot;
  /** Whether the leader starts over the station's icon rather than at a dot of its own. */
  overIcon: boolean;
}

export const calloutSubjectRules = {
  /** A shopping place needs this much floor outline, in square metres, to be a key place. */
  minRetailM2: 2000,
  maxMpp: { station: 20, airport: 60, school: 2, retail: 2 },
};

const area = (ring: readonly Vec2[]) => {
  let sum = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    sum += a.x * b.y - b.x * a.y;
  });
  return Math.abs(sum) / 2;
};

/** The key places of the city, in placement order: airports, stations, schools, then the
 * larger shopping places first. */
export function calloutSubjects(city: CompiledCity, source: CityGeometry): CalloutSubject[] {
  const order = { airport: 0, station: 1, school: 2, retail: 3 } as const;
  const result: (CalloutSubject & { size: number })[] = [];
  for (const place of city.places) {
    const named = source.places[place.id];
    const kind = place.kind;
    if (!named || !(kind in order)) continue;
    const name = named.name.trim();
    // Unnamed places carry their kind, aggregated blocks their use: neither is a name.
    if (
      !name ||
      name.toLowerCase() === kind ||
      named.provenance.inferred?.includes('blockAggregation')
    )
      continue;
    const ring = named.shape.kind === 'polygon' ? named.shape.ring : undefined;
    const size = ring ? area(ring) : 0;
    if (kind === 'retail' && size < calloutSubjectRules.minRetailM2) continue;
    const k = kind as CalloutSubject['kind'];
    result.push({
      key: `${k}/${place.id}`,
      text: name,
      kind: k,
      pos: place.centroid,
      ...(ring && { area: ring }),
      maxMpp: calloutSubjectRules.maxMpp[k],
      size,
    });
  }
  return result
    .sort(
      (a, b) =>
        order[a.kind] - order[b.kind] ||
        b.size - a.size ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    )
    .map((subject) => {
      const { size, ...rest } = subject;
      void size;
      return rest;
    });
}

/** Places the callouts for a camera on `occupied`, each at its seen point, keeping the slots of
 * `previous` where they are free. `iconsShown`: stations carry their icon under the leader. */
export function placeCallouts(
  subjects: readonly CalloutSubject[],
  view: LabelView,
  pointHeight: (p: Vec2) => number,
  hidden: readonly Occluders[],
  occupied: Occupancy,
  previous: ReadonlyMap<string, CalloutSlot>,
  iconsShown: boolean,
): Callout3D[] {
  const p = new Projector(view);
  const seen = new Map<string, { subject: CalloutSubject; anchor: Spot; overIcon: boolean }>();
  const anchors: CalloutAnchor[] = [];
  for (const subject of subjects) {
    const anchor = seenPoint(subject, p, view, pointHeight, hidden);
    if (!anchor) continue;
    const overIcon = iconsShown && subject.kind === 'station';
    seen.set(subject.key, { subject, anchor, overIcon });
    anchors.push({
      key: subject.key,
      text: subject.text,
      x: p.sx,
      y: p.sy,
      // Clear of the icon's box and its padding.
      baseLiftPx: overIcon ? iconRules.chipPx / 2 + iconRules.paddingPx + 1 : 3,
    });
  }
  return layoutCallouts(anchors, occupied, previous).map((placed) => ({
    ...placed,
    ...seen.get(placed.key)!,
  }));
}
