import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { applyLidar } from '../../src/importers/lidar/apply';
import {
  Class,
  classify,
  classifySettings,
  gridAt,
  type Cloud,
  type Grid,
} from '../../src/importers/lidar/classify';
import {
  extraCreasesOf,
  fitBuilding,
  hash01,
  plateau,
  registration,
  roofed,
  roofSettings,
  surfaceAt,
  surfaceOf,
  type BuildingFit,
} from '../../src/importers/lidar/roofs';
import { groundGrid, insetBox, terrainInset } from '../../src/importers/lidar/ground';
import { placeScores, type PlaceInput } from './place';
import { canopyScores, closeCanopy } from './canopy';
import { findCrowns, treeSettings, type Crown } from '../../src/importers/lidar/trees';
import type { TerrainInset } from '../../src/schema';
import { openProject } from '../../src/project/open';
import { saveProjectJson } from '../../src/project/save';
import { buildRoof } from '../../src/render3d/roofs';
import { buildingHeightM } from '../../src/render/building-height';
import type { ContextAreaFeature, RoofShape } from '../../src/schema';
import {
  boxRing,
  localToUtm,
  osmRoofTags,
  readAreas,
  readCloud,
  readMasks,
  readProject,
  referenceHeights,
  SOURCE,
  type Area,
} from './load';

// TASK-580: the LiDAR pipeline on the test areas, its evaluation, and the city with the LiDAR
// (docs/tasks/TASK-580.md).
//   node --experimental-transform-types --import ./bench/register.ts bench/lidar/run.ts [area ...]
//     [--no-write] [--with-held-out]
// Reads lidar-data/ithaca/ithaca.cityflows.json, its OSM extract and lidar-data/<area>.las. The
// reference heights (scoring only, never copied) come from
// ../Gheospatial/Examples/IthacaFootprintData.geojson or CITYFLOWS_REFERENCE. Writes
// lidar-data/out/<area>.json (the scores) and, when no area is named (the development areas,
// and the held-out one with --with-held-out), lidar-data/ithaca/ithaca-lidar.cityflows.json.

const projectFile = 'lidar-data/ithaca/ithaca.cityflows.json';
const extract = 'lidar-data/ithaca/ithaca-city.osm';
const referenceFile =
  process.env.CITYFLOWS_REFERENCE ?? '../Gheospatial/Examples/IthacaFootprintData.geojson';
const TILE_M = 320,
  MARGIN_M = 108;
// Settings for tuning on the development areas: CITYFLOWS_LIDAR='{"roof":{"planeCost":0.004}}'.
const tuning = JSON.parse(process.env.CITYFLOWS_LIDAR ?? '{}') as {
  classify?: Partial<typeof classifySettings>;
  roof?: Partial<typeof roofSettings>;
  tree?: Partial<typeof treeSettings>;
  /** TASK-582: drop crowns centred inside a mapped footprint (default on). */
  footprint?: boolean;
  /** TASK-586: how far past its box an area's roofs and crowns are fitted, metres (0: the box). */
  fitPadM?: number;
};
// TASK-586: the surveys are fetched 110 m past their boxes (fetch_ept.py --pad); fitting to 90 m
// leaves 20 m of survey as classification context beyond the farthest fitted centre.
const fitPadM = tuning.fitPadM ?? 90;
/** TASK-586: buildings already fitted by an earlier area, so that each is fitted once. */
const claimed = new Set<number>();
const settings = {
  classify: { ...classifySettings, ...tuning.classify },
  roof: { ...roofSettings, ...tuning.roof },
  tree: { ...treeSettings, ...tuning.tree },
};

/** How far a point lies from the nearest footprint (0 inside, Infinity beyond 3 m), with a 20 m
 * bucket index. */
function footprintTest(rings: Vec2[][]) {
  const B = 20,
    REACH = 3;
  const buckets = new Map<string, Vec2[][]>();
  for (const open of rings) {
    const first = open[0]!,
      last = open[open.length - 1]!;
    const ring = first.x === last.x && first.y === last.y ? open : [...open, first];
    const xs = ring.map((q) => q.x),
      ys = ring.map((q) => q.y);
    for (
      let bx = Math.floor((Math.min(...xs) - REACH) / B);
      bx <= Math.floor((Math.max(...xs) + REACH) / B);
      bx++
    )
      for (
        let by = Math.floor((Math.min(...ys) - REACH) / B);
        by <= Math.floor((Math.max(...ys) + REACH) / B);
        by++
      ) {
        const k = `${bx},${by}`;
        const list = buckets.get(k);
        if (list) list.push(ring);
        else buckets.set(k, [ring]);
      }
  }
  return (p: Vec2) => {
    let best = Infinity;
    for (const ring of buckets.get(`${Math.floor(p.x / B)},${Math.floor(p.y / B)}`) ?? []) {
      if (pointInPolygon(p, ring)) return 0;
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1]!,
          b = ring[i]!;
        const dx = b.x - a.x,
          dy = b.y - a.y;
        const t = Math.max(
          0,
          Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
        );
        best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
      }
    }
    return best <= REACH ? best : Infinity;
  };
}

const { city } = readProject(projectFile);
const masks = readMasks(city, extract);
const reference = referenceHeights(city, referenceFile, 'BldgHeight_M_ESL');
const tags = osmRoofTags(city, extract);
const args = process.argv.slice(2);
const wanted = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--audit');
// TASK-581: the held-out area only with --with-held-out (its final, frozen run).
const areas = readAreas().filter((a) =>
  wanted.length
    ? wanted.includes(a.name)
    : a.role === 'development' || args.includes('--with-held-out'),
);
const features = city.context!.features;
mkdirSync('lidar-data/out', { recursive: true });

