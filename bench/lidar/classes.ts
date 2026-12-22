import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import {
  classSettings,
  Code,
  lidarClasses,
  refineClasses,
} from '../../src/importers/lidar/classes';
import {
  Class,
  classify,
  classifySettings,
  gridAt,
  type Cloud,
} from '../../src/importers/lidar/classify';
import { findCrowns, treeSettings } from '../../src/importers/lidar/trees';
import { lonLatToLocal } from '../../src/geo/projection';
import { parseOsm } from '../../src/importers/osm/parse';
import type { ContextAreaFeature } from '../../src/schema';
import { browserPage, channels, closeCanopy } from './canopy';
import {
  boxRing,
  footprintTest,
  readAreas,
  readClassMasks,
  readCloud,
  readProject,
  referenceHeights,
  type Area,
} from './load';

// TASK-590: the point classes beyond ASPRS's on the Ithaca areas (docs/tasks/TASK-590.md).
//   node --experimental-transform-types --import ./bench/register.ts bench/lidar/classes.ts
//     [area ...] [--with-held-out] [--images] [--audit] [--look x,y,side ...]
// Per area: classify() and refineClasses() timed, TASK-580's ground and building measures on the new
// classes, the OSM checks (power poles, street lamps, power lines, barriers from
// lidar-data/osm-590/extra.osm, fetched once from Overpass: the extract carries none), the class
// shares; writes lidar-data/classes-590/<area>.json. --images draws oblique views coloured by class,
// --audit the blind audit's sheets (key in lidar-data/classes-590/audit/key.json), --look a debug
// crop. Everything written stays in lidar-data/.

const out = 'lidar-data/classes-590';
const projectFile = 'lidar-data/ithaca/ithaca.cityflows.json';
const extract = 'lidar-data/ithaca/ithaca-city.osm';
const referenceFile =
  process.env.CITYFLOWS_REFERENCE ?? '../Gheospatial/Examples/IthacaFootprintData.geojson';
const tuning = JSON.parse(process.env.CITYFLOWS_CLASSES ?? '{}') as Partial<typeof classSettings>;
const settings = { ...classSettings, ...tuning };
mkdirSync(out, { recursive: true });

const { city } = readProject(projectFile);
const masks = readClassMasks(city, extract);
const reference = referenceHeights(city, referenceFile, 'BldgHeight_M_ESL');
const args = process.argv.slice(2);
const option = (name: string) => args.flatMap((a, i) => (args[i - 1] === name ? [a] : []));
const wanted = args.filter(
  (a, i) =>
    !a.startsWith('--') && !['--look', '--audit', '--per-class'].includes(args[i - 1] ?? ''),
);
const areas = readAreas().filter((a) =>
  wanted.length
    ? wanted.includes(a.name)
    : a.role === 'development' || args.includes('--with-held-out'),
);
const features = city.context!.features;
const footprintDistance = footprintTest(masks.footprints);

const pct = (a: number, b: number) => (b ? +((100 * a) / b).toFixed(1) : null);
const median = (v: number[]) =>
  v.length ? v.toSorted((a, b) => a - b)[Math.floor((v.length - 1) / 2)]! : NaN;
const quantile = (v: number[], q: number) =>
  v.length ? v.toSorted((a, b) => a - b)[Math.floor((v.length - 1) * q)]! : NaN;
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
const keyOf = Object.fromEntries(lidarClasses.map((c) => [c.code, c.key])) as Record<
  number,
  string
>;

/** OSM's poles, lamps, power lines and barriers, for the checks only (never the classifier). */
function osmChecks() {
  const file = 'lidar-data/osm-590/extra.osm';
  if (!existsSync(file)) return { poles: [], lines: [], barriers: [] };
  const osm = parseOsm(readFileSync(file, 'utf8'));
  if (typeof osm === 'string') throw new Error(osm);
  const nodes = new Map(osm.node.map((n) => [n.id, n]));
  const at = (n: { lon: number; lat: number }) => lonLatToLocal(city.geo!, n);
  const poles: { pos: Vec2; what: string }[] = [];
  for (const n of [...osm.node]) {
    const what =
      n.tag.power === 'pole' || n.tag.power === 'tower'
        ? `power=${n.tag.power}`
        : n.tag.highway === 'street_lamp'
          ? 'street_lamp'
          : n.tag.man_made === 'utility_pole' ||
              n.tag.man_made === 'flagpole' ||
              n.tag.man_made === 'mast'
            ? `man_made=${n.tag.man_made}`
            : '';
    if (what) poles.push({ pos: at(n), what });
  }
  // The extract's own lamps, outside the Overpass answer's box.
  const base = parseOsm(readFileSync(extract, 'utf8'));
  if (typeof base === 'string') throw new Error(base);
  for (const n of base.node)
    if (n.tag.highway === 'street_lamp' && !osm.node.some((m) => m.id === n.id))
      poles.push({ pos: at(n), what: 'street_lamp' });
  const lineOf = (refs: number[]) =>
    refs.flatMap((r) => {
      const n = nodes.get(r);
      return n ? [at(n)] : [];
    });
  const lines = osm.way
    .filter((w) => w.tag.power === 'line' || w.tag.power === 'minor_line')
    .map((w) => lineOf(w.nd));
  const barriers = osm.way
    .filter((w) => ['fence', 'wall', 'retaining_wall', 'hedge'].includes(w.tag.barrier ?? ''))
    .map((w) => ({ line: lineOf(w.nd), what: w.tag.barrier! }));
  return { poles, lines, barriers };
}
const osm = osmChecks();

