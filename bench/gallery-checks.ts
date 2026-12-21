import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { decodeLayerTile } from '../src/tiled/layers/format';

// Gallery checks (docs/decisions/2026-12-20-large-regions-plan.md, stage 2): automatic checks on
// a sample's built tiles, beside the pictures the owner looks at.
// - seams: along every edge two neighbouring tiles of a layer share, per mesh, the height of one
//   tile's edge vertices against the same mesh's edge in the other tile (linear along its edge
//   segments), and the edge points on one side the other does not cover. A mesh whose pieces go
//   whole to one tile (sidewalks) shows uncovered points by design; a cut mesh should show none.
// Usage:
//   node --experimental-transform-types --import ./bench/register.ts bench/gallery-checks.ts \
//     <tiles dir> [--layers ground-near,street]

type EdgePoint = { along: number; y: number };
type Edge = { segments: [EdgePoint, EdgePoint][] };

const EPS = 1 / 512;

function readTile(path: string) {
  return decodeLayerTile(new Uint8Array(gunzipSync(readFileSync(path))));
}

type Sides = Record<'w' | 'e' | 's' | 'n', Edge>;

/** Per mesh and tile side, the triangle edges lying on it (both ends on the side line). */
function sideEdges(path: string, tileM: number) {
  const tile = readTile(path);
  const byMesh: Record<string, Sides> = {};
  for (const [name, mesh] of Object.entries(tile.meshes)) {
    const sides: Sides = {
      w: { segments: [] },
      e: { segments: [] },
      s: { segments: [] },
      n: { segments: [] },
    };
    byMesh[name] = sides;
    const p = mesh.attributes.position?.array as Float32Array | undefined;
    if (!p) continue;
    const index = mesh.index;
    const count = index ? index.length : p.length / 3;
    const at = (k: number) => (index ? index[k]! : k);
    for (let t = 0; t + 2 < count; t += 3) {
      for (const [a, b] of [
        [at(t), at(t + 1)],
        [at(t + 1), at(t + 2)],
        [at(t + 2), at(t)],
      ] as const) {
        const ax = p[a * 3]!,
          ay = p[a * 3 + 1]!,
          az = p[a * 3 + 2]!;
        const bx = p[b * 3]!,
          by = p[b * 3 + 1]!,
          bz = p[b * 3 + 2]!;
        const put = (side: keyof typeof sides, ua: number, ub: number) =>
          sides[side].segments.push(
            ua <= ub
              ? [
                  { along: ua, y: ay },
                  { along: ub, y: by },
                ]
              : [
                  { along: ub, y: by },
                  { along: ua, y: ay },
                ],
          );
        if (Math.abs(ax) < EPS && Math.abs(bx) < EPS && az !== bz) put('w', az, bz);
        if (Math.abs(ax - tileM) < EPS && Math.abs(bx - tileM) < EPS && az !== bz) put('e', az, bz);
        if (Math.abs(az) < EPS && Math.abs(bz) < EPS && ax !== bx) put('s', ax, bx);
        if (Math.abs(az - tileM) < EPS && Math.abs(bz - tileM) < EPS && ax !== bx) put('n', ax, bx);
      }
    }
  }
  return byMesh;
}

/** The step from `y` to the nearest height `edge` has at `along` (several where a wall or a
 * lowered area meets the line), or undefined where no segment covers it. */
function stepAt(edge: Edge, along: number, y: number) {
  let best: number | undefined;
  for (const [a, b] of edge.segments) {
    if (along < a.along - EPS || along > b.along + EPS) continue;
    const f = b.along === a.along ? 0 : (along - a.along) / (b.along - a.along);
    const here = a.y + (b.y - a.y) * Math.min(1, Math.max(0, f));
    const step = Math.abs(here - y);
    best = best === undefined ? step : Math.min(best, step);
  }
  return best;
}

function compare(a: Edge, b: Edge) {
  let worst = 0,
    points = 0,
    uncovered = 0;
  for (const segment of a.segments)
    for (const point of segment) {
      const step = stepAt(b, point.along, point.y);
      if (step === undefined) {
        uncovered++;
        continue;
      }
      points++;
      worst = Math.max(worst, step);
    }
  return { worst, points, uncovered };
}

type MeshSeams = {
  pairs: number;
  points: number;
  uncovered: number;
  worstM: number;
  worstAt: string;
};

function seams(dir: string, layer: string) {
  const manifest = JSON.parse(readFileSync(`${dir}/layers/${layer}/manifest.json`, 'utf8')) as {
    tileM: number;
    tiles: Record<string, unknown>;
  };
  const keys = Object.keys(manifest.tiles);
  const file = (key: string) => `${dir}/layers/${layer}/${key}.bin.gz`;
  const cache = new Map<string, ReturnType<typeof sideEdges>>();
  const edges = (key: string) => {
    if (!cache.has(key)) cache.set(key, sideEdges(file(key), manifest.tileM));
    return cache.get(key)!;
  };
  const byMesh: Record<string, MeshSeams> = {};
  for (const key of keys) {
    if (!existsSync(file(key))) continue;
    const sep = key.includes('-') ? '-' : '_';
    const [i, j] = key.split(sep).map(Number) as [number, number];
    for (const [di, dj, mine, theirs] of [
      [1, 0, 'e', 'w'],
      [0, 1, 'n', 's'],
    ] as const) {
      const other = `${i + di}${sep}${j + dj}`;
      if (!keys.includes(other) || !existsSync(file(other))) continue;
      const here = edges(key),
        there = edges(other);
      for (const mesh of new Set([...Object.keys(here), ...Object.keys(there)])) {
        const a = here[mesh]?.[mine] ?? { segments: [] },
          b = there[mesh]?.[theirs] ?? { segments: [] };
        if (!a.segments.length && !b.segments.length) continue;
        const r = (byMesh[mesh] ??= { pairs: 0, points: 0, uncovered: 0, worstM: 0, worstAt: '' });
        r.pairs++;
        for (const [x, y] of [
          [a, b],
          [b, a],
        ] as const) {
          const c = compare(x, y);
          r.points += c.points;
          r.uncovered += c.uncovered;
          if (c.worst > r.worstM) {
            r.worstM = c.worst;
            r.worstAt = `${key}|${other}`;
          }
        }
      }
    }
  }
  return { layer, tiles: keys.length, byMesh };
}

function main() {
  const args = process.argv.slice(2);
  const dir = args[0]!.replace(/[\\/]+$/, '');
  const at = args.indexOf('--layers');
  const layers =
    at >= 0
      ? args[at + 1]!.split(',')
      : readdirSync(`${dir}/layers`).filter((l) => existsSync(`${dir}/layers/${l}/manifest.json`));
  for (const layer of layers) {
    const r = seams(dir, layer);
    console.info(`${r.layer} (${r.tiles} tiles)`);
    for (const [mesh, m] of Object.entries(r.byMesh))
      console.info(
        `  ${mesh.padEnd(16)} pairs ${String(m.pairs).padStart(3)}  points ${String(m.points).padStart(6)}  ` +
          `uncovered ${String(m.uncovered).padStart(5)}  worst step ${m.worstM.toFixed(3)} m` +
          (m.worstAt ? ` (${m.worstAt})` : ''),
      );
  }
}

main();
