import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gzipSync } from 'node:zlib';
import { pointAtDistance } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { directions } from '../src/network/trains';
import { placeStationFurniture } from '../src/render/station-furniture';
import { paintedCity } from '../src/render/road-paint';
import { cityHeights } from '../src/render3d/heights';
import { buildRailSteps, railElevation } from '../src/render3d/rail';
import { finish } from '../src/render3d/steps';
import { trackRise } from '../src/render3d/track-rise';
import type { UnitRail } from '../src/tiled/layers/trains/network';
import { open } from './tiles-build-3d';

// TASK-578: one unit's rail for the region's network (bench/a2-trains.ts `rail`): its compiled
// tracks clipped to the unit's square, each piece with the rail top's height as the unit's 3D view
// draws it (render3d/rail.ts `railElevation` plus track-rise.ts), its preferred direction
// (network/trains.ts `directions`), the moves at its switches inside the square, its platforms,
// tram stops and the departure boards' places (render/station-furniture.ts).
//
//   node --max-old-space-size=24000 --experimental-transform-types --import ./bench/register.ts \
//     bench/a2-trains-rail.ts <project dir> <out .json.gz>

const STEP_M = 5;
const round = (v: number, d = 100) => Math.round(v * d) / d;

/** The parts of `line` inside the square [minX, maxX) x [minY, maxY), with their distances along
 * the line: Liang-Barsky on each segment. */
export function clipLine(
  line: readonly Vec2[],
  cumulative: ArrayLike<number>,
  sq: { minX: number; minY: number; maxX: number; maxY: number },
): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let open: { from: number; to: number } | null = null;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    let t0 = 0,
      t1 = 1;
    const edge = (p: number, q: number) => {
      if (p === 0) return q >= 0;
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
      return true;
    };
    const inside =
      edge(-dx, a.x - sq.minX) &&
      edge(dx, sq.maxX - a.x) &&
      edge(-dy, a.y - sq.minY) &&
      edge(dy, sq.maxY - a.y) &&
      t1 > t0;
    const s0 = cumulative[i - 1]!,
      len = cumulative[i]! - s0;
    if (!inside) {
      if (open) out.push(open);
      open = null;
      continue;
    }
    const from = s0 + t0 * len,
      to = s0 + t1 * len;
    if (open && Math.abs(open.to - from) < 1e-9) open.to = to;
    else {
      if (open) out.push(open);
      open = { from, to };
    }
    if (t1 < 1) {
      out.push(open);
      open = null;
    }
  }
  if (open) out.push(open);
  return out.filter((p) => p.to - p.from > 1e-6);
}