/** NAIP's NDVI at each point, with TASK-582's projection and threshold for the area (from
 * lidar-data/out-587/canopy-<area>.json), NaN past the photograph (the box plus 30 m). */
async function ndviOf(
  area: Area,
  cloud: Cloud & { e: Float64Array; n: Float64Array },
  h: Float32Array,
) {
  const fit = JSON.parse(readFileSync(`lidar-data/out-587/canopy-${area.name}.json`, 'utf8')) as {
    projection: { shift: { e: number; n: number }; leanPerMetre: { e: number; n: number } };
    vegetationThreshold: { ndvi: number };
  };
  const box = [area.box[0] - 30, area.box[1] - 30, area.box[2] + 30, area.box[3] + 30] as const;
  const cir = await channels(`lidar-data/naip/${area.name}-nir-red-green.png`);
  const W = cir.width,
    H = cir.height;
  const { shift, leanPerMetre } = fit.projection;
  const ndvi = new Float32Array(cloud.count).fill(NaN);
  for (let j = 0; j < cloud.count; j++) {
    const hh = Math.max(0, h[j]!);
    const c = Math.floor((cloud.e[j]! + shift.e + leanPerMetre.e * hh - box[0]) / 0.6),
      r = Math.floor((box[3] - (cloud.n[j]! + shift.n + leanPerMetre.n * hh)) / 0.6);
    if (c < 0 || r < 0 || c >= W || r >= H) continue;
    const nir = cir.pairs[2 * (r * W + c)]!,
      red = cir.pairs[2 * (r * W + c) + 1]!;
    ndvi[j] = nir + red ? (nir - red) / (nir + red) : 0;
  }
  return { ndvi, threshold: fit.vegetationThreshold.ndvi };
}

/** The share of an outline's 1 m cells holding a point whose code passes `hit`. */
function cellShare(ring: Vec2[], cloud: Cloud, near: number[], hit: (j: number) => boolean) {
  const xs = ring.map((p) => p.x),
    ys = ring.map((p) => p.y);
  const x0 = Math.floor(Math.min(...xs)),
    y0 = Math.floor(Math.min(...ys));
  const cols = Math.ceil(Math.max(...xs)) - x0,
    rows = Math.ceil(Math.max(...ys)) - y0;
  const cells = new Uint8Array(cols * rows);
  for (const j of near)
    if (hit(j)) {
      const c = Math.floor(cloud.x[j]! - x0),
        r = Math.floor(cloud.y[j]! - y0);
      if (c >= 0 && c < cols && r >= 0 && r < rows) cells[r * cols + c] = 1;
    }
  let inside = 0,
    covered = 0;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      if (pointInPolygon({ x: x0 + c + 0.5, y: y0 + r + 0.5 }, ring)) {
        inside++;
        covered += cells[r * cols + c]!;
      }
  return inside ? covered / inside : 0;
}

export interface AreaClasses {
  area: Area;
  cloud: Cloud & { e: Float64Array; n: Float64Array; intensity: Uint16Array };
  code: Uint8Array;
  crown: Int32Array;
  height: Float32Array;
  ndvi: Float32Array;
}

