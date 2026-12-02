import type { OsmData } from '../importers/osm/parse';
import { MIN_HEADWAY_S, type City, type TransitStopId } from '../schema';
import type { MappedRoute } from './lines';

// TASK-453: the bus routes of an OSM extract (`type=route`) over the stops of a city's plan.

type Relation = OsmData['relation'][number];

/** A mapped headway of minutes or `[hh:]mm[:ss]`, in seconds; none under a minute. */
function headwayS({ interval }: Relation['tag']): number | undefined {
  if (!interval || !/^\d+(:\d\d){0,2}$/.test(interval)) return undefined;
  const parts = interval.split(':').map(Number);
  const [h, m, s] = parts.length === 1 ? [0, parts[0]!, 0] : [parts[0]!, parts[1]!, parts[2] ?? 0];
  const seconds = 3600 * h! + 60 * m! + s!;
  return seconds >= MIN_HEADWAY_S ? seconds : undefined;
}

/** The routes by name. One relation is one direction: of a name's relations the one with most stops,
 * and the one that begins nearest to where that ends. A name with one relation is no line. */
export function readBusRoutes(data: OsmData, city: City): MappedRoute[] {
  const byElement = new Map<number, TransitStopId[]>();
  for (const { id, at, osmIds = [] } of Object.values(city.transit?.stops ?? {}))
    if (at.kind === 'road')
      for (const osmId of osmIds) byElement.set(osmId, [...(byElement.get(osmId) ?? []), id]);
  /** Per stop on the way the stops its elements may mean: a pole and its stop position are one. */
  const stopsOf = ({ member }: Relation) => {
    const stops: TransitStopId[][] = [];
    for (const { type, ref, role } of member) {
      const ids = (type === 'node' || type === 'way') && byElement.get(ref);
      if (!ids || !/^(stop|platform|$)/.test(role)) continue;
      const last = stops.at(-1);
      const both = last?.filter((id) => ids.includes(id));
      if (both?.length) stops[stops.length - 1] = both;
      else stops.push(ids);
    }
    return stops;
  };
  const byName = new Map<string, { relation: Relation; stops: TransitStopId[][] }[]>();
  for (const relation of [...data.relation].sort((a, b) => a.id - b.id)) {
    const { type, route, ref, name } = relation.tag;
    const key = ref ?? name;
    if (type !== 'route' || (route !== 'bus' && route !== 'trolleybus') || !key) continue;
    const stops = stopsOf(relation);
    if (stops.length > 1) byName.set(key, [...(byName.get(key) ?? []), { relation, stops }]);
  }
  const at = (ids: TransitStopId[]) => {
    const { at } = city.transit!.stops[ids[0]!]!;
    if (at.kind !== 'road') throw new Error('A stop of a route is on no road');
    const road = city.roads[at.roadId]!;
    return city.nodes[road.from]!.pos;
  };
  return [...byName].flatMap(([name, relations]) => {
    const there = relations.reduce((a, b) => (b.stops.length > a.stops.length ? b : a));
    const end = at(there.stops.at(-1)!);
    const away = ({ stops }: (typeof relations)[number]) => {
      const start = at(stops[0]!);
      return Math.hypot(start.x - end.x, start.y - end.y);
    };
    const [first, ...others] = relations.filter((r) => r !== there);
    if (!first) return [];
    const back = others.reduce((a, b) => (away(b) < away(a) ? b : a), first);
    const { colour } = there.relation.tag;
    const headway = headwayS(there.relation.tag);
    return [
      {
        name,
        ...(colour && /^#[0-9a-f]{6}$/i.test(colour) && { color: colour.toLowerCase() }),
        ...(headway && { headwayS: headway }),
        osmIds: [there.relation.id, back.relation.id],
        directions: [there.stops, back.stops] as MappedRoute['directions'],
      },
    ];
  });
}
