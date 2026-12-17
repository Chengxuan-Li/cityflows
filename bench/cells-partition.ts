import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { compileWithoutWalk, type CompiledCity } from '../src/network';
import {
  junctionUnits,
  laneKm,
  nodeKinds,
  partitionCells,
  PLAIN_JOIN,
  type CellPartition,
} from '../src/network/cells';
import { openProject } from '../src/project/open';
import { createGraphCache } from '../src/routing/graph';
import { readArchive } from './bundled-cities';

// Traffic cells, phase 0 (docs/decisions/2026-12-17-traffic-cells.md, section 6): the partition
// of each place at each target size, and its report. Per size: the cells and their lane-km (roads
// outside the corridor layer), the cut roads (outside the corridor, their two ends in different
// cells) and the share of them starting at a plain node, the junction units split (must be 0), the
// cells whose own roads (both ends in the cell, outside the corridor, in the car graph's largest
// strongly connected part) are not strongly connected and the lane-km outside each one's largest
// part, the boundary roads per cell (cut roads in and out, and corridor roads into and out of the
// cell's ordinary nodes: the overlay tables of phase 1 are entries x exits), and the time. Writes
// <out>/cells.json and an SVG per place and size, cells coloured, corridors black.
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/cells-partition.ts [--place luebeck-region,munich] [--sizes 10,25,60] [--out <dir>]

const { values } = parseArgs({
  options: {
    place: { type: 'string', default: 'luebeck-region,munich' },
    sizes: { type: 'string', default: '10,25,60' },
    out: {
      type: 'string',
      default: 'C:/Users/liche/AppData/Local/Temp/claude/traffic-cells/out/phase0',
    },
  },
});
const places = values.place.split(',');
const sizes = values.sizes.split(',').map(Number);
const out = values.out;
mkdirSync(out, { recursive: true });
const log = (line: string) => console.info(line);

const quantiles = (list: number[]) => {
  const sorted = list.slice().sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return { min: sorted[0]!, p5: at(0.05), p50: at(0.5), p95: at(0.95), max: sorted.at(-1)! };
};
const round = (value: number, digits = 1) => +value.toFixed(digits);

/** Tarjan's strongly connected components, iteratively, over `count` vertices; `edges(v, visit)`
 * calls `visit` with each successor of v. */
function components(count: number, edges: (v: number, visit: (w: number) => void) => void) {
  const component = new Int32Array(count).fill(-1);
  const index = new Int32Array(count).fill(-1);
  const low = new Int32Array(count);
  const onStack = new Uint8Array(count);
  const stack: number[] = [];
  const successors: number[][] = [];
  let next = 0;
  let found = 0;
  for (let root = 0; root < count; root++) {
    if (index[root]! >= 0) continue;
    const frames: { v: number; i: number }[] = [];
    const open = (v: number) => {
      index[v] = low[v] = next++;
      stack.push(v);
      onStack[v] = 1;
      const list: number[] = [];
      edges(v, (w) => list.push(w));
      successors[v] = list;
      frames.push({ v, i: 0 });
    };
    open(root);
    while (frames.length) {
      const frame = frames.at(-1)!;
      const list = successors[frame.v]!;
      if (frame.i < list.length) {
        const w = list[frame.i++]!;
        if (index[w]! < 0) open(w);
        else if (onStack[w]) low[frame.v] = Math.min(low[frame.v]!, index[w]!);
        continue;
      }
      frames.pop();
      if (frames.length) low[frames.at(-1)!.v] = Math.min(low[frames.at(-1)!.v]!, low[frame.v]!);
      if (low[frame.v] === index[frame.v]) {
        let w: number;
        do {
          w = stack.pop()!;
          onStack[w] = 0;
          component[w] = found;
        } while (w !== frame.v);
        found++;
      }
      successors[frame.v] = [];
    }
  }
  return { component, count: found };
}