const pct = (a: number, b: number) => (b ? +((100 * a) / b).toFixed(1) : null);
const median = (values: number[]) =>
  values.length ? values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) / 2)]! : NaN;
const quantile = (values: number[], q: number) =>
  values.length ? values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) * q)]! : NaN;
const r2 = (v: number) => (Number.isFinite(v) ? +v.toFixed(2) : null);
const ringArea = (ring: readonly Vec2[]) =>
  Math.abs(
    ring.reduce(
      (s, a, i) => s + a.x * ring[(i + 1) % ring.length]!.y - ring[(i + 1) % ring.length]!.x * a.y,
      0,
    ),
  ) / 2;
const centreOf = (ring: Vec2[]) => {
  const open = ring.slice(0, -1);
  return {
    x: open.reduce((s, p) => s + p.x, 0) / open.length,
    y: open.reduce((s, p) => s + p.y, 0) / open.length,
  };
};

// Which buildings OSM gives a roof shape or a height: the tagged way's nodes lie on the outline.
const osmShape = new Map<number, RoofShape>();
const osmHeight = new Set<number>();
features.forEach((f, i) => {
  if (f.kind !== 'area' || f.class !== 'building') return;
  const outer = f.rings[0]!;
  const centre = centreOf(outer);
  for (const t of tags) {
    if (t.at.length < 3 || !pointInPolygon(centre, [...t.at, t.at[0]!])) continue;
    if (Math.abs(ringArea([...t.at, t.at[0]!]) - ringArea(outer)) > 0.25 * ringArea(outer))
      continue;
    if (t.shape && f.roof?.shape) osmShape.set(i, f.roof.shape);
    if (t.height && f.heightM !== undefined) osmHeight.add(i);
  }
});

/** Classifies the cloud whole when it fits a tile and its margin, else in 320 m tiles with a
 * 108 m margin (Gheospatial's), each point labelled by the tile it lies in. */
function classifyTiled(cloud: Cloud) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let i = 0; i < cloud.count; i++) {
    x0 = Math.min(x0, cloud.x[i]!);
    x1 = Math.max(x1, cloud.x[i]!);
    y0 = Math.min(y0, cloud.y[i]!);
    y1 = Math.max(y1, cloud.y[i]!);
  }
  if (Math.max(x1 - x0, y1 - y0) <= TILE_M + 2 * MARGIN_M)
    return [classify(cloud, masks, settings.classify)];
  const classes = new Uint8Array(cloud.count),
    ourGround = new Uint8Array(cloud.count);
  const parts = [];
  for (let ty = y0; ty < y1; ty += TILE_M)
    for (let tx = x0; tx < x1; tx += TILE_M) {
      const pick: number[] = [];
      for (let i = 0; i < cloud.count; i++)
        if (
          cloud.x[i]! >= tx - MARGIN_M &&
          cloud.x[i]! < tx + TILE_M + MARGIN_M &&
          cloud.y[i]! >= ty - MARGIN_M &&
          cloud.y[i]! < ty + TILE_M + MARGIN_M
        )
          pick.push(i);
      const sub: Cloud = {
        count: pick.length,
        x: Float64Array.from(pick, (i) => cloud.x[i]!),
        y: Float64Array.from(pick, (i) => cloud.y[i]!),
        z: Float64Array.from(pick, (i) => cloud.z[i]!),
        numberOfReturns: Uint8Array.from(pick, (i) => cloud.numberOfReturns[i]!),
        ...(cloud.returnNumber && {
          returnNumber: Uint8Array.from(pick, (i) => cloud.returnNumber![i]!),
        }),
        survey: Uint8Array.from(pick, (i) => cloud.survey[i]!),
      };
      const part = classify(sub, masks, settings.classify);
      pick.forEach((i, k) => {
        if (
          cloud.x[i]! < tx ||
          cloud.x[i]! >= tx + TILE_M ||
          cloud.y[i]! < ty ||
          cloud.y[i]! >= ty + TILE_M
        )
          return;
        classes[i] = part.classes[k]!;
        ourGround[i] = part.ourGround[k]!;
      });
      parts.push(part);
    }
  return parts.map((p, k) => (k ? p : { ...p, classes, ourGround }));
}

/** Point indices in 8 m buckets, for the points near an outline. */
function bucketIndex(cloud: Cloud) {
  const cells = new Map<number, number[]>();
  const key = (cx: number, cy: number) => cx * 100003 + cy;
  for (let i = 0; i < cloud.count; i++) {
    const k = key(Math.floor(cloud.x[i]! / 8), Math.floor(cloud.y[i]! / 8));
    let list = cells.get(k);
    if (!list) cells.set(k, (list = []));
    list.push(i);
  }
  return (ring: Vec2[], reach = 0) => {
    const xs = ring.map((p) => p.x),
      ys = ring.map((p) => p.y);
    const out: number[] = [];
    for (
      let cy = Math.floor((Math.min(...ys) - reach) / 8);
      cy <= Math.floor((Math.max(...ys) + reach) / 8);
      cy++
    )
      for (
        let cx = Math.floor((Math.min(...xs) - reach) / 8);
        cx <= Math.floor((Math.max(...xs) + reach) / 8);
        cx++
      )
        out.push(...(cells.get(key(cx, cy)) ?? []));
    return out;
  };
}

