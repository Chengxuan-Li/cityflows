import { createHash } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeSync,
} from 'node:fs';
import process from 'node:process';
import { deserialize, serialize } from 'node:v8';
import { gunzipSync } from 'node:zlib';
import { compile, type CompiledCity } from '../src/network';
import { openProject } from '../src/project/open';
import { dropDanglingPortals } from './joined-place';
import { partitionCells, type CellPartition } from '../src/network/cells';
import { roadBasis } from '../src/network/road-basis';
import { cellLayout, DEFAULT_CELL_PARAMS, type CellLayout } from '../src/sim/cells';
import { roadNet, type RoadNet } from '../src/tiled/assign';

// The traffic cells' layout of a cached state alone (bench/region-traffic.ts --state-cache): the
// partition (`partitionCells`), the layout (`cellLayout`, as the traffic build's "cells" lap) and
// the car net (`roadNet`), each timed, and a hash of each result, to check a change keeps them.
// --slim <file> writes the state with only what the partition and the layout read (a much smaller
// file, quicker to load; not enough for `roadNet`, which a slim state skips).
// --box <x0,y0,x1,y1> keeps only the nodes in that box (fractions of the place's bounds) and the
// roads between them, for a smaller place of the same region.
// Usage:
//   node --max-old-space-size=32000 --experimental-transform-types --import ./bench/register.ts \
//     bench/cells-time.ts --state <state.bin> [--slim <out>] [--no-net] [--no-layout]

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const flag = (name: string) => args.includes(`--${name}`);

function readLarge(path: string) {
  const fd = openSync(path, 'r');
  const out = Buffer.allocUnsafe(fstatSync(fd).size);
  for (let at = 0; at < out.length;)
    at += readSync(fd, out, at, Math.min(1 << 30, out.length - at), at);
  closeSync(fd);
  return out;
}

function writeLarge(path: string, data: Uint8Array) {
  const fd = openSync(`${path}.part`, 'w');
  for (let at = 0; at < data.length;)
    at += writeSync(fd, data, at, Math.min(1 << 30, data.length - at));
  closeSync(fd);
  renameSync(`${path}.part`, path);
}

const gb = (bytes: number) => (bytes / 2 ** 30).toFixed(2);
let peak = 0;
const sample = () => (peak = Math.max(peak, process.memoryUsage().rss));
let t = performance.now();
const lap = (what: string) => {
  sample();
  console.info(
    `${what}: ${((performance.now() - t) / 1000).toFixed(2)} s; rss ${gb(process.memoryUsage().rss)} GB`,
  );
  t = performance.now();
};

async function openAndCompile(dir: string) {
  const read = (file: string) => gunzipSync(readFileSync(`${dir}/${file}.gz`)).toString('utf8');
  const opened = await openProject(read('core.cityflows.json'), { tile: async (f) => read(f) });
  if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
  dropDanglingPortals(opened.project.city);
  const result = compile(opened.project.city, () => {});
  if (!result.ok)
    throw new Error(JSON.stringify(result.diagnostics.filter((d) => d.severity === 'error')));
  return result.compiled;
}

const project = option('project');
const state = project
  ? { compiled: await openAndCompile(project), slim: false }
  : (deserialize(readLarge(option('state')!)) as { compiled: CompiledCity; slim?: boolean });
let compiled = state.compiled;
lap(`load ${project ?? option('state')}`);

const slimOut = option('slim');
if (slimOut) {
  const c = compiled;
  const slim = {
    version: c.version,
    nodes: c.nodes.map((n) => ({
      idx: n.idx,
      id: n.id,
      pos: n.pos,
      control: n.control,
      group: n.group,
      miniRoundabout: n.miniRoundabout,
      movements: n.movements,
    })),
    roads: c.roads.map((r) => ({
      idx: r.idx,
      id: r.id,
      from: r.from,
      to: r.to,
      roadClass: r.roadClass,
      lengthM: r.lengthM,
      lanes: r.lanes,
      access: r.access,
      roundaboutRing: r.roundaboutRing,
      streetGroupId: r.streetGroupId,
      reference: r.reference,
    })),
    lanes: c.lanes.map((l) => ({
      idx: l.idx,
      road: l.road,
      allowed: l.allowed,
      polyline: c.airside?.nodes.length ? l.polyline : [],
    })),
    movements: c.movements.map((m) => ({
      idx: m.idx,
      fromLane: m.fromLane,
      toLane: m.toLane,
      conflicts: m.conflicts,
    })),
    groups: c.groups,
    airside: c.airside,
  };
  writeLarge(slimOut, serialize({ compiled: slim, slim: true }));
  lap(`slim state written to ${slimOut}`);
}

const box = option('box')?.split(',').map(Number);
if (box) compiled = restrict(compiled, box);