async function main() {
  const [dir, outFile] = process.argv.slice(2);
  if (!dir || !outFile) throw new Error('usage: a2-trains-rail.ts <project dir> <out .json.gz>');
  const t0 = performance.now();
  const shard = JSON.parse(readFileSync(`${dir}/shard.json`, 'utf8')) as {
    unit: string;
    square: { minX: number; minY: number; maxX: number; maxY: number };
  };
  const sq = shard.square;
  const { compiled, source } = await open(shard.unit, dir);
  const rail = compiled.rail;
  const tOpen = performance.now();
  const result: UnitRail = {
    unit: shard.unit,
    square: sq,
    pieces: [],
    moves: [],
    platforms: [],
    tramStops: [],
    boards: [],
  };
  if (rail) {
    const heights = cityHeights(paintedCity(compiled), source);
    const built = finish(buildRailSteps(compiled, source, heights));
    const railH = built.heights!;
    const rise = trackRise(compiled, railH);
    const allowed = directions(rail);
    const inSquare = (p: Vec2) =>
      p.x >= sq.minX && p.x < sq.maxX && p.y >= sq.minY && p.y < sq.maxY;
    const nodeKey = (n: number) => {
      const node = rail.nodes[n]!;
      return node.osmId !== undefined
        ? `o${node.osmId}`
        : `p${round(node.pos.x, 10)},${round(node.pos.y, 10)}`;
    };
    for (const t of rail.tracks) {
      for (const part of clipLine(t.line, t.cumulative, sq)) {
        // Every vertex inside the part, and points every STEP_M between them.
        const at: number[] = [part.from];
        for (let i = 0; i < t.line.length; i++) {
          const s = t.cumulative[i]!;
          if (s > part.from + 1e-6 && s < part.to - 1e-6) at.push(s);
        }
        at.push(part.to);
        const dense: number[] = [];
        for (let i = 0; i < at.length; i++) {
          dense.push(at[i]!);
          if (i + 1 < at.length) {
            const n = Math.floor((at[i + 1]! - at[i]!) / STEP_M);
            for (let k = 1; k < n; k++)
              dense.push(at[i]! + ((at[i + 1]! - at[i]!) * k) / Math.max(n, 1));
          }
        }
        const xs: number[] = [],
          ys: number[] = [],
          zs: number[] = [];
        for (const s of dense) {
          const p = pointAtDistance(t.line, t.cumulative, s);
          xs.push(round(p.x));
          ys.push(round(p.y));
          zs.push(round(railElevation(heights, railH, t, s, p) + rise(t.idx, s)));
        }
        const startsAtNode = part.from < 1e-6,
          endsAtNode = part.to > t.lengthM - 1e-6;
        result.pieces.push({
          track: t.id,
          kind: t.kind,
          layer: t.layer,
          grade: railH.grades[t.idx]!,
          service: t.service,
          dir: allowed[t.idx]!,
          maxSpeedMps: t.maxSpeedMps,
          from: startsAtNode ? nodeKey(t.fromNode) : null,
          to: endsAtNode ? nodeKey(t.toNode) : null,
          fromM: round(part.from, 1000),
          toM: round(part.to, 1000),
          lengthM: t.lengthM,
          xs,
          ys,
          zs,
        });
      }
    }
    // The legal moves at the switches inside the square, by track id.
    for (const c of rail.connections) {
      const node = rail.nodes[c.node]!;
      if (!inSquare(node.pos)) continue;
      if (c.from > c.to) continue;
      result.moves.push([nodeKey(c.node), rail.tracks[c.from]!.id, rail.tracks[c.to]!.id]);
    }
    const centre = (points: readonly Vec2[]) => ({
      x: points.reduce((s, p) => s + p.x, 0) / points.length,
      y: points.reduce((s, p) => s + p.y, 0) / points.length,
    });
    for (const p of rail.platforms) {
      const points =
        p.shape.kind === 'point'
          ? [p.shape.pos]
          : p.shape.kind === 'line'
            ? p.shape.line
            : p.shape.ring.slice(0, -1);
      const c = centre(points);
      if (!inSquare(c)) continue;
      result.platforms.push({
        id: p.id,
        name: p.name,
        ref: p.ref,
        mode: p.mode,
        tracks: p.tracks,
        x: round(c.x),
        y: round(c.y),
        points: points.map((q) => [round(q.x), round(q.y)]),
      });
    }
    for (const s of rail.tramStops ?? []) {
      if (!s.halts.length) continue;
      const c = centre(s.halts.map((h) => h.pos));
      if (!inSquare(c)) continue;
      result.tramStops.push({
        id: s.id,
        name: s.name,
        lines: s.lines,
        halts: s.halts.map((h) => ({ track: h.track, x: round(h.pos.x), y: round(h.pos.y) })),
      });
    }
    const furniture = placeStationFurniture(compiled, source);
    for (const p of furniture.platforms)
      if (p.display && inSquare(p.display))
        result.boards.push({
          platform: p.platform,
          name: p.name,
          ref: p.ref,
          x: p.display.x,
          y: p.display.y,
        });
  }
  writeFileSync(outFile, gzipSync(JSON.stringify(result)));
  console.info(
    `${shard.unit}: opened in ${Math.round((tOpen - t0) / 1000)} s, ${result.pieces.length} pieces, ${result.moves.length} moves, ${result.platforms.length} platforms, ${result.tramStops.length} tram stops, ${result.boards.length} boards in ${Math.round((performance.now() - t0) / 1000)} s`,
  );
}

if (process.argv[1]?.endsWith('a2-trains-rail.ts')) await main();