/** The share of an outline's 1 m cells holding a point of `cls`. */
function cellShare(
  ring: Vec2[],
  cloud: Cloud,
  classes: Uint8Array,
  members: number[],
  cls: number,
) {
  const xs = ring.map((p) => p.x),
    ys = ring.map((p) => p.y);
  const x0 = Math.floor(Math.min(...xs)),
    y0 = Math.floor(Math.min(...ys));
  const cols = Math.ceil(Math.max(...xs)) - x0,
    rows = Math.ceil(Math.max(...ys)) - y0;
  const hit = new Uint8Array(cols * rows);
  for (const j of members)
    if (classes[j] === cls) {
      const c = Math.floor(cloud.x[j]! - x0),
        r = Math.floor(cloud.y[j]! - y0);
      if (c >= 0 && c < cols && r >= 0 && r < rows) hit[r * cols + c] = 1;
    }
  let inside = 0,
    covered = 0;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      if (pointInPolygon({ x: x0 + c + 0.5, y: y0 + r + 0.5 }, ring)) {
        inside++;
        covered += hit[r * cols + c]!;
      }
  return inside ? covered / inside : 0;
}

/** The app's terrain (render3d/terrain.ts `groundAt`), in metres. */
function appGround() {
  const grid = city.terrain!;
  const binary = atob(grid.heights);
  const heights = new Float64Array(binary.length / 2);
  for (let i = 0; i < heights.length; i++) {
    const value = binary.charCodeAt(2 * i) | (binary.charCodeAt(2 * i + 1) << 8);
    heights[i] = ((value << 16) >> 16) / 10;
  }
  return (x: number, y: number) => {
    const col = Math.max(0, Math.min(grid.cols - 1, (x - grid.originM.x) / grid.cellM));
    const row = Math.max(0, Math.min(grid.rows - 1, (y - grid.originM.y) / grid.cellM));
    const c = Math.min(grid.cols - 2, Math.floor(col)),
      r = Math.min(grid.rows - 2, Math.floor(row));
    const dx = col - c,
      dy = row - r,
      i = r * grid.cols + c;
    return (
      grid.baseM +
      (heights[i]! * (1 - dx) + heights[i + 1]! * dx) * (1 - dy) +
      (heights[i + grid.cols]! * (1 - dx) + heights[i + grid.cols + 1]! * dx) * dy
    );
  };
}
const appGroundAt = appGround();

/** The vertical distance from each point to the roof drawn for the fit, building base at the fit's
 * ground. */
function drawnDistances(
  feature: ContextAreaFeature,
  fit: BuildingFit,
  points: Vec2[],
  zs: number[],
) {
  // As apply.ts writes it: one roof, or (TASK-583) the parts, each its own roof.
  const pieces = fit.parts
    ? fit.parts.map((p) => ({ ...feature, rings: p.rings, fit: p.fit }))
    : [{ ...feature, fit: fit.fit! }];
  const surfaces = pieces.map(({ fit: f, ...piece }) => {
    const top = Math.round(f.topM * 10) / 10,
      rise = Math.round((f.topM - f.eaveM) * 10) / 10;
    const drawn = buildRoof(roofed(piece, f, top, rise));
    return surfaceOf(drawn.roof.getAttribute('position').array as Float32Array);
  });
  const out: number[] = [];
  points.forEach((p, k) => {
    let h = NaN;
    for (const surface of surfaces) {
      const v = surfaceAt(surface, p.x, p.y);
      if (!(v <= h)) h = v;
    }
    if (!Number.isNaN(h)) out.push(Math.abs(zs[k]! - fit.ground - h));
  });
  return out;
}

/** Gheospatial's run on the same area (lidar-data/gheo/<area>[-holdout], from its CLI with
 * `--classify`), scored as ours: crowns per hectare and OSM trees matched; its ridge (highest roof
 * vertex over its base) against the reference; its roofs from the `--holdout` run against our
 * held-out building points (Gheospatial withheld its own 20%, so most of ours were in its fit). */
