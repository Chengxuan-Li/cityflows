import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createTerrain } from '../src/render3d/terrain';
import type { City } from '../src/schema';
import { decodeLayerTile } from '../src/tiled/layers/format';
// TASK-736: meshoptimizer's index codec, for the stepped meshes.
import './meshopt';

// Gallery checks (docs/decisions/2026-12-20-large-regions-plan.md, stage 2): automatic checks on
// a sample's built tiles, beside the pictures the owner looks at.
// - seams: along every edge two neighbouring tiles of a layer share, per mesh, the height of one
//   tile's edge vertices against the same mesh's edge in the other tile (linear along its edge
//   segments), and the edge points on one side the other does not cover. A mesh whose pieces go
//   whole to one tile (sidewalks) shows uncovered points by design; a cut mesh should show none.
// - budget (--area <km²>): the host's bytes by kind and per km².
// - built twice (--twin <dir>): a second build of the same place, file for file.
// - on the ground (--project <dir>): the layers' instanced things against the terrain under them.
// Usage:
//   node --experimental-transform-types --import ./bench/register.ts bench/gallery-checks.ts \
//     <tiles dir> [--layers ground-near,street] [--area 4] [--twin <dir>] [--project <dir>]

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

/** Every file under `dir`, relative, sorted. */
function filesUnder(dir: string, prefix = ''): string[] {
  return readdirSync(`${dir}/${prefix}`, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory() ? filesUnder(dir, `${prefix}${e.name}/`) : [`${prefix}${e.name}`],
    )
    .sort();
}

/** Bytes on the host by kind (3d, far, core, map, cells, each layer), and per km² of `areaKm2`. */
function budget(dir: string, areaKm2: number) {
  const kinds: Record<string, number> = {};
  let total = 0;
  for (const file of filesUnder(dir)) {
    const bytes = statSync(`${dir}/${file}`).size;
    const parts = file.split('/');
    const kind = parts[0] === 'layers' ? parts[1]! : parts.length > 1 ? parts[0]! : 'core';
    kinds[kind] = (kinds[kind] ?? 0) + bytes;
    total += bytes;
  }
  console.info(
    `budget: ${(total / 1e6).toFixed(2)} MB on ${areaKm2} km², ${(total / 1e6 / areaKm2).toFixed(2)} MB/km²`,
  );
  for (const [kind, bytes] of Object.entries(kinds).sort((a, b) => b[1] - a[1]))
    console.info(`  ${kind.padEnd(16)} ${(bytes / 1e6).toFixed(2).padStart(7)} MB`);
}

/** The same build twice: every file the same bytes, the manifests the same but for their build
 * times (`ms`). */
function twins(dir: string, twin: string) {
  const a = filesUnder(dir),
    b = new Set(filesUnder(twin));
  const differ: string[] = [],
    missing = a.filter((f) => !b.has(f)),
    extra = [...b].filter((f) => !a.includes(f));
  let same = 0,
    timesOnly = 0;
  const withoutTimes = (path: string) =>
    JSON.stringify(JSON.parse(readFileSync(path, 'utf8')), (k, v: unknown) =>
      k === 'ms' ? undefined : v,
    );
  for (const file of a) {
    if (!b.has(file)) continue;
    const x = readFileSync(`${dir}/${file}`),
      y = readFileSync(`${twin}/${file}`);
    if (x.equals(y)) same++;
    else if (
      file.endsWith('.json') &&
      withoutTimes(`${dir}/${file}`) === withoutTimes(`${twin}/${file}`)
    )
      timesOnly++;
    else differ.push(file);
  }
  console.info(
    `built twice: ${a.length} files, ${same} identical, ${timesOnly} manifests differing in build times only, ` +
      `${differ.length} differing, ${missing.length} missing, ${extra.length} extra`,
  );
  for (const f of [...differ, ...missing, ...extra].slice(0, 20)) console.info(`  ${f}`);
}

/** Instanced things against the ground: each instance's base height (its `p.y`) against the
 * terrain grid's bilinear height under it (`createTerrain`'s `groundAt`, the ungraded grid), per
 * layer and set. Things on bridges, roofs and graded road beds stand off the grid by design; the
 * share far off and the worst are what to look at. */
function onGround(dir: string, projectDir: string) {
  const project = JSON.parse(
    gunzipSync(readFileSync(`${projectDir}/core.cityflows.json.gz`)).toString('utf8'),
  ) as { city: City };
  if (!project.city.terrain) {
    console.info('on the ground: the place is flat');
    return;
  }
  const terrain = createTerrain(project.city.terrain);
  for (const layer of readdirSync(`${dir}/layers`)) {
    const path = `${dir}/layers/${layer}/manifest.json`;
    if (!existsSync(path)) continue;
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { tiles: Record<string, unknown> };
    const sets: Record<string, { dy: number[]; at: string[] }> = {};
    for (const key of Object.keys(manifest.tiles)) {
      const file = `${dir}/layers/${layer}/${key}.bin.gz`;
      if (!existsSync(file)) continue;
      const tile = readTile(file);
      const { x: x0, z: z0 } = tile.origin;
      for (const [name, set] of Object.entries(tile.instances)) {
        const p = set.p?.array;
        if (!p) continue;
        const s = (sets[name] ??= { dy: [], at: [] });
        for (let k = 0; k + 2 < p.length; k += 3) {
          const x = x0 + p[k]!,
            z = z0 + p[k + 2]!;
          s.dy.push(p[k + 1]! - terrain.groundAt(x, z));
          s.at.push(`${x.toFixed(0)},${z.toFixed(0)}`);
        }
      }
    }
    // A set's instances stand at its own height over the ground (a pole's middle, a lamp's head):
    // its median. What stands off that by more than 1 or 3 m is off the ground (or on a bridge).
    for (const [name, s] of Object.entries(sets)) {
      const sorted = [...s.dy].sort((a, b) => a - b);
      const median = sorted[sorted.length >> 1]!;
      // Sets whose `p` is no place on the ground (rail-near's pieces) say nothing here.
      if (Math.abs(median) > 100) continue;
      let off1 = 0,
        off3 = 0,
        worst = 0;
      s.dy.forEach((dy, k) => {
        const off = dy - median;
        if (Math.abs(off) > 1) off1++;
        if (Math.abs(off) > 3) off3++;
        if (Math.abs(off) > Math.abs(s.dy[worst]! - median)) worst = k;
      });
      console.info(
        `on the ground: ${`${layer}/${name}`.padEnd(26)} ${String(s.dy.length).padStart(6)} things at ` +
          `${median.toFixed(1)} m; ${((100 * off1) / s.dy.length).toFixed(1)}% over 1 m off that, ` +
          `${((100 * off3) / s.dy.length).toFixed(1)}% over 3 m; worst ${(s.dy[worst]! - median).toFixed(1)} m at ${s.at[worst]}`,
      );
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  const dir = args[0]!.replace(/[\\/]+$/, '');
  const option = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? undefined : args[at + 1];
  };
  const layers =
    option('layers')?.split(',') ??
    readdirSync(`${dir}/layers`).filter((l) => existsSync(`${dir}/layers/${l}/manifest.json`));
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
  const area = option('area');
  if (area) budget(dir, Number(area));
  const twin = option('twin');
  if (twin) twins(dir, twin.replace(/[\\/]+$/, ''));
  const project = option('project');
  if (project) onGround(dir, project.replace(/[\\/]+$/, ''));
}

main();