async function runArea(area: Area) {
  const cloud = readCloud(city, area.name);
  const t0 = performance.now();
  const classified = classify(cloud, masks, classifySettings);
  const t1 = performance.now();
  const crowns = findCrowns(
    cloud,
    classified.classes,
    classified.terrain,
    () => true,
    treeSettings,
    footprintDistance,
  );
  const t2 = performance.now();
  const height = new Float32Array(cloud.count);
  for (let j = 0; j < cloud.count; j++)
    height[j] = cloud.z[j]! - gridAt(classified.terrain, cloud.x[j]!, cloud.y[j]!);
  const { ndvi, threshold } = await ndviOf(area, cloud, height);
  const t3 = performance.now();
  const refined = refineClasses(
    { cloud, classified, masks, crowns, ndvi, ndviVegetation: threshold },
    settings,
  );
  const t4 = performance.now();
  const { code, crown, ground } = refined;

  const ring = boxRing(city, area.box);
  const inBox = (j: number) =>
    cloud.e[j]! >= area.box[0] &&
    cloud.e[j]! < area.box[2] &&
    cloud.n[j]! >= area.box[1] &&
    cloud.n[j]! < area.box[3];
  const [bx0, by0, bx1, by1] = area.box;
  const grown = boxRing(city, [bx0 - 90, by0 - 90, bx1 + 90, by1 + 90]);

  // Ground: ours (TASK-580's, and refined) against the survey's class 2.
  const groundScore = (mine: Uint8Array) => {
    let both = 0,
      survey = 0,
      ours = 0;
    for (let j = 0; j < cloud.count; j++) {
      if (!inBox(j) || cloud.survey[j] === Class.noise || cloud.survey[j] === Class.highNoise)
        continue;
      const s = cloud.survey[j] === Class.ground;
      survey += s ? 1 : 0;
      ours += mine[j]!;
      both += s && mine[j] ? 1 : 0;
    }
    return { recall: pct(both, survey), precision: pct(both, ours) };
  };

  // Buildings: footprints the area owns, 50 m² or more with a reference height of 3 m or more.
  const buckets = new Map<number, number[]>();
  for (let j = 0; j < cloud.count; j++) {
    const k = Math.floor(cloud.x[j]! / 8) * 100003 + Math.floor(cloud.y[j]! / 8);
    const list = buckets.get(k);
    if (list) list.push(j);
    else buckets.set(k, [j]);
  }
  const nearRing = (r: Vec2[]) => {
    const xs = r.map((p) => p.x),
      ys = r.map((p) => p.y);
    const list: number[] = [];
    for (
      let cx = Math.floor((Math.min(...xs) - 3) / 8);
      cx <= Math.floor((Math.max(...xs) + 3) / 8);
      cx++
    )
      for (
        let cy = Math.floor((Math.min(...ys) - 3) / 8);
        cy <= Math.floor((Math.max(...ys) + 3) / 8);
        cy++
      )
        list.push(...(buckets.get(cx * 100003 + cy) ?? []));
    return list;
  };
  const shares: number[] = [],
    before: number[] = [];
  features.forEach((f, i) => {
    if (f.kind !== 'area' || f.class !== 'building') return;
    const outer = (f as ContextAreaFeature).rings[0]!;
    if (!pointInPolygon(centreOf(outer), ring)) return;
    if (ringArea(outer) < 50 || !((reference.get(i) ?? 0) >= 3)) return;
    const near = nearRing(outer);
    shares.push(
      cellShare(outer, cloud, near, (j) => code[j] === Code.roof || code[j] === Code.wall),
    );
    before.push(cellShare(outer, cloud, near, (j) => classified.classes[j] === Class.building));
  });

  // OSM checks within the grown box.
  const indexOf = (take: (j: number) => boolean) => {
    const cells = new Map<number, number[]>();
    for (let j = 0; j < cloud.count; j++)
      if (take(j)) {
        const k = Math.floor(cloud.x[j]! / 2) * 100003 + Math.floor(cloud.y[j]! / 2);
        const list = cells.get(k);
        if (list) list.push(j);
        else cells.set(k, [j]);
      }
    return (p: Vec2, reach: number) => {
      for (let cx = Math.floor((p.x - reach) / 2); cx <= Math.floor((p.x + reach) / 2); cx++)
        for (let cy = Math.floor((p.y - reach) / 2); cy <= Math.floor((p.y + reach) / 2); cy++)
          for (const j of cells.get(cx * 100003 + cy) ?? [])
            if (Math.hypot(cloud.x[j]! - p.x, cloud.y[j]! - p.y) <= reach) return true;
      return false;
    };
  };
  const poleNear = indexOf((j) => code[j] === Code.pole);
  const wireNear = indexOf((j) => code[j] === Code.wire);
  const fenceNear = indexOf((j) => code[j] === Code.fence || code[j] === Code.shrub);
  const along = (line: Vec2[], near: (p: Vec2, r: number) => boolean, reach: number) => {
    let total = 0,
      hit = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!,
        b = line[i]!;
      const steps = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y)));
      for (let k = 0; k < steps; k++) {
        const p = {
          x: a.x + ((k + 0.5) / steps) * (b.x - a.x),
          y: a.y + ((k + 0.5) / steps) * (b.y - a.y),
        };
        if (!pointInPolygon(p, grown)) continue;
        total++;
        if (near(p, reach)) hit++;
      }
    }
    return { m: total, hit };
  };
  const poles = osm.poles
    .filter((p) => pointInPolygon(p.pos, grown))
    .map((p) => ({ what: p.what, found: poleNear(p.pos, 2) }));
  const lines = osm.lines.map((l) => along(l, wireNear, 2)).filter((l) => l.m > 0);
  const barriers = osm.barriers
    .map((b) => ({ what: b.what, ...along(b.line, fenceNear, 1.5) }))
    .filter((b) => b.m > 0);

  // Class shares in the box, and clusters for the rarer classes.
  const tally: Record<string, number> = {};
  let total = 0;
  for (let j = 0; j < cloud.count; j++)
    if (inBox(j)) {
      tally[keyOf[code[j]!]!] = (tally[keyOf[code[j]!]!] ?? 0) + 1;
      total++;
    }
  const crownIds = new Set<number>();
  for (let j = 0; j < cloud.count; j++) if (inBox(j) && crown[j]! >= 0) crownIds.add(crown[j]!);
  const result = {
    area: area.name,
    role: area.role,
    points: cloud.count,
    pointsInBox: total,
    ground: {
      task580: groundScore(classified.ourGround),
      refined: groundScore(ground),
    },
    buildings: {
      footprints: shares.length,
      median: r2(100 * median(shares)),
      p10: r2(100 * quantile(shares, 0.1)),
      task580Median: r2(100 * median(before)),
    },
    classes: Object.fromEntries(
      Object.entries(tally)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => [k, { points: v, pct: pct(v, total) }]),
    ),
    crowns: { found: crowns.length, withPointsInBox: crownIds.size },
    osm: {
      poles: { count: poles.length, found: poles.filter((p) => p.found).length, list: poles },
      lines: {
        count: lines.length,
        m: lines.reduce((s, l) => s + l.m, 0),
        withWire: lines.reduce((s, l) => s + l.hit, 0),
        over50: lines.filter((l) => l.hit >= l.m / 2).length,
      },
      barriers,
    },
    ndviThreshold: threshold,
    seconds: {
      classify: r2((t1 - t0) / 1000),
      crowns: r2((t2 - t1) / 1000),
      ndvi: r2((t3 - t2) / 1000),
      refine: r2((t4 - t3) / 1000),
    },
  };
  writeFileSync(join(out, `${area.name}.json`), JSON.stringify(result, null, 1));
  writeFileSync(join(out, `${area.name}.code`), code);
  console.log(
    JSON.stringify({
      ...result,
      osm: { ...result.osm, poles: { ...result.osm.poles, list: undefined } },
    }),
  );
  return { area, cloud, code, crown, height: refined.features.height, ndvi } satisfies AreaClasses;
}

