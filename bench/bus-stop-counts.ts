import { readFileSync } from 'node:fs';
import process from 'node:process';
import { headingAtDistance, pointAtDistance, pointInPolygon } from '../src/geo/polyline';
import { inJunctionGroup, readBusStops } from '../src/importers/osm/bus-stops';
import { parseOsm } from '../src/importers/osm/parse';
import { compile } from '../src/network';
import { extractFile, openBundled, realPlaceBuilds } from './bundled-cities';

// TASK-451 phase 4: where the stops of the ten bundled cities stand, one table, nothing changed.
// Usage:
// node --experimental-strip-types --import ./bench/register.ts bench/bus-stop-counts.ts [city ...]

/** A standing bus, behind its front at the stop. */
const standM = 12;
/** This close to a junction counts as at it. */
const junctionM = 15;
/** A bus 2.55 m wide with half a metre to the kerb, a car 1.8 m wide and 0.4 m between them. */
const passM = 5.2;

const header = [
  'city',
  'stops',
  'one lane in their direction',
  '... of those, one-way road',
  'stand beside a kerb parking strip',
  'stand over a zebra',
  'stand over a signalised or unmarked crossing',
  'stand over a rail crossing',
  `front under ${junctionM} m before a junction`,
  `tail under ${junctionM} m after a junction`,
  'either',
  'refused: inner road of a junction group',
  'refused: tail in a junction group',
  `lane of at least ${passM} m`,
  'widest lane m',
];
const rows: (string | number)[][] = [];
for (const id of process.argv.slice(2).length
  ? process.argv.slice(2)
  : Object.keys(realPlaceBuilds)) {
  const { city } = await openBundled(id);
  const result = compile(city);
  if (!result.ok) throw new Error(`${id} does not compile`);
  const { compiled } = result;
  const data = parseOsm(readFileSync(extractFile(id), 'utf8'));
  if (typeof data === 'string') throw new Error(data);
  const { stops } = readBusStops(data, city, compiled);
  const side = compiled.drivingSide === 'right' ? 1 : -1;

  /** A junction: roads to or from three other nodes or more. */
  const ends = compiled.nodes.map(() => new Set<number>());
  for (const road of compiled.roads) {
    ends[road.from]!.add(road.to);
    ends[road.to]!.add(road.from);
  }
  const junction = (node: number) => ends[node]!.size > 2;
  const crossings = compiled.walk.links.flatMap(({ crossing }) =>
    (crossing?.spans ?? []).map((span) => ({ ...span, control: crossing!.control })),
  );
  const railSpans = (compiled.rail?.facilities ?? []).flatMap((f) => f.spans ?? []);

  const n = new Map<string, number>();
  const count = (key: string, yes: boolean) => n.set(key, (n.get(key) ?? 0) + (yes ? 1 : 0));
  let widest = 0;
  for (const stop of stops) {
    const lane = compiled.lanes[stop.lane]!;
    const road = compiled.roads[stop.road]!;
    const [from, to] = [Math.max(0, stop.at.positionM - standM), stop.at.positionM];
    const over = (fromM: number, toM: number) => fromM < to && toM > from;
    const oneLane = road.lanes.length === 1;
    count('one', oneLane);
    count('oneway', oneLane && road.streetGroupId === null);
    const beside = (s: number) => {
      const p = pointAtDistance(lane.polyline, lane.cumulative, s);
      const h = headingAtDistance(lane.polyline, lane.cumulative, s);
      const away = side * (lane.widthM / 2 + 0.6);
      return { x: p.x - Math.sin(h) * away, y: p.y + Math.cos(h) * away };
    };
    const strips = (compiled.strips ?? []).filter((s) => s.road === road.idx);
    count(
      'strip',
      Array.from({ length: standM + 1 }, (_, i) => Math.min(to, from + i)).some((s) =>
        strips.some(({ polygon }) => pointInPolygon(beside(s), [...polygon, polygon[0]!])),
      ),
    );
    const walks = crossings.filter(
      (c) => c.lane === lane.idx && over(c.atM - c.halfM, c.atM + c.halfM),
    );
    count(
      'zebra',
      walks.some((c) => c.control === 'zebra'),
    );
    count(
      'walk',
      walks.some((c) => c.control !== 'zebra'),
    );
    count(
      'rail',
      railSpans.some((s) => s.segment === lane.idx && over(s.fromM, s.toM)),
    );
    const before = junction(road.to) && lane.stopM - to < junctionM;
    const after = junction(road.from) && to - standM < junctionM;
    count('before', before);
    count('after', after);
    count('near', before || after);
    count('inner', road.group !== undefined);
    count('tail', road.group === undefined && inJunctionGroup(stop, compiled));
    count('wide', lane.widthM >= passM);
    widest = Math.max(widest, lane.widthM);
  }
  rows.push([
    id,
    stops.length,
    ...[
      'one',
      'oneway',
      'strip',
      'zebra',
      'walk',
      'rail',
      'before',
      'after',
      'near',
      'inner',
      'tail',
      'wide',
    ].map((key) => n.get(key) ?? 0),
    widest.toFixed(1),
  ]);
}
rows.push([
  'all',
  ...header.slice(1, -1).map((_, i) => rows.reduce((sum, row) => sum + Number(row[i + 1]), 0)),
  Math.max(...rows.map((row) => Number(row.at(-1)))).toFixed(1),
]);
console.log(`| ${header.join(' | ')} |`);
console.log(`|${header.map(() => '---').join('|')}|`);
for (const row of rows) console.log(`| ${row.join(' | ')} |`);
