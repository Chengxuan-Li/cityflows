import { mkdirSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pointInPolygon } from '../../src/geo/polyline';
import { Class, classify } from '../../src/importers/lidar/classify';
import {
  averageTo,
  fitTo,
  groundGrid,
  groundSettings,
  nodeSurfaceAt,
  type NodeGrid,
} from '../../src/importers/lidar/ground';
import { hash01 } from '../../src/importers/lidar/roofs';
import { boxRing, readAreas, readCloud, readMasks, readProject } from './load';

// TASK-581 Phase 0: the drawn terrain against 20% of the LiDAR ground points, withheld, inside
// each development area: today's terrain, the LiDAR ground on the city grid's own nodes (option
// A, averaged and fitted), a 5 m city grid (option C) and finer node grids (option B). Every surface is drawn as the app
// draws terrain (triangles between nodes) and stored as the app stores it (decimetres; B also
// in centimetres).
//   node --experimental-strip-types --import ./bench/register.ts bench/lidar/ground.ts [area ...]
// The held-out area is refused: it is scored once, at the end (docs/tasks/TASK-581.md).

const projectFile = 'lidar-data/ithaca/ithaca.cityflows.json';
const extract = 'lidar-data/ithaca/ithaca-city.osm';
const MARGIN_M = 30;

const { city } = readProject(projectFile);
const masks = readMasks(city, extract);
const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const areas = readAreas().filter((a) =>
  wanted.length ? wanted.includes(a.name) : a.role === 'development',
);
if (areas.some((a) => a.role === 'held-out') && !process.argv.includes('--score-held-out'))
  throw new Error('The held-out area is scored once, at the end, with --score-held-out.');
mkdirSync('lidar-data/out', { recursive: true });

const terrain = city.terrain!;
const today = (() => {
  const binary = atob(terrain.heights);
  return Float64Array.from(
    { length: binary.length / 2 },
    (_, i) =>
      terrain.baseM +
      (((binary.charCodeAt(2 * i) | (binary.charCodeAt(2 * i + 1) << 8)) << 16) >> 16) / 10,
  );
})();

const quantile = (values: number[], q: number) =>
  values.length ? values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) * q)]! : NaN;
const r3 = (v: number) => (Number.isFinite(v) ? +v.toFixed(3) : null);
const stored = (z: Float64Array, step: number) =>
  Float64Array.from(z, (v) => terrain.baseM + Math.round((v - terrain.baseM) / step) * step);