// ---- Images: oblique views of the points coloured by class, with a legend. ----

const colourOf = new Map(lidarClasses.map((c) => [c.code, c.colour]));

/** Draws points (UTM e, n, z and code) seen from azimuth `az` (degrees clockwise from north, the
 * direction the camera looks) and elevation `el`, inside the UTM box `view`, `width` pixels wide. */
async function oblique(
  a: AreaClasses,
  view: [number, number, number, number],
  file: string,
  title: string,
  options: {
    az: number;
    el: number;
    width: number;
    size: number;
    highlight?: (j: number) => boolean;
  },
) {
  const pick: number[] = [];
  for (let j = 0; j < a.cloud.count; j++) {
    const e = a.cloud.e[j]!,
      n = a.cloud.n[j]!;
    if (
      e >= view[0] &&
      e < view[2] &&
      n >= view[1] &&
      n < view[3] &&
      a.code[j] !== Code.noise &&
      a.code[j] !== Code.highNoise
    )
      pick.push(j);
  }
  const az = (options.az * Math.PI) / 180,
    el = (options.el * Math.PI) / 180;
  // Camera frame: right = (cos az, -sin az), forward (in plan) = (sin az, cos az).
  const ce = (view[0] + view[2]) / 2,
    cn = (view[1] + view[3]) / 2;
  let zMin = Infinity;
  for (const j of pick) zMin = Math.min(zMin, a.cloud.z[j]!);
  const sx = new Float32Array(pick.length),
    sy = new Float32Array(pick.length),
    depth = new Float32Array(pick.length);
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  pick.forEach((j, k) => {
    const e = a.cloud.e[j]! - ce,
      n = a.cloud.n[j]! - cn,
      z = a.cloud.z[j]! - zMin;
    const right = e * Math.cos(az) - n * Math.sin(az);
    const forward = e * Math.sin(az) + n * Math.cos(az);
    sx[k] = right;
    sy[k] = -(z * Math.cos(el) + forward * Math.sin(el));
    depth[k] = forward * Math.cos(el) - z * Math.sin(el);
    x0 = Math.min(x0, sx[k]!);
    x1 = Math.max(x1, sx[k]!);
    y0 = Math.min(y0, sy[k]!);
    y1 = Math.max(y1, sy[k]!);
  });
  const order = Array.from(pick.keys()).sort((p, q) => depth[q]! - depth[p]!);
  const W = options.width,
    scale = W / (x1 - x0),
    H = Math.ceil((y1 - y0) * scale);
  const codes = [...new Set(pick.map((j) => a.code[j]!))].sort((p, q) => p - q);
  const palette = codes.map((c) => colourOf.get(c) ?? '#000');
  const xs = new Float32Array(order.length),
    ys = new Float32Array(order.length);
  const cs = new Uint8Array(order.length);
  order.forEach((k, m) => {
    xs[m] = (sx[k]! - x0) * scale;
    ys[m] = (sy[k]! - y0) * scale;
    const j = pick[k]!;
    cs[m] = options.highlight ? (options.highlight(j) ? 1 : 0) : codes.indexOf(a.code[j]!);
  });
  const b64 = (arr: ArrayBufferView) =>
    Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength).toString('base64');
  const legend = options.highlight
    ? ''
    : lidarClasses
        .filter((c) => codes.includes(c.code))
        .map(
          (c) =>
            `<div style="display:flex;align-items:center;gap:6px"><span style="width:14px;height:14px;background:${c.colour};display:inline-block"></span>${c.code} ${c.name}</div>`,
        )
        .join('');
  const page = await browserPage();
  await page.setViewportSize({ width: W + 290, height: Math.max(H, 600) + 40 });
  await page.setContent(
    `<!doctype html><body style="margin:0;background:#fff;font:13px sans-serif;color:#222"><div style="display:flex"><canvas id="c" width="${W}" height="${H}"></canvas><div style="padding:10px;width:270px">${legend}<div style="margin-top:10px;color:#555">${title}</div></div></div></body>`,
  );
  await page.evaluate(
    ({ xs, ys, cs, palette, size, highlight }) => {
      const dec = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
      const X = new Float32Array(dec(xs).buffer),
        Y = new Float32Array(dec(ys).buffer),
        C = dec(cs);
      const ctx = (document.getElementById('c') as HTMLCanvasElement).getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      const colours = highlight ? ['#b8b8b8', '#e6007e'] : palette;
      for (let m = 0; m < X.length; m++) {
        ctx.fillStyle = colours[C[m]!]!;
        ctx.fillRect(X[m]! - size / 2, Y[m]! - size / 2, size, size);
      }
    },
    {
      xs: b64(xs),
      ys: b64(ys),
      cs: b64(cs),
      palette,
      size: options.size,
      highlight: !!options.highlight,
    },
  );
  await page.screenshot({ path: file, type: 'jpeg', quality: 90, fullPage: true });
}