function gheospatial(
  area: Area,
  cloud: Cloud & { e: Float64Array; n: Float64Array },
  held: number[],
  treesUtm: [number, number][],
) {
  type Tile = {
    buildings: {
      properties: Record<string, unknown>;
      baseElevation: number;
      mesh: {
        vertices: { x: number; y: number; z: number }[];
        faces: { a: number; b: number; c: number; surface: string }[];
      };
    }[];
    trees: { base: { x: number; y: number } }[];
  };
  const read = (dir: string) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((f) => f.startsWith('tile-') && f.endsWith('.json'))
          .map((f) => JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as Tile)
      : [];
  const plain = read(`lidar-data/gheo/${area.name}`),
    holdout = read(`lidar-data/gheo/${area.name}-holdout`);
  if (!plain.length) return undefined;
  const [x0, y0, x1, y1] = area.box;
  const trees = plain
    .flatMap((t) => t.trees)
    .filter((t) => t.base.x >= x0 && t.base.x < x1 && t.base.y >= y0 && t.base.y < y1);
  const matched = treesUtm.filter(([e, n]) =>
    trees.some((t) => Math.hypot(t.base.x - e, t.base.y - n) <= 3),
  ).length;
  const heights = plain
    .flatMap((t) => t.buildings)
    .flatMap((b) => {
      const truth = Number(b.properties.BldgHeight_M_ESL);
      const roof = b.mesh.faces.filter((f) => f.surface === 'Roof').flatMap((f) => [f.a, f.b, f.c]);
      if (!(truth > 0) || !roof.length) return [];
      return [Math.max(...roof.map((k) => b.mesh.vertices[k]!.z)) - b.baseElevation - truth];
    });
  const errors: number[] = [];
  for (const b of holdout.flatMap((t) => t.buildings)) {
    const v = b.mesh.vertices;
    const tris = b.mesh.faces.filter((f) => f.surface === 'Roof');
    const xs = v.map((p) => p.x),
      ys = v.map((p) => p.y);
    const bx0 = Math.min(...xs),
      bx1 = Math.max(...xs),
      by0 = Math.min(...ys),
      by1 = Math.max(...ys);
    const d: number[] = [];
    for (const j of held) {
      const e = cloud.e[j]!,
        n = cloud.n[j]!;
      if (e < bx0 || e > bx1 || n < by0 || n > by1) continue;
      let top = NaN;
      for (const f of tris) {
        const a = v[f.a]!,
          b2 = v[f.b]!,
          c = v[f.c]!;
        const det = (b2.y - c.y) * (a.x - c.x) + (c.x - b2.x) * (a.y - c.y);
        if (Math.abs(det) < 1e-12) continue;
        const l1 = ((b2.y - c.y) * (e - c.x) + (c.x - b2.x) * (n - c.y)) / det;
        const l2 = ((c.y - a.y) * (e - c.x) + (a.x - c.x) * (n - c.y)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
        const z = l1 * a.z + l2 * b2.z + l3 * c.z;
        if (!(z <= top)) top = z;
      }
      if (!Number.isNaN(top)) d.push(Math.abs(cloud.z[j]! - top));
    }
    if (d.length >= 5) errors.push(median(d));
  }
  const ha = ((x1 - x0) * (y1 - y0)) / 1e4;
  return {
    crowns: trees.length,
    perHectare: r2(trees.length / ha),
    osmTreesMatchedWithin3m: matched,
    height: {
      scored: heights.length,
      median: r2(median(heights.map(Math.abs))),
      p90: r2(quantile(heights.map(Math.abs), 0.9)),
      bias: r2(median(heights)),
    },
    roofSurfaceOnOurHeldPoints: {
      buildings: errors.length,
      median: r2(median(errors)),
      p90: r2(quantile(errors, 0.9)),
    },
  };
}

/** TASK-584: pitched roofs drawn with more creases than their shape's box form (the straight
 * skeleton's fans on notched outlines), and those creases. */
function creasesOf(fits: [number, BuildingFit][]) {
  let roofs = 0,
    extra = 0,
    fans = 0;
  for (const [i, f] of fits) {
    if (!f.fit) continue;
    const feature = features[i] as ContextAreaFeature;
    const drawn = f.parts
      ? f.parts.map((p) => ({ feature: { ...feature, rings: p.rings }, fit: p.fit }))
      : [{ feature, fit: f.fit }];
    for (const d of drawn) {
      const n = extraCreasesOf(d.feature, d.fit);
      if (n > 0) roofs++;
      // Four or more: a fan of hips and stripes rather than an L's valleys.
      if (n >= 4) fans++;
      extra += n;
    }
  }
  return { roofs, extra, fans };
}

let peakRss = 0;
const sampleMemory = () => (peakRss = Math.max(peakRss, process.memoryUsage().rss));

function runArea(area: Area) {
  const t0 = performance.now();
  peakRss = 0;
  const cloud = readCloud(city, area.name);
  const ring = boxRing(city, area.box);
  const owns = (p: Vec2) => pointInPolygon(p, ring);
  // TASK-586: the box grown by fitPadM, where roofs and crowns are fitted.
  const [bx0, by0, bx1, by1] = area.box;
  const extent = boxRing(city, [bx0 - fitPadM, by0 - fitPadM, bx1 + fitPadM, by1 + fitPadM]);
  const reaches = (p: Vec2) => pointInPolygon(p, extent);
  sampleMemory();
  const t1 = performance.now();
  const [{ classes, ourGround, terrain }] = classifyTiled(cloud) as [
    { classes: Uint8Array; ourGround: Uint8Array; terrain: Grid },
  ];
  sampleMemory();
  const t2 = performance.now();
  const near = bucketIndex(cloud);
  const inArea = (i: number) =>
    cloud.e[i]! >= area.box[0] &&
    cloud.e[i]! < area.box[2] &&
    cloud.n[i]! >= area.box[1] &&
    cloud.n[i]! < area.box[3];

  // Ground: ours against the survey's class 2.
  let both = 0,
    survey = 0,
    ours = 0;
  for (let i = 0; i < cloud.count; i++) {
    if (!inArea(i) || cloud.survey[i] === Class.noise || cloud.survey[i] === Class.highNoise)
      continue;
    const s = cloud.survey[i] === Class.ground;
    survey += s ? 1 : 0;
    ours += ourGround[i]!;
    both += s && ourGround[i] ? 1 : 0;
  }
  // What our ground has that the survey's has not: the survey's class for those points, and their
  // height over the survey's ground (mean of its class 2 in the point's 2 m cell).
  const surveyCells = new Map<number, [number, number]>();
  const cellKey = (i: number) => Math.floor(cloud.x[i]! / 2) * 100003 + Math.floor(cloud.y[i]! / 2);
  for (let i = 0; i < cloud.count; i++)
    if (cloud.survey[i] === Class.ground) {
      const c = surveyCells.get(cellKey(i)) ?? [0, 0];
      c[0] += cloud.z[i]!;
      c[1]++;
      surveyCells.set(cellKey(i), c);
    }
  const extraClasses: Record<number, number> = {};
  const extraAbove: number[] = [];
  let extra = 0,
    extraNoCell = 0;
  for (let i = 0; i < cloud.count; i++) {
    if (!inArea(i) || !ourGround[i] || cloud.survey[i] === Class.ground) continue;
    if (cloud.survey[i] === Class.noise || cloud.survey[i] === Class.highNoise) continue;
    extra++;
    extraClasses[cloud.survey[i]!] = (extraClasses[cloud.survey[i]!] ?? 0) + 1;
    const c = surveyCells.get(cellKey(i));
    if (c) extraAbove.push(cloud.z[i]! - c[0] / c[1]);
    else extraNoCell++;
  }
  const falseGround = {
    points: extra,
    surveyClasses: Object.fromEntries(
      Object.entries(extraClasses).map(([k, v]) => [k, pct(v, extra)]),
    ),
    noSurveyGroundInCell: pct(extraNoCell, extra),
    aboveSurveyGroundMedian: r2(median(extraAbove)),
    aboveSurveyGroundP90: r2(quantile(extraAbove, 0.9)),
    over30cm: pct(extraAbove.filter((v) => v > 0.3).length, extra),
  };

  // The buildings this area owns (centre in its box), their parts aside.
  const owned = features.flatMap((f, i) =>
    f.kind === 'area' && f.class === 'building' && owns(centreOf(f.rings[0]!)) ? [i] : [],
  );

  // Registration: per building, then per area if the buildings' shifts scatter.
  const isBuilding = (j: number) => classes[j] === Class.building;
  const shifts = new Map<number, Vec2 & { inside: number; tied: number }>();
  let summed: { dx: number; dy: number; n: number }[] | undefined;
  for (const i of owned) {
    const outer = (features[i] as ContextAreaFeature).rings[0]!;
    const pts = near(outer, 3)
      .filter(isBuilding)
      .map((j) => ({ x: cloud.x[j]!, y: cloud.y[j]! }));
    const s = registration(outer, pts, settings.roof);
    if (s.inside < 50) continue;
    shifts.set(i, { x: s.dx, y: s.dy, inside: s.inside, tied: s.tied });
    summed = summed ? summed.map((f, k) => ({ ...f, n: f.n + s.found[k]!.n })) : s.found;
  }
  // The area's shift puts the most building points inside all its outlines together.
  const joint = plateau(summed ?? []);
  const areaShift = { x: joint.dx, y: joint.dy };
  const scatter = median(
    [...shifts.values()].map((s) => Math.hypot(s.x - areaShift.x, s.y - areaShift.y)),
  );
  const perArea =
    process.env.CITYFLOWS_SHIFT === 'building'
      ? false
      : process.env.CITYFLOWS_SHIFT === 'none' || !(scatter <= 0.5);
  // CITYFLOWS_SHIFT=building or none: the alternatives, for the report.
  const shiftOf = (i: number) =>
    process.env.CITYFLOWS_SHIFT === 'none'
      ? { x: 0, y: 0 }
      : (!perArea && shifts.get(i)) || areaShift;
  const t3 = performance.now();
  // Buildings classified, on the outline as mapped and moved by the area's shift.
  const shares: number[] = [],
    registered: number[] = [];
  for (const i of owned) {
    const outer = (features[i] as ContextAreaFeature).rings[0]!;
    if (ringArea(outer) < 50 || !((reference.get(i) ?? 0) >= 3)) continue;
    shares.push(cellShare(outer, cloud, classes, near(outer, 3), Class.building));
    const moved = outer.map((p) => ({ x: p.x + areaShift.x, y: p.y + areaShift.y }));
    registered.push(cellShare(moved, cloud, classes, near(moved, 3), Class.building));
  }

  // TASK-586: the buildings fitted, the box's and those of its margin (centre within the grown box,
  // not fitted by an earlier area), each with the box's shift.
  const margin = features.flatMap((f, i) =>
    f.kind === 'area' &&
    f.class === 'building' &&
    !claimed.has(i) &&
    !owns(centreOf(f.rings[0]!)) &&
    reaches(centreOf(f.rings[0]!))
      ? [i]
      : [],
  );
  const inMargin = new Set(margin);
  for (const i of [...owned, ...margin]) claimed.add(i);

  // Fits: all points for the city; 80% for the roof surface score, the held 20% scored.
  const fits = new Map<number, BuildingFit>();
  const surfaceErrors: number[] = [],
    pointErrors: number[] = [];
  const marginErrors = { surface: [] as number[], points: [] as number[] };
  const shapes: { osm: RoofShape; fitted?: RoofShape }[] = [];
  const held = (j: number) => hash01(j) < 0.2;
  const placed: PlaceInput['roofs'] = [],
    marginPlaced: PlaceInput['roofs'] = [];
  for (const i of [...owned, ...margin]) {
    const feature = features[i] as ContextAreaFeature;
    if (feature.parts?.length) continue;
    const members = near(feature.rings[0]!, 3);
    const shift = inMargin.has(i) ? areaShift : shiftOf(i);
    const fit = fitBuilding(
      feature,
      cloud,
      classes,
      terrain,
      members,
      shift,
      { shape: osmShape.get(i) },
      settings.roof,
    );
    fits.set(i, fit);
    const test = fitBuilding(
      feature,
      cloud,
      classes,
      terrain,
      members,
      shift,
      { held },
      settings.roof,
    );
    if (osmShape.has(i) && !inMargin.has(i))
      shapes.push({ osm: osmShape.get(i)!, fitted: test.fit?.shape });
    if (!test.fit) continue;
    const pts: Vec2[] = [],
      zs: number[] = [];
    for (const j of members)
      if (held(j) && isBuilding(j)) {
        const p = { x: cloud.x[j]! - shift.x, y: cloud.y[j]! - shift.y };
        if (pointInPolygon(p, feature.rings[0]!)) {
          pts.push(p);
          zs.push(cloud.z[j]!);
        }
      }
    const d = drawnDistances(feature, test, pts, zs);
    if (inMargin.has(i)) {
      marginPlaced.push({ feature, fit: test, points: pts, zs });
      if (d.length >= 5) marginErrors.surface.push(median(d));
      marginErrors.points.push(...d);
      continue;
    }
    placed.push({ feature, fit: test, points: pts, zs });
    if (d.length >= 5) surfaceErrors.push(median(d));
    if (process.env.CITYFLOWS_DEBUG)
      console.error(
        JSON.stringify({
          i,
          sub: feature.sub,
          m2: Math.round(ringArea(feature.rings[0]!)),
          shape: test.fit.shape,
          top: r2(test.fit.topM),
          eave: r2(test.fit.eaveM),
          ref: reference.get(i),
          coverage: r2(test.coverage),
          points: test.points,
          residual: r2(test.fit.medianResidualM),
          surface: r2(median(d)),
          stepped: test.fit.stepped,
          parts: test.parts?.map((p) => p.fit.shape).join('+'),
          held: d.length,
          over05: d.filter((x) => x > 0.5).length,
        }),
      );
    pointErrors.push(...d);
  }
  sampleMemory();
  const t4 = performance.now();

  // TASK-583: unmapped buildings, reported and not added: 1 m cells of building returns more than
  // 1 m from every footprint, joined into clusters of 20 m² or more.
  const unmapped = (() => {
    const distance = footprintTest(masks.footprints);
    const cells = new Set<string>();
    for (let j = 0; j < cloud.count; j++) {
      if (classes[j] !== Class.building) continue;
      const p = { x: cloud.x[j]!, y: cloud.y[j]! };
      if (!owns(p)) continue;
      const k = `${Math.floor(p.x)},${Math.floor(p.y)}`;
      if (!cells.has(k) && distance(p) > 1) cells.add(k);
    }
    const seen = new Set<string>();
    const sizes: number[] = [];
    for (const start of cells) {
      if (seen.has(start)) continue;
      seen.add(start);
      let size = 0;
      const stack = [start];
      while (stack.length) {
        const [x, y] = stack.pop()!.split(',').map(Number) as [number, number];
        size++;
        for (const k of [`${x + 1},${y}`, `${x - 1},${y}`, `${x},${y + 1}`, `${x},${y - 1}`])
          if (cells.has(k) && !seen.has(k)) {
            seen.add(k);
            stack.push(k);
          }
      }
      if (size >= 20) sizes.push(size);
    }
    return { clusters: sizes.length, m2: sizes.reduce((a, b) => a + b, 0) };
  })();

  // Trees: crowns whose peak is in the grown box (TASK-586; the box before).
  const crowns = findCrowns(
    cloud,
    classes,
    terrain,
    reaches,
    settings.tree,
    tuning.footprint === false ? undefined : footprintTest(masks.footprints),
  );
  // TASK-581: the area's ground set into the city's terrain, from the ground points not withheld
  // (place.ts scores the drawn terrain against the rest). TASK-587: over the grown box, so that the
  // margin's buildings and crowns stand on the ground they were fitted on; the band eases into
  // today's terrain outside it.
  const box = insetBox(city.terrain!, extent);
  const lidar = groundGrid(cloud, (j) => classes[j] === Class.ground && !held(j), box);
  const ground = terrainInset(city.terrain!, lidar, extent, SOURCE);
  const inGrown = (i: number) =>
    cloud.e[i]! >= bx0 - fitPadM &&
    cloud.e[i]! < bx1 + fitPadM &&
    cloud.n[i]! >= by0 - fitPadM &&
    cloud.n[i]! < by1 + fitPadM;
  const heldGround: number[] = [];
  for (let j = 0; j < cloud.count; j++)
    if (held(j) && classes[j] === Class.ground && inGrown(j))
      heldGround.push(cloud.x[j]!, cloud.y[j]!, cloud.z[j]!);
  const crownGround = (c: Crown) => ({ pos: c.pos, ground: gridAt(terrain, c.pos.x, c.pos.y) });
  const place: PlaceInput = {
    name: area.name,
    ring,
    extent,
    heldGround,
    roofs: placed,
    marginRoofs: marginPlaced,
    crowns: crowns.filter((c) => owns(c.pos)).map(crownGround),
    marginCrowns: crowns.filter((c) => !owns(c.pos)).map(crownGround),
    lidar,
  };
  sampleMemory();
  const t5 = performance.now();

  // Scores.
  const valued = owned.filter((i) => fits.get(i)?.fit);
  const boxFits = [...fits].filter(([i]) => !inMargin.has(i));
  const heightPairs = valued.flatMap((i) => {
    const truth = reference.get(i);
    if (truth === undefined) return [];
    const f = features[i] as ContextAreaFeature;
    const drawnNow = buildingHeightM(f);
    const fit = fits.get(i)!.fit!;
    return [
      {
        ours: Math.round(fit.topM * 10) / 10 - truth,
        mean: (fit.topM + fit.eaveM) / 2 - truth,
        eave: fit.eaveM - truth,
        today: drawnNow - truth,
      },
    ];
  });
  const fitList = valued.map((i) => fits.get(i)!);
  const trees = features.filter(
    (f): f is Extract<typeof f, { kind: 'point' }> =>
      f.kind === 'point' && f.class === 'tree' && owns(f.pos),
  );
  const vegetated = trees.filter(({ pos }) =>
    near([pos], 3).some(
      (j) => classes[j] === Class.high && Math.hypot(cloud.x[j]! - pos.x, cloud.y[j]! - pos.y) <= 3,
    ),
  ).length;
  const matched = trees.filter(({ pos }) =>
    crowns.some((c) => Math.hypot(c.pos.x - pos.x, c.pos.y - pos.y) <= 3),
  ).length;
  // The LiDAR ground against the app's terrain, on the 2 m cells in the box that hold ground.
  const groundDiff: number[] = [];
  for (let r = 0; r < terrain.rows; r++)
    for (let c = 0; c < terrain.cols; c++) {
      const p = {
        x: terrain.x0 + (c + 0.5) * terrain.cellM,
        y: terrain.y0 + (r + 0.5) * terrain.cellM,
      };
      if (owns(p)) groundDiff.push(gridAt(terrain, p.x, p.y) - appGroundAt(p.x, p.y));
    }
  const heldBuilding: number[] = [];
  for (let j = 0; j < cloud.count; j++)
    if (held(j) && isBuilding(j) && inArea(j)) heldBuilding.push(j);
  const treesUtm = trees.map(({ pos }) => localToUtm(city, pos));
  const gheo = gheospatial(area, cloud, heldBuilding, treesUtm);
  const tally: Record<number, number> = {};
  let total = 0;
  for (let i = 0; i < cloud.count; i++)
    if (inArea(i)) {
      tally[classes[i]!] = (tally[classes[i]!] ?? 0) + 1;
      total++;
    }
  const abs = (key: 'ours' | 'today' | 'mean') => heightPairs.map((p) => Math.abs(p[key]));
  const result = {
    area: area.name,
    role: area.role,
    points: cloud.count,
    pointsInBox: total,
    classes: Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, pct(v, total)])),
    ground: { recall: pct(both, survey), precision: pct(both, ours), falseGround },
    buildingsClassified: {
      footprints: shares.length,
      median: r2(100 * median(shares)),
      p10: r2(100 * quantile(shares, 0.1)),
      registeredMedian: r2(100 * median(registered)),
      registeredP10: r2(100 * quantile(registered, 0.1)),
    },
    vegetation: {
      osmTrees: trees.length,
      withHighWithin3m: vegetated,
      share: pct(vegetated, trees.length),
    },
    height: {
      scored: heightPairs.length,
      median: r2(median(abs('ours'))),
      p90: r2(quantile(abs('ours'), 0.9)),
      bias: r2(median(heightPairs.map((p) => p.ours))),
      meanRoofBias: r2(median(heightPairs.map((p) => p.mean))),
      meanRoofMedian: r2(median(heightPairs.map((p) => Math.abs(p.mean)))),
      eaveBias: r2(median(heightPairs.map((p) => p.eave))),
      todayMedian: r2(median(abs('today'))),
      todayBias: r2(median(heightPairs.map((p) => p.today))),
    },
    roofSurface: {
      buildings: surfaceErrors.length,
      median: r2(median(surfaceErrors)),
      p90: r2(quantile(surfaceErrors, 0.9)),
      points: pointErrors.length,
      pointMedian: r2(median(pointErrors)),
      pointP90: r2(quantile(pointErrors, 0.9)),
      within05: pct(pointErrors.filter((e) => e <= 0.5).length, pointErrors.length),
    },
    roofShape: {
      tagged: shapes.length,
      agree: shapes.filter((s) => s.fitted === s.osm).length,
      pairs: shapes,
    },
    coverage: {
      buildings: owned.length,
      withParts: owned.filter((i) => (features[i] as ContextAreaFeature).parts?.length).length,
      unmapped,
      // TASK-584: pitched roofs drawn with more creases than their shape's box form (the straight
      // skeleton's fans on notched outlines), and those creases.
      creases: creasesOf(boxFits),
      // TASK-583: buildings the fit splits, and their parts.
      split: boxFits.filter(([, f]) => f.parts).length,
      parts: boxFits.reduce((n, [, f]) => n + (f.parts?.length ?? 0), 0),
      lidarValue: valued.length,
      highConfidence: fitList.filter((f) => f.confidence!.roof >= 0.7).length,
      stepped: fitList.filter((f) => f.fit!.stepped).length,
      canopy: owned.filter((i) => fits.get(i)?.unsupported === 'canopy').length,
      missing: owned.filter((i) => fits.get(i)?.unsupported === 'missing').length,
      // The roofs drawn: a split building's parts each count (TASK-583).
      shapes: (() => {
        const drawn = fitList.flatMap((f) => (f.parts ? f.parts.map((p) => p.fit) : [f.fit!]));
        return Object.fromEntries(
          [...new Set(drawn.map((f) => f.shape))].map((s) => [
            s,
            drawn.filter((f) => f.shape === s).length,
          ]),
        );
      })(),
    },
    // TASK-586: the margin past the box, fitted with the box's settings and shift.
    margin: (() => {
      const fitted = margin.filter((i) => fits.get(i)?.fit);
      const why = (u: string) => margin.filter((i) => fits.get(i)?.unsupported === u).length;
      const own = crowns.filter((c) => !owns(c.pos)).length;
      const ha =
        ((bx1 - bx0 + 2 * fitPadM) * (by1 - by0 + 2 * fitPadM) - (bx1 - bx0) * (by1 - by0)) / 1e4;
      return {
        padM: fitPadM,
        buildings: margin.length,
        withParts: margin.filter((i) => (features[i] as ContextAreaFeature).parts?.length).length,
        fitted: fitted.length,
        canopy: why('canopy'),
        missing: why('missing'),
        split: margin.filter((i) => fits.get(i)?.parts).length,
        creases: creasesOf([...fits].filter(([i]) => inMargin.has(i))),
        roofSurface: {
          buildings: marginErrors.surface.length,
          median: r2(median(marginErrors.surface)),
          p90: r2(quantile(marginErrors.surface, 0.9)),
          points: marginErrors.points.length,
          within05: pct(
            marginErrors.points.filter((e) => e <= 0.5).length,
            marginErrors.points.length,
          ),
        },
        crowns: own,
        crownsPerHectare: r2(own / ha),
      };
    })(),
    trees: {
      crowns: crowns.filter((c) => owns(c.pos)).length,
      perHectare: r2(
        crowns.filter((c) => owns(c.pos)).length /
          (((area.box[2] - area.box[0]) * (area.box[3] - area.box[1])) / 1e4),
      ),
      osmTrees: trees.length,
      matchedWithin3m: matched,
      share: pct(matched, trees.length),
    },
    registration: {
      buildings: shifts.size,
      shift: { x: r2(areaShift.x), y: r2(areaShift.y) },
      scatter: r2(scatter),
      used: perArea ? 'per area' : 'per building',
    },
    terrainOffset: {
      median: r2(median(groundDiff)),
      p90: r2(quantile(groundDiff.map(Math.abs), 0.9)),
    },
    gheospatial: gheo,
    seconds: {
      read: r2((t1 - t0) / 1000),
      classify: r2((t2 - t1) / 1000),
      register: r2((t3 - t2) / 1000),
      roofs: r2((t4 - t3) / 1000),
      trees: r2((t5 - t4) / 1000),
    },
    peakRssMB: Math.round(peakRss / 1e6),
  };
  writeFileSync(`lidar-data/out/${area.name}.json`, JSON.stringify(result, null, 1));
  // TASK-586: the trees inside the grown box are the survey's (context.surveyedTrees).
  return {
    result,
    fits,
    crowns,
    ring,
    extent,
    ground,
    place,
    lidar: { cloud, classes, terrain },
  };
}