/** The place of the nodes in `box` (fractions of the bounds), and the roads, lanes and movements
 * among them, renumbered (only what the partition and the layout read). */
function restrict(c: CompiledCity, box: number[]): CompiledCity {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { pos } of c.nodes) {
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x);
    maxY = Math.max(maxY, pos.y);
  }
  const [x0, y0, x1, y1] = box.map((f, i) =>
    i % 2 ? minY + f * (maxY - minY) : minX + f * (maxX - minX),
  ) as [number, number, number, number];
  const keepNode = c.nodes.map(
    ({ pos }) => pos.x >= x0 && pos.x <= x1 && pos.y >= y0 && pos.y <= y1,
  );
  const nodeAt = new Int32Array(c.nodes.length).fill(-1);
  const nodes = c.nodes.filter((_, i) => keepNode[i]).map((n, i) => ((nodeAt[n.idx] = i), n));
  const roadAt = new Int32Array(c.roads.length).fill(-1);
  const roads = c.roads
    .filter((r) => keepNode[r.from] && keepNode[r.to])
    .map((r, i) => ((roadAt[r.idx] = i), r));
  const laneAt = new Int32Array(c.lanes.length).fill(-1);
  const lanes = c.lanes.filter((l) => roadAt[l.road]! >= 0).map((l, i) => ((laneAt[l.idx] = i), l));
  const moveAt = new Int32Array(c.movements.length).fill(-1);
  const movements = c.movements
    .filter((m) => laneAt[m.fromLane]! >= 0 && laneAt[m.toLane]! >= 0)
    .map((m, i) => ((moveAt[m.idx] = i), m));
  return {
    version: c.version,
    nodes: nodes.map((n, i) => ({
      ...n,
      idx: i,
      movements: n.movements.map((m) => moveAt[m]!).filter((m) => m >= 0),
    })),
    roads: roads.map((r, i) => ({
      ...r,
      idx: i,
      from: nodeAt[r.from]!,
      to: nodeAt[r.to]!,
      lanes: r.lanes.map((l) => laneAt[l]!),
    })),
    lanes: lanes.map((l, i) => ({ ...l, idx: i, road: roadAt[l.road]! })),
    movements: movements.map((m, i) => ({
      ...m,
      idx: i,
      fromLane: laneAt[m.fromLane]!,
      toLane: laneAt[m.toLane]!,
      // Conflicts only count (`nodeKinds`): those with a movement outside are dropped.
      conflicts: m.conflicts.filter((x) => moveAt[x]! >= 0),
    })),
    groups: (c.groups ?? [])
      .map((g) => ({ ...g, nodes: g.nodes.map((n) => nodeAt[n]!).filter((n) => n >= 0) }))
      .filter((g) => g.nodes.length),
    airside: undefined,
  } as unknown as CompiledCity;
}

console.info(
  `${compiled.nodes.length} nodes, ${compiled.roads.length} roads, ${compiled.lanes.length} lanes`,
);

const hash = () => createHash('sha256');
const typed = (h: ReturnType<typeof hash>, a: ArrayBufferView) =>
  h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));

function partitionHash(p: CellPartition) {
  const h = hash();
  for (const level of p.levels) {
    h.update(`count ${level.count}\n`);
    typed(h, level.node);
    typed(h, level.road);
    typed(h, level.parent);
  }
  typed(h, p.corridor);
  typed(h, p.unit);
  return h.digest('hex');
}

function layoutHash(l: CellLayout) {
  const h = hash();
  h.update(`cells ${l.cellCount}\n`);
  typed(h, l.cellOfRoad);
  typed(h, l.cellOfNode);
  h.update(JSON.stringify(l.neighbours));
  typed(h, l.laneM);
  typed(h, l.byAirside);
  return h.digest('hex');
}

function netHash(n: RoadNet) {
  const h = hash();
  h.update(`roads ${n.roadCount}\n`);
  for (const a of [n.edgeStart, n.edgeTo, n.edgePenaltyS, n.open, n.zone]) typed(h, a);
  return h.digest('hex');
}

const params = { ...DEFAULT_CELL_PARAMS, allCoarse: true };
const partition = partitionCells(roadBasis(compiled), { targetLaneKm: params.laneKm });
lap(`partitionCells: ${partition.levels[0]!.count} cells`);
console.info(`partition ${partitionHash(partition)}`);
if (!flag('no-layout')) {
  const layout = cellLayout(compiled, params);
  lap('cellLayout');
  console.info(`layout ${layoutHash(layout)}`);
}
if (!state.slim && !box && !flag('no-net')) {
  const net = roadNet(compiled);
  lap('roadNet');
  console.info(`net ${netHash(net)}`);
}
console.info(`peak rss ${gb(peak)} GB`);