async function images(a: AreaClasses) {
  const [x0, y0, x1, y1] = a.area.box;
  await oblique(
    a,
    [x0, y0, x1, y1],
    join(out, `${a.area.name}-oblique.jpg`),
    `${a.area.name}: the 300 m box from the south-west, 2020 survey`,
    {
      az: 45,
      el: 40,
      width: 1700,
      size: 1.6,
    },
  );
  // Two closer views: a 90 m square about the box's busiest building block, and one from the
  // south-east.
  const cx = (x0 + x1) / 2,
    cy = (y0 + y1) / 2;
  await oblique(
    a,
    [cx - 60, cy - 60, cx + 60, cy + 60],
    join(out, `${a.area.name}-close-sw.jpg`),
    `${a.area.name}: 120 m about the centre, from the south-west`,
    {
      az: 45,
      el: 35,
      width: 1700,
      size: 2.6,
    },
  );
  await oblique(
    a,
    [x0 + 20, y0 + 20, x0 + 140, y0 + 140],
    join(out, `${a.area.name}-close-se.jpg`),
    `${a.area.name}: 120 m at the box's south-west corner, from the south-east`,
    {
      az: -45,
      el: 35,
      width: 1700,
      size: 2.6,
    },
  );
}

/** A debug crop: --look e,n,side (UTM) draws the points there from above and the south. */
async function look(a: AreaClasses, spec: string) {
  const [e, n, side] = spec.split(',').map(Number) as [number, number, number];
  const view: [number, number, number, number] = [
    e - side / 2,
    n - side / 2,
    e + side / 2,
    n + side / 2,
  ];
  const tag = `${a.area.name}-${Math.round(e)}-${Math.round(n)}-${side}`;
  await oblique(a, view, join(out, `look-${tag}-top.jpg`), tag, {
    az: 0,
    el: 89.9,
    width: 700,
    size: 3,
  });
  await oblique(a, view, join(out, `look-${tag}-north.jpg`), tag, {
    az: 0,
    el: 3,
    width: 700,
    size: 3,
  });
  await oblique(a, view, join(out, `look-${tag}-east.jpg`), tag, {
    az: 90,
    el: 3,
    width: 700,
    size: 3,
  });
}