function report(compiled: CompiledCity, partition: CellPartition, ms: number) {
  const { roads, nodes } = compiled;
  const { corridor, unit } = partition;
  const level = partition.levels[0]!;
  const cells = level.count;
  const kinds = nodeKinds(compiled);
  const ordinaryNode = new Uint8Array(nodes.length);
  for (const road of roads)
    if (!corridor[road.idx]) ordinaryNode[road.from] = ordinaryNode[road.to] = 1;
  const laneKmOf = new Float64Array(cells);
  let corridorLaneKm = 0;
  const entries = new Int32Array(cells);
  const exits = new Int32Array(cells);
  let cut = 0;
  let cutPlain = 0;
  let cutJoin = 0;
  for (const road of roads) {
    const from = level.node[road.from]!;
    const to = level.node[road.to]!;
    if (corridor[road.idx]) {
      corridorLaneKm += laneKm(compiled, road.idx);
      if (ordinaryNode[road.to]) entries[to]++;
      if (ordinaryNode[road.from]) exits[from]++;
      continue;
    }
    laneKmOf[to] += laneKm(compiled, road.idx);
    if (from === to) continue;
    cut++;
    entries[to]++;
    exits[from]++;
    if (kinds[road.from] !== 2) cutPlain++;
    if (kinds[road.from] === PLAIN_JOIN) cutJoin++;
  }
  // Units split: the partition's own units, and independently the junction groups and the
  // editable roundabouts' rings.
  const unitCell = new Map<number, number>();
  let unitsSplit = 0;
  for (const node of nodes) {
    const seen = unitCell.get(unit[node.idx]!);
    if (seen === undefined) unitCell.set(unit[node.idx]!, level.node[node.idx]!);
    else if (seen !== level.node[node.idx]) unitsSplit++;
  }
  for (const group of compiled.groups ?? [])
    if (group.nodes.some((n) => level.node[n] !== level.node[group.nodes[0]!])) unitsSplit++;
  for (const road of roads)
    if (road.roundaboutRing && level.node[road.from] !== level.node[road.to]) unitsSplit++;
  // Nesting: every node's cell lies in its parent group.
  let nestErrors = 0;
  for (let l = 0; l + 1 < partition.levels.length; l++) {
    const { node, parent } = partition.levels[l]!;
    const up = partition.levels[l + 1]!.node;
    for (let n = 0; n < nodes.length; n++) if (parent[node[n]!] !== up[n]) nestErrors++;
  }
  // Connectivity of each cell's own roads, within the car graph's largest strongly connected part.
  const graph = createGraphCache()(compiled, 'car');
  const whole = components(roads.length, (r, visit) => {
    for (let e = graph.edgeStart[r]!; e < graph.edgeStart[r + 1]!; e++) visit(graph.edgeTo[e]!);
  });
  const sizes = new Int32Array(whole.count);
  for (const c of whole.component) sizes[c]++;
  const giant = sizes.indexOf(Math.max(...sizes));
  const own = (r: number) =>
    !corridor[r] &&
    whole.component[r] === giant &&
    level.node[roads[r]!.from] === level.node[roads[r]!.to];
  const inner = components(roads.length, (r, visit) => {
    if (!own(r)) return;
    for (let e = graph.edgeStart[r]!; e < graph.edgeStart[r + 1]!; e++) {
      const s = graph.edgeTo[e]!;
      if (own(s) && level.node[roads[s]!.to] === level.node[roads[r]!.to]) visit(s);
    }
  });
  const parts = cells ? Array.from({ length: cells }, () => new Map<number, number>()) : [];
  let ownLaneKm = 0;
  for (const road of roads) {
    if (!own(road.idx)) continue;
    const part = parts[level.node[road.to]!]!;
    const c = inner.component[road.idx]!;
    part.set(c, (part.get(c) ?? 0) + laneKm(compiled, road.idx));
    ownLaneKm += laneKm(compiled, road.idx);
  }
  let disconnected = 0;
  let outside = 0;
  const rest: number[] = [];
  const restParts: number[] = [];
  for (const part of parts) {
    if (part.size <= 1) continue;
    disconnected++;
    const sorted = [...part.values()].sort((a, b) => b - a);
    const others = sorted.slice(1).reduce((a, b) => a + b, 0);
    outside += others;
    rest.push(others);
    restParts.push(sorted[1]!);
  }
  // Detached: a cell's roads (outside the corridor, in the giant part) that neither reach its
  // largest part nor are reached from it without leaving the cell; the strict count above also
  // holds the stubs of cut streets (a road into a way join whose next road is cut).
  const largest = parts.map((part) => [...part].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0]);
  const cellOf = (r: number) => level.node[roads[r]!.to]!;
  const inCell = (r: number) => !corridor[r] && whole.component[r] === giant;
  const predecessors: number[][] = roads.map(() => []);
  for (let r = 0; r < roads.length; r++)
    for (let e = graph.edgeStart[r]!; e < graph.edgeStart[r + 1]!; e++)
      predecessors[graph.edgeTo[e]!]!.push(r);
  const attached = new Uint8Array(roads.length);
  for (const forward of [true, false]) {
    const seen = new Uint8Array(roads.length);
    const queue: number[] = [];
    for (let r = 0; r < roads.length; r++)
      if (own(r) && inner.component[r] === largest[cellOf(r)]) {
        seen[r] = 1;
        queue.push(r);
      }
    while (queue.length) {
      const r = queue.pop()!;
      attached[r] = 1;
      const next = forward
        ? Array.from(graph.edgeTo.subarray(graph.edgeStart[r]!, graph.edgeStart[r + 1]!))
        : predecessors[r]!;
      for (const s of next)
        if (!seen[s] && inCell(s) && cellOf(s) === cellOf(r)) {
          seen[s] = 1;
          queue.push(s);
        }
    }
  }
  const detachedOf = new Float64Array(cells);
  let cellLaneKm = 0;
  for (let r = 0; r < roads.length; r++) {
    if (!inCell(r)) continue;
    cellLaneKm += laneKm(compiled, r);
    if (!attached[r]) detachedOf[cellOf(r)] += laneKm(compiled, r);
  }
  const detached = [...detachedOf].filter((v) => v > 0);
  const boundary = Array.from({ length: cells }, (_, c) => entries[c]! + exits[c]!);
  const worst = boundary.indexOf(Math.max(...boundary));
  const tables = Array.from({ length: cells }, (_, c) => entries[c]! * exits[c]!);
  const ordinaryRoads = roads.filter((r) => !corridor[r.idx]).length;
  return {
    levels: partition.levels.map((l) => l.count),
    cells,
    laneKm: quantiles([...laneKmOf].map((v) => round(v))),
    cutRoads: cut,
    cutShare: round(cut / ordinaryRoads, 3),
    cutAtPlain: round(cutPlain / Math.max(1, cut), 3),
    cutAtJoin: round(cutJoin / Math.max(1, cut), 3),
    unitsSplit,
    nestErrors,
    notStronglyConnected: disconnected,
    outsideLargestPartLaneKm: round(outside),
    outsideLargestPartShare: round(outside / Math.max(1e-9, ownLaneKm), 4),
    restPerCellLaneKm: rest.length ? quantiles(rest.map((v) => round(v, 2))) : null,
    secondPartLaneKm: restParts.length ? quantiles(restParts.map((v) => round(v, 2))) : null,
    cellsWithDetached: detached.length,
    detachedLaneKm: round(detached.reduce((a, b) => a + b, 0)),
    detachedShare: round(detached.reduce((a, b) => a + b, 0) / Math.max(1e-9, cellLaneKm), 4),
    detachedPerCellLaneKm: detached.length ? quantiles(detached.map((v) => round(v, 2))) : null,
    boundaryRoads: quantiles(boundary),
    mostBoundary: {
      cell: worst,
      entries: entries[worst],
      exits: exits[worst],
      laneKm: round(laneKmOf[worst]!),
    },
    tableEntries: quantiles(tables),
    corridorLaneKm: round(corridorLaneKm),
    ms: round(ms, 0),
  };
}

