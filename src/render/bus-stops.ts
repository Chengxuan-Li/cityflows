import {
  headingAtDistance,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import type { FurnitureBox } from './station-furniture';
import { style } from './style';
import type { CityGeometry } from './types';

/** TASK-451: the furniture of a bus stop, in metres; a bay has its mapped or assumed length. */
export const busStopSize = {
  /** The sign's post stands this far outside the road. */
  signM: 0.6,
  shelter: { lengthM: 3.4, widthM: 1.4, behindM: 3.2, outM: 1.5 },
  bay: { widthM: 2.75, taperM: 4, aheadM: 1.5 },
};
export const busStopColors = {
  sign: 0x1f5fa8,
  ink: 0xffffff,
  roof: 0x6f8794,
  bay: style.asphalt,
  line: 0xffffff,
};

export interface BusStopPlacement {
  /** Index into `CompiledCity.transit.stops`. */
  stop: number;
  road: number;
  layer: number;
  /** Where a bus's front stands on its lane, and its direction. */
  pos: Vec2;
  heading: number;
  /** The kerb is on this side of the direction of travel: +1 right, -1 left. */
  side: 1 | -1;
  sign: Vec2;
  shelter: FurnitureBox | null;
  /** The outline of a lay-by beside the road, from the start of its entry along the road's edge to
   * the end of its exit, and back along the kerb. */
  bay: Vec2[] | null;
}

export const noBusStops = { stops: 0, shelters: 0, bays: 0 };
export function busStopCounts(placements: readonly BusStopPlacement[]) {
  return {
    stops: placements.length,
    shelters: placements.filter((p) => p.shelter).length,
    bays: placements.filter((p) => p.bay).length,
  };
}

/** Placement is a pure function of the compiled stops, their roads and the kerb parking. */
export function placeBusStops(
  city: CompiledCity,
  source: Pick<CityGeometry, 'transit'> | undefined,
): BusStopPlacement[] {
  const side = city.drivingSide === 'right' ? 1 : -1;
  return (city.transit?.stops ?? []).flatMap((stop) => {
    if (stop.kind !== 'road' || !stop.pos) return [];
    const road = city.roads[city.lanes[stop.lane]!.road]!;
    // Beside the road, not the lane: a bus lane may have another lane at its kerb.
    const outer = city.lanes[side === 1 ? road.lanes.at(-1)! : road.lanes[0]!]!;
    const { along } = nearestOnPolyline(outer.polyline, stop.pos);
    /** The point `outM` outside the road's edge at `s` along it. */
    const beside = (s: number, outM: number): Vec2 => {
      const p = pointAtDistance(outer.polyline, outer.cumulative, s);
      const h = headingAtDistance(outer.polyline, outer.cumulative, s);
      const away = side * (outer.widthM / 2 + outM);
      return { x: p.x - Math.sin(h) * away, y: p.y + Math.cos(h) * away };
    };
    const spec = source?.transit?.stops[stop.id];
    const { bay: size, shelter, signM } = busStopSize;
    const clamp = (s: number) => Math.max(0, Math.min(outer.lengthM, s));
    let bay: Vec2[] | null = null;
    if (spec?.bay.kind === 'layby') {
      const to = along + size.aheadM;
      const from = to - spec.bay.lengthM;
      const walk = (a: number, b: number, outM: number) => {
        const steps = Math.max(1, Math.ceil(Math.abs(b - a) / 3));
        return Array.from({ length: steps + 1 }, (_, i) => beside(a + ((b - a) * i) / steps, outM));
      };
      bay = [
        ...walk(clamp(from - size.taperM), clamp(to + size.taperM), 0),
        ...walk(clamp(to), clamp(from), size.widthM),
      ];
    }
    const strip = city.strips?.find(
      (s) =>
        s.road === road.idx && pointInPolygon(beside(along, signM), [...s.polygon, s.polygon[0]!]),
    );
    const out = (bay ? size.widthM : 0) + (strip?.widthM ?? 0);
    const behind = clamp(along - shelter.behindM);
    return [
      {
        stop: stop.idx,
        road: road.idx,
        layer: road.grade,
        pos: stop.pos,
        heading: stop.heading!,
        side,
        sign: beside(along, out + signM),
        shelter: spec?.shelter
          ? {
              ...beside(behind, out + shelter.outM),
              heading: headingAtDistance(outer.polyline, outer.cumulative, behind),
              length: shelter.lengthM,
              width: shelter.widthM,
            }
          : null,
        bay,
      },
    ];
  });
}

/** Where a stop is on the map: its kerb, or the mapped point of one no bus can use. */
export function busStopPoint(
  city: CompiledCity,
  source: Pick<CityGeometry, 'transit'> | undefined,
  index: number,
): Vec2 | null {
  const stop = city.transit?.stops[index];
  if (!stop) return null;
  const at = source?.transit?.stops[stop.id]?.at;
  return at?.kind === 'unused' ? at.pos : (stop.kerb ?? null);
}

/** The stops no bus can use, for the debug layer. */
export function unusedBusStops(city: CompiledCity, source: Pick<CityGeometry, 'transit'>) {
  return (city.transit?.stops ?? []).flatMap((stop) => {
    const at = source.transit?.stops[stop.id]?.at;
    return at?.kind === 'unused'
      ? [{ stop: stop.idx, name: stop.name, pos: at.pos, reason: at.reason }]
      : [];
  });
}

/** Signs are drawn, and picked, from this many pixels per metre on. */
export const busStopZoom = 1;

/** A stop by its sign, shelter or bay. */
export function pickBusStop(
  placements: readonly BusStopPlacement[],
  point: Vec2,
  zoom: number,
): { kind: 'busStop'; stop: number } | null {
  if (zoom < busStopZoom) return null;
  let nearest = Math.max(1, 8 / zoom);
  let stop = -1;
  for (const p of placements) {
    const away = Math.hypot(p.sign.x - point.x, p.sign.y - point.y);
    if (away < nearest) [nearest, stop] = [away, p.stop];
  }
  for (const p of placements) {
    if (stop >= 0) break;
    const b = p.shelter;
    if (b) {
      const dx = point.x - b.x,
        dy = point.y - b.y,
        c = Math.cos(b.heading),
        s = Math.sin(b.heading);
      if (Math.abs(dx * c + dy * s) <= b.length / 2 && Math.abs(dy * c - dx * s) <= b.width / 2)
        stop = p.stop;
    }
    if (p.bay && pointInPolygon(point, [...p.bay, p.bay[0]!])) stop = p.stop;
  }
  return stop < 0 ? null : { kind: 'busStop', stop };
}