// ---- The blind audit: per class and area, clusters drawn by hash; each a tile of the State's
// leaf-off orthophoto, NAIP's leaf-on photograph, and the LiDAR from above and from two sides,
// the cluster's points magenta among grey neighbours. No class is written on a tile. ----

/** The orthophoto's shift per area, as TASK-586's roof audit fitted it on lidar-data/nys/*-m90.png
 * (lean 0 in every area). */
const nysShift: Record<string, [number, number]> = {
  downtown: [-0.7, -1.1],
  cascadilla: [1.1, 0.4],
  artsquad: [0.6, 0],
  fallcreek: [-0.4, -0.8],
  bellesherman: [0.6, 0],
};
/** Classes audited, how their samples are cut (a patch about a point, or the cluster of
 * linked points of the class), and the link distance. */
const audited: { code: number; cut: 'patch' | 'cluster'; link: number }[] = [
  { code: Code.ground, cut: 'patch', link: 0 },
  { code: Code.road, cut: 'patch', link: 0 },
  { code: Code.rail, cut: 'patch', link: 0 },
  { code: Code.water, cut: 'patch', link: 0 },
  { code: Code.bridge, cut: 'patch', link: 0 },
  { code: Code.roof, cut: 'patch', link: 0 },
  { code: Code.crown, cut: 'patch', link: 0 },
  { code: Code.wall, cut: 'cluster', link: 1.5 },
  { code: Code.roofFurniture, cut: 'cluster', link: 1 },
  { code: Code.shrub, cut: 'cluster', link: 1 },
  { code: Code.lowVegetation, cut: 'cluster', link: 1 },
  { code: Code.pole, cut: 'cluster', link: 3 },
  { code: Code.wire, cut: 'cluster', link: 2.5 },
  { code: Code.vehicle, cut: 'cluster', link: 1 },
  { code: Code.fence, cut: 'cluster', link: 1 },
  { code: Code.tower, cut: 'cluster', link: 2 },
];
const perClass = Number(option('--per-class')[0] ?? 5);
const tileCode = (s: string) =>
  createHash('sha256')
    .update(s)
    .digest('base64')
    .replace(/[^A-Za-z]/g, '')
    .slice(0, 4)
    .toUpperCase();