/** Cells in colours by id (golden-angle hues), corridor roads black, drawn node to node. */
function svg(compiled: CompiledCity, partition: CellPartition) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { pos } of compiled.nodes) {
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x);
    maxY = Math.max(maxY, pos.y);
  }
  const span = Math.max(maxX - minX, maxY - minY);
  const scale = 4000 / span;
  const w = Math.ceil((maxX - minX) * scale);
  const h = Math.ceil((maxY - minY) * scale);
  const point = (p: { x: number; y: number }) =>
    `${((p.x - minX) * scale).toFixed(1)},${((p.y - minY) * scale).toFixed(1)}`;
  const level = partition.levels[0]!;
  const byCell = new Map<number, string[]>();
  const corridor: string[] = [];
  const cuts: string[] = [];
  for (const road of compiled.roads) {
    const a = compiled.nodes[road.from]!.pos;
    const b = compiled.nodes[road.to]!.pos;
    const d = `M${point(a)}L${point(b)}`;
    if (partition.corridor[road.idx]) corridor.push(d);
    else {
      const cell = level.road[road.idx]!;
      if (!byCell.has(cell)) byCell.set(cell, []);
      byCell.get(cell)!.push(d);
      if (level.node[road.from] !== cell) cuts.push(`M${point(a)}h0`);
    }
  }
  const paths = [...byCell]
    .sort((x, y) => x[0] - y[0])
    .map(
      ([cell, ds]) =>
        `<path stroke="hsl(${(cell * 137.508) % 360},70%,${42 + (cell % 3) * 10}%)" d="${ds.join('')}"/>`,
    );
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<rect width="100%" height="100%" fill="#fff"/>`,
    `<g fill="none" stroke-width="1.6" stroke-linecap="round">${paths.join('')}</g>`,
    `<path fill="none" stroke="#000" stroke-width="2.6" d="${corridor.join('')}"/>`,
    `<path fill="none" stroke="#000" stroke-width="5" stroke-linecap="round" d="${cuts.join('')}"/>`,
    `</svg>`,
  ].join('\n');
}

const results: Record<string, unknown> = {};
for (const place of places) {
  let t0 = performance.now();
  const { core, tile } = await readArchive(place);
  const opened = await openProject(core, { tile });
  if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
  const result = compileWithoutWalk(opened.project.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const compiled = result.compiled;
  const compileS = (performance.now() - t0) / 1000;
  t0 = performance.now();
  const units = junctionUnits(compiled);
  const unitsMs = performance.now() - t0;
  const members = new Map<number, number[]>();
  for (let n = 0; n < units.length; n++) {
    const list = members.get(units[n]!);
    if (list) list.push(n);
    else members.set(units[n]!, [n]);
  }
  const unitLaneKm = new Map<number, number>();
  for (const road of compiled.roads)
    unitLaneKm.set(
      units[road.to]!,
      (unitLaneKm.get(units[road.to]!) ?? 0) + laneKm(compiled, road.idx),
    );
  const multi = [...members.values()].filter((list) => list.length > 1);
  // Units that hold no group member nor an airside crossing's road: the roundabout rings found.
  const airside = new Set(
    (compiled.airside?.crossings ?? []).flatMap((c) =>
      c.stops.map(({ lane }) => compiled.roads[compiled.lanes[lane]!.road]!.to),
    ),
  );
  const rings = multi.filter((list) =>
    list.every((n) => compiled.nodes[n]!.group === undefined && !airside.has(n)),
  );
  const diameter = (list: number[]) =>
    Math.max(
      ...list.flatMap((a) =>
        list.map((b) =>
          Math.hypot(
            compiled.nodes[a]!.pos.x - compiled.nodes[b]!.pos.x,
            compiled.nodes[a]!.pos.y - compiled.nodes[b]!.pos.y,
          ),
        ),
      ),
    );
  const biggest = [...unitLaneKm].sort((a, b) => b[1] - a[1])[0];
  let totalLaneKm = 0;
  for (const road of compiled.roads) totalLaneKm += laneKm(compiled, road.idx);
  const info = {
    nodes: compiled.nodes.length,
    roads: compiled.roads.length,
    laneKm: round(totalLaneKm),
    groups: compiled.groups?.length ?? 0,
    unitsOfSeveralNodes: multi.length,
    rings: rings.length,
    ringNodes: rings.length ? quantiles(rings.map((list) => list.length)) : null,
    ringDiameterM: rings.length ? quantiles(rings.map((list) => round(diameter(list)))) : null,
    biggestUnit: biggest && {
      nodes: members.get(biggest[0])!.length,
      laneKm: round(biggest[1]),
    },
    airsideCrossings: compiled.airside?.crossings.length ?? 0,
    compileS: round(compileS),
    unitsMs: round(unitsMs, 0),
  };
  log(`${place}: ${JSON.stringify(info)}`);
  const bySize: Record<string, unknown> = {};
  for (const size of sizes) {
    t0 = performance.now();
    const partition = partitionCells(compiled, { targetLaneKm: size });
    const ms = performance.now() - t0;
    const again = partitionCells(compiled, { targetLaneKm: size });
    const same = again.levels.every(
      (l, i) =>
        l.node.every((c, n) => c === partition.levels[i]!.node[n]) &&
        l.count === partition.levels[i]!.count,
    );
    const row = { ...report(compiled, partition, ms), deterministic: same };
    bySize[size] = row;
    log(`  ${size} lane-km: ${JSON.stringify(row)}`);
    writeFileSync(join(out, `${place}-${size}.svg`), svg(compiled, partition));
  }
  results[place] = { ...info, sizes: bySize };
}
writeFileSync(join(out, 'cells.json'), JSON.stringify(results, null, 2));
log(`wrote ${join(out, 'cells.json')}`);
process.exit(0);