const results = areas.map((area) => {
  const t0 = performance.now();
  const cloud = readCloud(city, area.name);
  const ring = boxRing(city, area.box);
  const { classes } = classify(cloud, masks);
  const held = (j: number) => hash01(j) < 0.2;
  const isGround = (j: number) => classes[j] === Class.ground;

  // The window: the area's box (in local metres) and a 30 m margin.
  const xs = ring.map((p) => p.x),
    ys = ring.map((p) => p.y);
  const window: [number, number, number, number] = [
    Math.floor(Math.min(...xs) - MARGIN_M),
    Math.floor(Math.min(...ys) - MARGIN_M),
    Math.ceil(Math.max(...xs) + MARGIN_M),
    Math.ceil(Math.max(...ys) + MARGIN_M),
  ];
  const fine = (cellM: number) =>
    groundGrid(cloud, (j) => isGround(j) && !held(j), window, { ...groundSettings, cellM });
  const b2 = fine(2),
    b1 = fine(1);

  // The city grid's nodes over the window.
  const c0 = Math.floor((window[0] - terrain.originM.x) / terrain.cellM),
    c1 = Math.ceil((window[2] - terrain.originM.x) / terrain.cellM),
    r0 = Math.floor((window[1] - terrain.originM.y) / terrain.cellM),
    r1 = Math.ceil((window[3] - terrain.originM.y) / terrain.cellM);
  const coarse = {
    x0: terrain.originM.x + c0 * terrain.cellM,
    y0: terrain.originM.y + r0 * terrain.cellM,
    cellM: terrain.cellM,
    cols: c1 - c0 + 1,
    rows: r1 - r0 + 1,
  };
  const todayZ = new Float64Array(coarse.cols * coarse.rows);
  for (let r = 0; r < coarse.rows; r++)
    for (let c = 0; c < coarse.cols; c++)
      todayZ[r * coarse.cols + c] = today[(r0 + r) * terrain.cols + c0 + c]!;
  const averaged = averageTo(b2, coarse);
  const fitted = fitTo(b2, coarse, averaged);
  const fill = (z: Float64Array) =>
    Float64Array.from(z, (v, k) => (Number.isNaN(v) ? todayZ[k]! : v));

  // Option C: the whole city grid at 5 m, on nodes aligned with today's.
  const five = {
    x0: coarse.x0,
    y0: coarse.y0,
    cellM: terrain.cellM / 2,
    cols: 2 * coarse.cols - 1,
    rows: 2 * coarse.rows - 1,
  };
  const fiveFitted = fitTo(b2, five, averageTo(b2, five));

  const surfaces: Record<string, NodeGrid> = {
    today: { ...coarse, z: todayZ },
    'A averaged, dm': { ...coarse, z: stored(fill(averaged), 0.1) },
    'A fitted, dm': { ...coarse, z: stored(fill(fitted), 0.1) },
    'C 5 m fitted, dm': {
      ...five,
      z: stored(
        Float64Array.from(fiveFitted, (v) => (Number.isNaN(v) ? terrain.baseM : v)),
        0.1,
      ),
    },
    'B 2 m, dm': { ...b2, z: stored(b2.z, 0.1) },
    'B 2 m, cm': { ...b2, z: stored(b2.z, 0.01) },
    'B 1 m, cm': { ...b1, z: stored(b1.z, 0.01) },
  };

  // The withheld ground points in the area, with the slope of the 2 m ground under each.
  const points: number[] = [];
  for (let j = 0; j < cloud.count; j++)
    if (isGround(j) && held(j) && pointInPolygon({ x: cloud.x[j]!, y: cloud.y[j]! }, ring))
      points.push(j);
  const slopeAt = (x: number, y: number) =>
    Math.hypot(
      nodeSurfaceAt(b2, x + 2, y) - nodeSurfaceAt(b2, x - 2, y),
      nodeSurfaceAt(b2, x, y + 2) - nodeSurfaceAt(b2, x, y - 2),
    ) / 4;
  const band = points.map((j) => {
    const s = slopeAt(cloud.x[j]!, cloud.y[j]!);
    return s < 0.05 ? 'under 5%' : s <= 0.15 ? '5 to 15%' : 'over 15%';
  });
  const bands = ['under 5%', '5 to 15%', 'over 15%'];
  const scores = Object.fromEntries(
    Object.entries(surfaces).map(([name, grid]) => {
      const errors = points.map((j) =>
        Math.abs(cloud.z[j]! - nodeSurfaceAt(grid, cloud.x[j]!, cloud.y[j]!)),
      );
      const signed = points.map((j) => cloud.z[j]! - nodeSurfaceAt(grid, cloud.x[j]!, cloud.y[j]!));
      return [
        name,
        {
          median: r3(quantile(errors, 0.5)),
          p90: r3(quantile(errors, 0.9)),
          bias: r3(quantile(signed, 0.5)),
          bySlope: Object.fromEntries(
            bands.map((b) => {
              const e = errors.filter((_, k) => band[k] === b);
              return [
                b,
                { points: e.length, median: r3(quantile(e, 0.5)), p90: r3(quantile(e, 0.9)) },
              ];
            }),
          ),
        },
      ];
    }),
  );
  const measured = (g: { measured: Uint8Array }) =>
    +((100 * g.measured.reduce((s, v) => s + v, 0)) / g.measured.length).toFixed(1);
  const bytes = (g: NodeGrid) => Math.ceil((g.cols * g.rows * 2) / 3) * 4;
  const result = {
    area: area.name,
    role: area.role,
    heldGroundPoints: points.length,
    window: { widthM: window[2] - window[0], heightM: window[3] - window[1] },
    measuredNodes: { '2 m': measured(b2), '1 m': measured(b1) },
    patchBytes: { '2 m': bytes(b2), '1 m': bytes(b1) },
    scores,
    seconds: +((performance.now() - t0) / 1000).toFixed(1),
  };
  writeFileSync(`lidar-data/out/ground-${area.name}.json`, JSON.stringify(result, null, 1));
  console.log(JSON.stringify(result));
  return result;
});

console.log('\narea         surface          median   p90    bias   (over 15%: median p90)');
for (const r of results)
  for (const [name, s] of Object.entries(r.scores))
    console.log(
      r.area.padEnd(12),
      name.padEnd(16),
      String(s.median).padStart(6),
      String(s.p90).padStart(6),
      String(s.bias).padStart(6),
      '  ',
      String(s.bySlope['over 15%']!.median).padStart(6),
      String(s.bySlope['over 15%']!.p90).padStart(6),
    );