const hash01 = (i: number) => {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const tiles: { code: string; jpeg: Buffer; key: Record<string, unknown> }[] = [];

async function auditArea(a: AreaClasses) {
  const { cloud, code, area } = a;
  const [bx0, by0, bx1, by1] = area.box;
  const inBox = (j: number) =>
    cloud.e[j]! >= bx0 && cloud.e[j]! < bx1 && cloud.n[j]! >= by0 && cloud.n[j]! < by1;
  // All points in 2 m UTM cells, for the tiles' neighbourhoods.
  const cells = new Map<number, number[]>();
  const key = (e: number, n: number) => Math.floor(e / 2) * 100003 + Math.floor(n / 2);
  for (let j = 0; j < cloud.count; j++) {
    if (code[j] === Code.noise || code[j] === Code.highNoise) continue;
    const k = key(cloud.e[j]!, cloud.n[j]!);
    const list = cells.get(k);
    if (list) list.push(j);
    else cells.set(k, [j]);
  }
  const within = (e: number, n: number, r: number) => {
    const list: number[] = [];
    for (let cx = Math.floor((e - r) / 2); cx <= Math.floor((e + r) / 2); cx++)
      for (let cy = Math.floor((n - r) / 2); cy <= Math.floor((n + r) / 2); cy++)
        for (const j of cells.get(cx * 100003 + cy) ?? [])
          if (Math.abs(cloud.e[j]! - e) <= r && Math.abs(cloud.n[j]! - n) <= r) list.push(j);
    return list;
  };
  const samples: { cls: number; points: number[]; seed: number }[] = [];
  for (const { code: cls, cut, link } of audited) {
    const seeds: number[] = [];
    for (let j = 0; j < cloud.count; j++) if (code[j] === cls && inBox(j)) seeds.push(j);
    seeds.sort((p, q) => hash01(p * 7 + cls) - hash01(q * 7 + cls));
    const taken = new Set<number>();
    const centres: [number, number][] = [];
    let got = 0;
    for (const seed of seeds) {
      if (got >= perClass) break;
      if (taken.has(seed)) continue;
      const e0 = cloud.e[seed]!,
        n0 = cloud.n[seed]!;
      if (centres.some(([e, n]) => Math.hypot(e - e0, n - n0) < 15)) continue;
      let points: number[];
      if (cut === 'patch')
        points = within(e0, n0, 1.5).filter(
          (j) => code[j] === cls && Math.hypot(cloud.e[j]! - e0, cloud.n[j]! - n0) <= 1.5,
        );
      else {
        const pool = within(e0, n0, 15).filter((j) => code[j] === cls);
        const inCluster = new Set([seed]);
        const stack = [seed];
        while (stack.length) {
          const k = stack.pop()!;
          for (const q of pool)
            if (
              !inCluster.has(q) &&
              Math.hypot(
                cloud.e[q]! - cloud.e[k]!,
                cloud.n[q]! - cloud.n[k]!,
                cloud.z[q]! - cloud.z[k]!,
              ) <= link
            ) {
              inCluster.add(q);
              stack.push(q);
            }
        }
        points = [...inCluster];
      }
      for (const j of points) taken.add(j);
      centres.push([e0, n0]);
      samples.push({ cls, points, seed });
      got++;
    }
  }

  const page = await browserPage();
  const nys = `data:image/png;base64,${readFileSync(`lidar-data/nys/${area.name}-m90.png`).toString('base64')}`;
  const naip = `data:image/png;base64,${readFileSync(`lidar-data/naip/${area.name}-rgb.png`).toString('base64')}`;
  const canopyFit = JSON.parse(
    readFileSync(`lidar-data/out-587/canopy-${area.name}.json`, 'utf8'),
  ) as {
    projection: { shift: { e: number; n: number } };
  };
  const PX = 170;
  await page.setViewportSize({ width: 5 * (PX + 4) + 20, height: PX + 60 });
  await page.setContent(
    `<!doctype html><style>.nys{background:url(${nys}) 0 0/100% 100%}.naip{background:url(${naip}) 0 0/100% 100%}.p{position:relative;width:${PX}px;height:${PX}px;overflow:hidden;background:#222}</style><body style="margin:0;background:#111;font:12px sans-serif;color:#ddd"><div id="t" style="display:inline-block;padding:4px"></div></body>`,
  );
  for (const sample of samples) {
    const pts = sample.points;
    const es = pts.map((j) => cloud.e[j]!),
      ns = pts.map((j) => cloud.n[j]!);
    const ce = (Math.min(...es) + Math.max(...es)) / 2,
      cn = (Math.min(...ns) + Math.max(...ns)) / 2;
    const extent = Math.max(Math.max(...es) - Math.min(...es), Math.max(...ns) - Math.min(...ns));
    const W = Math.min(40, Math.max(14, extent + 8));
    const around = within(ce, cn, W / 2);
    const mine = new Set(pts);
    const zs = around.map((j) => cloud.z[j]!);
    const sampleTop = Math.max(...pts.map((j) => cloud.z[j]!));
    const ground = Math.min(...zs);
    const bottom = Math.min(ground - 1, sampleTop + 2 - W);
    const S = PX / W;
    const slabN = Math.max(2, (Math.max(...ns) - Math.min(...ns)) / 2 + 1.5),
      slabE = Math.max(2, (Math.max(...es) - Math.min(...es)) / 2 + 1.5);
    const views = {
      top: around.map((j) => [
        (cloud.e[j]! - ce + W / 2) * S,
        (cn + W / 2 - cloud.n[j]!) * S,
        cloud.z[j]!,
        mine.has(j) ? 1 : 0,
      ]),
      north: around
        .filter((j) => mine.has(j) || Math.abs(cloud.n[j]! - cn) <= slabN)
        .map((j) => [
          (cloud.e[j]! - ce + W / 2) * S,
          (bottom + W - cloud.z[j]!) * S,
          cloud.n[j]!,
          mine.has(j) ? 1 : 0,
        ]),
      east: around
        .filter((j) => mine.has(j) || Math.abs(cloud.e[j]! - ce) <= slabE)
        .map((j) => [
          (cn - cloud.n[j]! + W / 2) * S,
          (bottom + W - cloud.z[j]!) * S,
          cloud.e[j]!,
          mine.has(j) ? 1 : 0,
        ]),
    };
    // Photographs: the State's (shifted as fitted) and NAIP's (TASK-582's shift).
    const photo = (
      cls: string,
      box: [number, number, number, number],
      metres: number,
      de: number,
      dn: number,
    ) => {
      const scale = S * metres;
      const left = -(ce + de - W / 2 - box[0]) * S,
        top = -(box[3] - (cn + dn + W / 2)) * S;
      const width = ((box[2] - box[0]) / metres) * scale,
        height = ((box[3] - box[1]) / metres) * scale;
      return `<div class="${cls}" style="position:absolute;left:${left.toFixed(1)}px;top:${top.toFixed(1)}px;width:${width.toFixed(1)}px;height:${height.toFixed(1)}px"></div>`;
    };
    const [sx, sy] = nysShift[area.name] ?? [0, 0];
    const ring = `<div style="position:absolute;left:${PX / 2 - (extent / 2 + 1.5) * S}px;top:${PX / 2 - (extent / 2 + 1.5) * S}px;width:${(extent + 3) * S}px;height:${(extent + 3) * S}px;border:1.5px solid #e6007e;border-radius:50%"></div>`;
    const tileName = tileCode(`${area.name}|${sample.cls}|${sample.seed}|590`);
    const html = `<div style="font:bold 13px sans-serif;margin-bottom:3px">${tileName} <span style="font-weight:normal;color:#999">${W.toFixed(0)} m across</span></div><div style="display:flex;gap:4px"><div class="p">${photo('nys', [bx0 - 120, by0 - 120, bx1 + 120, by1 + 120], 0.2, sx, sy)}${ring}</div><div class="p">${photo('naip', [bx0 - 30, by0 - 30, bx1 + 30, by1 + 30], 0.6, canopyFit.projection.shift.e, canopyFit.projection.shift.n)}${ring}</div><canvas class="p" id="top" width="${PX}" height="${PX}"></canvas><canvas class="p" id="north" width="${PX}" height="${PX}"></canvas><canvas class="p" id="east" width="${PX}" height="${PX}"></canvas></div>`;
    await page.evaluate(
      ({ html, views }) => {
        document.getElementById('t')!.innerHTML = html;
        for (const [id, pts] of Object.entries(views)) {
          const ctx = (document.getElementById(id) as HTMLCanvasElement).getContext('2d')!;
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, 999, 999);
          // Far first: by height from above, by depth from the sides.
          const sorted = [...pts].sort((p, q) =>
            id === 'top' ? p[2]! - q[2]! : id === 'north' ? q[2]! - p[2]! : q[2]! - p[2]!,
          );
          const zs = pts.map((p) => p[2]!);
          const lo = Math.min(...zs),
            hi = Math.max(...zs);
          for (const p of sorted) {
            if (p[3]) continue;
            const g = id === 'top' ? Math.round(200 - (120 * (p[2]! - lo)) / (hi - lo || 1)) : 150;
            ctx.fillStyle = `rgb(${g},${g},${g})`;
            ctx.fillRect(p[0]! - 1, p[1]! - 1, 2, 2);
          }
          ctx.fillStyle = '#e6007e';
          for (const p of pts) if (p[3]) ctx.fillRect(p[0]! - 1.5, p[1]! - 1.5, 3, 3);
        }
      },
      { html, views },
    );
    const jpeg = await page.locator('#t').screenshot({ type: 'jpeg', quality: 88 });
    tiles.push({
      code: tileName,
      jpeg,
      key: {
        area: area.name,
        class: keyOf[sample.cls],
        code: sample.cls,
        points: pts.length,
        e: +ce.toFixed(1),
        n: +cn.toFixed(1),
      },
    });
  }
}

