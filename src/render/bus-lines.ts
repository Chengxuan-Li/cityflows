import { pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import type { CityGeometry } from './types';

/** TASK-453: a direction of a bus line on the map: the way between its first and its last stop. */
export interface BusLineShape {
  line: string;
  color: string;
  /** Per vertex the normal to the kerb, for the place beside lines that share the street. */
  points: { pos: Vec2; kerb: Vec2; order: number }[];
}

const fallbackColor = '#1f5fa8';

/** The ways of the lines that are on. Lines that share a street lie side by side, the first at the
 * kerb lane's centre (`order` 0). */
export function busLineShapes(
  city: CompiledCity,
  source: Pick<CityGeometry, 'transit'> | undefined,
): BusLineShape[] {
  const { transit } = city;
  if (!transit) return [];
  const onRoad = new Map<number, number[]>();
  for (const pattern of transit.patterns)
    for (const road of pattern.legs.flatMap((leg) => leg.roads)) {
      const lines = onRoad.get(road) ?? [];
      if (!lines.includes(pattern.line)) onRoad.set(road, [...lines, pattern.line]);
    }
  const side = city.drivingSide === 'right' ? 1 : -1;
  const kerbLane = (road: number) => {
    const lanes = city.roads[road]!.lanes;
    const open = lanes.filter((lane) => city.lanes[lane]!.allowed.includes('bus'));
    return city.lanes[(side === 1 ? open.at(-1) : open[0]) ?? lanes[0]!]!;
  };
  return transit.patterns.flatMap(({ line, legs, stops }) => {
    if (!legs.length) return [];
    const roads = legs.flatMap((leg, i) => leg.roads.slice(i ? 1 : 0));
    const at = (i: number) => transit.stops[stops.at(i)!.stop]!.positionM;
    const { id } = transit.lines[line]!;
    return [
      {
        line: id,
        color: source?.transit?.lines[id]?.color ?? fallbackColor,
        points: roads.flatMap((road, r) => {
          const { polyline, normals, cumulative, lengthM } = kerbLane(road);
          const order = onRoad.get(road)!.indexOf(line);
          const fromM = r === 0 ? at(0) : 0;
          const toM = r === roads.length - 1 ? at(-1) : lengthM;
          const point = (pos: Vec2, n: number) => ({
            pos,
            kerb: { x: side * normals[n]!.x, y: side * normals[n]!.y },
            order,
          });
          const inner = polyline.flatMap((pos, n) =>
            cumulative[n]! > fromM && cumulative[n]! < toM ? [point(pos, n)] : [],
          );
          const n = (m: number) =>
            Math.max(0, Math.min(normals.length - 1, cumulative.findIndex((c) => c >= m) - 1));
          return [
            point(pointAtDistance(polyline, cumulative, fromM), n(fromM)),
            ...inner,
            point(pointAtDistance(polyline, cumulative, toM), n(toM)),
          ];
        }),
      },
    ];
  });
}
