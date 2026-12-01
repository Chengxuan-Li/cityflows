import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';
import {
  cumulativeLengths,
  nearestOnPolyline,
  pointAtDistance,
  vertexNormals,
} from '../src/geo/polyline';
import { compile, type CompiledCity, type CRoad } from '../src/network';
import { offsetLine } from '../src/network/corridor';
import { roadWidth } from '../src/network/lanes';
import type { City } from '../src/schema';
import { openProject } from '../src/project/open';
import { realPlaceBuilds } from './bundled-cities';
import { bundledIds, compileBundled } from './geometry-audit';

// TASK-431: lanes drawn off the map. Per road of the bundled cities, its longest lane less its
// centreline, the lane less its own offset line (the line it has with no transition), and how far
// a lane centre runs outside the road's own lane block (TASK-402's measure: the distance from the
// centreline beyond the block's far edge). Usage:
// node --experimental-strip-types --import ./bench/register.ts bench/fork-lanes.ts [--cities all] [--out x.json] [--fresh]

const STEP_M = 1;

export interface LaneOff {
  road: string;
  centerlineM: number;
  /** Longest lane less the centreline. */
  overCenterlineM: number;
  /** Lane length less its own offset line's between its ends, the largest of the road's lanes. */
  overOwnM: number;
  /** How far a lane centre runs outside the block, and the length over 1 m outside. */
  outsideM: number;
  outsideLengthM: number;
  /** How far a lane runs off its own offset line beyond the larger of the road's two end offsets and its converging shift:
   * 0 for a block that jogs sideways along its road, up to a lane width where a shared lane splits. */
  offMapM: number;
}

/** A bundled city built afresh in memory, for a compiler the committed archives do not match: an
 * archive can hold connectors past the end of a lane that got shorter, which do not compile. */
async function compileFresh(id: string) {
  const opened = await openProject(await realPlaceBuilds[id]!());
  if (!opened.ok) throw new Error(`${id}: ${opened.error}`);
  const { city } = opened.project;
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-5)));
  return { city, net: result.compiled };
}

export function roadLanesOff(city: City, net: CompiledCity, road: CRoad): LaneOff {
  const source = city.roads[road.id]!;
  const centerlineM = cumulativeLengths(source.centerline).at(-1)!;
  const half = Math.abs(source.lateralOffsetM) + roadWidth(source) / 2;
  const reference = {
    points: road.reference,
    lengths: cumulativeLengths(road.reference),
    normals: vertexNormals(road.reference),
    eased: [],
    needM: 0,
    reversed: false,
    source: -1,
  };
  let edge = source.lateralOffsetM - roadWidth(source) / 2;
  let outsideM = 0,
    outsideLengthM = 0,
    longest = 0,
    overOwnM = 0,
    offMapM = 0;
  const jog =
    Math.max(Math.abs(road.startOffsetM), Math.abs(road.endOffsetM)) +
    Math.max(0, ...[...road.startShift, ...road.endShift].map(Math.abs));
  for (const [k, i] of road.lanes.entries()) {
    const lane = net.lanes[i]!;
    const lateral = edge + source.lanes[k]!.widthM / 2;
    edge += source.lanes[k]!.widthM;
    longest = Math.max(longest, lane.lengthM);
    const ownLine = offsetLine(reference, [...road.stations], lateral);
    const own = cumulativeLengths(ownLine).at(-1)!;
    if (Math.abs(lane.lengthM - own) > Math.abs(overOwnM)) overOwnM = lane.lengthM - own;
    let run = 0;
    for (let s = 0; s < lane.lengthM; s += STEP_M) {
      const p = pointAtDistance(lane.polyline, lane.cumulative, s);
      const away = nearestOnPolyline(source.centerline, p).away - half;
      outsideM = Math.max(outsideM, away);
      if (away > 1) run += STEP_M;
      // An added or dropped lane grows from its neighbour, a lane group's width beside it.
      if (!lane.taperStartM && !lane.taperEndM)
        offMapM = Math.max(offMapM, nearestOnPolyline(ownLine, p).away - jog);
    }
    outsideLengthM = Math.max(outsideLengthM, run);
  }
  return {
    road: road.id,
    centerlineM,
    overCenterlineM: longest - centerlineM,
    overOwnM,
    outsideM,
    outsideLengthM,
    offMapM,
  };
}

export function summary(rows: LaneOff[]) {
  const count = (f: (r: LaneOff) => boolean) => rows.filter(f).length;
  return {
    roads: rows.length,
    overCenterline3M: count((r) => r.overCenterlineM > 3),
    overOwn1M: count((r) => Math.abs(r.overOwnM) > 1),
    overOwn3M: count((r) => Math.abs(r.overOwnM) > 3),
    outside1M: count((r) => r.outsideM > 1),
    outside2M: count((r) => r.outsideM > 2),
    outside5M: count((r) => r.outsideM > 5),
    offMap1M: count((r) => r.offMapM > 1),
    offMap4M: count((r) => r.offMapM > 4),
    maxOffMapM: +Math.max(...rows.map((r) => r.offMapM)).toFixed(1),
    maxOutsideM: +Math.max(...rows.map((r) => r.outsideM)).toFixed(1),
    maxOverCenterlineM: +Math.max(...rows.map((r) => r.overCenterlineM)).toFixed(1),
  };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/fork-lanes.ts')) {
  const { values } = parseArgs({
    options: {
      cities: { type: 'string', default: 'all' },
      out: { type: 'string' },
      fresh: { type: 'boolean' },
    },
  });
  const report: Record<string, unknown> = {};
  for (const id of bundledIds(values.cities)) {
    const { city, net } = await (values.fresh ? compileFresh : compileBundled)(id);
    const rows = net.roads.map((road) => roadLanesOff(city, net, road));
    report[id] = { summary: summary(rows), rows };
    console.info(id, JSON.stringify(summary(rows)));
    for (const r of rows.toSorted((a, b) => b.offMapM - a.offMapM).slice(0, 5))
      console.info(
        `  ${r.road} ${r.centerlineM.toFixed(0)} m: ${r.offMapM.toFixed(1)} m off, ${r.outsideM.toFixed(1)} m outside (over 1 m for ${r.outsideLengthM} m), lane ${r.overCenterlineM.toFixed(1)} m over the centreline, ${r.overOwnM.toFixed(1)} m over its own line`,
      );
  }
  if (values.out) writeFileSync(values.out, JSON.stringify(report));
}