async function sheets(variant: string) {
  const dir = join(out, 'audit');
  mkdirSync(dir, { recursive: true });
  tiles.sort((p, q) => p.code.localeCompare(q.code));
  const page = await browserPage();
  const perSheet = 12;
  for (let s = 0; s * perSheet < tiles.length; s++) {
    const sheet = tiles.slice(s * perSheet, (s + 1) * perSheet);
    await page.setViewportSize({ width: 1800, height: 1400 });
    await page.setContent(
      `<!doctype html><body style="margin:0;background:#111;font:12px sans-serif;color:#ccc"><div style="display:grid;grid-template-columns:repeat(2,auto);gap:6px;padding:6px">${sheet.map((t) => `<img src="data:image/jpeg;base64,${t.jpeg.toString('base64')}">`).join('')}</div><div style="padding:2px 8px">Per sample, left to right: NYS orthophoto 2022-2025 (leaf-off), NAIP 2019 (leaf-on), LiDAR from above (grey by height, darker lower), LiDAR from the south looking north, LiDAR from the west looking east (a slab about the sample). The sample's points are magenta; the ring marks them on the photographs.</div></body>`,
    );
    await page.screenshot({
      path: join(dir, `${variant}-${String(s + 1).padStart(2, '0')}.jpg`),
      type: 'jpeg',
      quality: 88,
      fullPage: true,
    });
  }
  const keyFile = join(dir, 'key.json');
  const key = existsSync(keyFile)
    ? (JSON.parse(readFileSync(keyFile, 'utf8')) as Record<string, unknown>)
    : {};
  for (const t of tiles) key[t.code] = { ...t.key, variant };
  writeFileSync(keyFile, JSON.stringify(key, null, 1));
  console.log(
    `audit ${variant}: ${tiles.length} tiles on ${Math.ceil(tiles.length / perSheet)} sheets`,
  );
}

for (const area of areas) {
  const a = await runArea(area);
  if (args.includes('--images')) await images(a);
  for (const spec of option('--look')) await look(a, spec);
  if (args.includes('--audit')) await auditArea(a);
}
if (args.includes('--audit')) await sheets(option('--audit')[0] ?? 'audit');
await closeCanopy();