// TASK-582: the crowns against the aerial photograph (bench/lidar/canopy.ts), per area, with the
// audit tiles drawn under the variant name given by --audit <name>.
const auditAt = args.indexOf('--audit');
const audit = auditAt < 0 ? undefined : args[auditAt + 1];
const all = [];
for (const area of areas) {
  const { lidar, ...out } = runArea(area);
  const canopy = await canopyScores({ area, city, ...lidar, crowns: out.crowns, audit });
  writeFileSync(`lidar-data/out/canopy-${area.name}.json`, JSON.stringify(canopy, null, 1));
  const { roofShape, ...brief } = out.result;
  const { falseCandidates, ...canopyBrief } = canopy;
  console.log(
    JSON.stringify({
      ...brief,
      roofShape: { tagged: roofShape.tagged, agree: roofShape.agree },
      canopy: { ...canopyBrief, falseCandidates: falseCandidates.length },
    }),
  );
  all.push(out);
}
await closeCanopy();

{
  const project = await openProject(readFileSync(projectFile, 'utf8'));
  if (!project.ok) throw new Error(JSON.stringify(project));
  const buildings = new Map<number, BuildingFit>();
  for (const { fits } of all) for (const [i, fit] of fits) buildings.set(i, fit);
  const crowns: Crown[] = all.flatMap((a) => a.crowns);
  const next = applyLidar(
    project.project.city,
    SOURCE,
    {
      name: 'USGS 3DEP NY_FingerLakes_1_2020 lidar',
      licence: 'public domain (US government work)',
      attribution: 'USGS 3D Elevation Program',
      date: '2020-05-13',
    },
    {
      buildings,
      keepHeight: osmHeight,
      crowns,
      areas: all.map((a) => a.extent),
      ground: all.map((a): TerrainInset => a.ground),
    },
  );
  // TASK-581: what stands on the drawn ground, today's and the LiDAR's (not with --no-place).
  if (!args.includes('--no-place')) {
    const place = placeScores(
      project.project.city,
      next,
      all.map((a) => a.place),
    );
    writeFileSync(
      `lidar-data/out/place${wanted.length ? '-' + wanted.join('-') : ''}.json`,
      JSON.stringify(place, null, 1),
    );
    console.log(JSON.stringify(place));
  }
  if (args.includes('--no-write') || wanted.length) process.exit(0);
  const json = await saveProjectJson(
    { ...project.project, city: next },
    { projectId: 'ithaca-lidar', savedAt: '2026-12-21T00:00:00.000Z' },
  );
  const check = await openProject(json);
  if (!check.ok)
    throw new Error(`The LiDAR city does not open: ${JSON.stringify(check).slice(0, 600)}`);
  writeFileSync('lidar-data/ithaca/ithaca-lidar.cityflows.json', json);
  console.log(
    `Wrote lidar-data/ithaca/ithaca-lidar.cityflows.json: ${[...buildings.values()].filter((b) => b.fit).length} buildings, ${crowns.length} crowns`,
  );
}
