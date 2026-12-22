// TASK-582: crowns scored against the aerial photograph, a measurement independent of the LiDAR.
// The photograph is NAIP's (USDA, through The National Map's NAIP Plus service, public domain):
// four bands at 0.6 m over Ithaca, flown 2019-09-18, leaf-on. NDVI = (NIR - red) / (NIR + red),
// from the service's raw counts. The brief's 0.30 put half the LiDAR's canopy below it downtown
// (raw counts, no reflectance calibration), so vegetation is NDVI at or above a threshold set per
// area where the LiDAR's canopy and its roofs are told apart with equal error (-0.11 to 0.23 at
// Ithaca, 12 to 22% error). The photograph is an orthophoto on the ground, so anything tall leans
// away from the camera: per area, the overlay fits a shift and a lean per metre of height (the
// projection that best lays the LiDAR's canopy on the photograph's vegetation) and looks every
// crown up where its top appears. The images and anything drawn on them are Ithaca's and stay in
// lidar-data/ (naip/, audit/).
//
//   crowns on vegetation  share of crowns whose core (a disk of a quarter of crownM) is 50% or more
//                         vegetation
//   eave crowns           crowns within 1.5 m of a building outline and not on vegetation
//   canopy found          share of tall vegetation (vegetation on 1 m cells with returns 3 m or more
//                         above the ground, not building) inside a crown's disk (half of crownM)
//   canopy on vegetation  share of crown disk area that is vegetation
//   over footprints       share of footprint area that is vegetation in the photograph (the finder
//                         takes no part where a cell holds a building point)
//   heights               crown top against the highest held-out vegetation return in its core
//   audit tiles           two 80 m tiles per area, photograph and LiDAR side by side, crowns numbered,
//                         named by a hash (lidar-data/audit/key.json says which is which)
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { Class, gridAt, type Cloud, type Grid } from '../../src/importers/lidar/classify';
import { hash01 } from '../../src/importers/lidar/roofs';
import type { Crown } from '../../src/importers/lidar/trees';
import type { City, ContextAreaFeature } from '../../src/schema';
import { localToUtm, type Area } from './load';

const SERVICE = 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer';
const PIXEL_M = 0.6,
  PHOTO_M = 0.3,
  MARGIN_M = 30,
  /** The brief's NDVI threshold; NAIP's raw counts put the LiDAR's canopy at a median of 0.26
   * downtown, so the threshold is set per area instead (`threshold` below). */
  NDVI_BRIEF = 0.3,
  TALL_M = 3;
const dir = 'lidar-data/naip',
  auditDir = 'lidar-data/audit';

let browser: Browser | undefined;
let page: Page | undefined;
export async function browserPage() {
  browser ??= await chromium.launch();
  page ??= await browser.newPage();
  return page;
}
export async function closeCanopy() {
  await browser?.close();
  browser = page = undefined;
}

/** An export of the service over a UTM box, cached; only a PNG is kept. */
async function naip(
  name: string,
  box: [number, number, number, number],
  metres: number,
  bands: string,
  rule: string,
) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  if (!existsSync(file)) {
    const width = Math.round((box[2] - box[0]) / metres),
      height = Math.round((box[3] - box[1]) / metres);
    const url =
      `${SERVICE}/exportImage?bbox=${box.join(',')}&bboxSR=26918&imageSR=26918` +
      `&size=${width},${height}&format=png&pixelType=U8&bandIds=${bands}` +
      `&interpolation=RSP_NearestNeighbor&renderingRule=${encodeURIComponent(
        JSON.stringify({ rasterFunction: rule }),
      )}&f=image`;
    const response = await fetch(url);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!response.ok || bytes[0] !== 0x89 || bytes[1] !== 0x50)
      throw new Error(`${url}: ${response.status} ${response.headers.get('content-type')}`);
    writeFileSync(file, bytes);
  }
  return file;
}

/** A PNG's first two channels, decoded by the browser (no image library). */
export async function channels(file: string) {
  const page = await browserPage();
  const b64 = readFileSync(file).toString('base64');
  const out = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d', { colorSpace: 'srgb' })!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const pairs = new Uint8Array((pixels.length / 4) * 2);
    for (let i = 0, k = 0; i < pixels.length; i += 4, k += 2) {
      pairs[k] = pixels[i]!;
      pairs[k + 1] = pixels[i + 1]!;
    }
    let binary = '';
    for (let i = 0; i < pairs.length; i += 0x8000)
      binary += String.fromCharCode(...pairs.subarray(i, i + 0x8000));
    return { width: image.width, height: image.height, pairs: btoa(binary) };
  }, b64);
  return { width: out.width, height: out.height, pairs: Buffer.from(out.pairs, 'base64') };
}

const median = (v: number[]) =>
  v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]! : NaN;
const quantile = (v: number[], q: number) =>
  v.length ? [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))]! : NaN;
const r2 = (v: number) => (Number.isFinite(v) ? +v.toFixed(2) : null);
const pct = (a: number, b: number) => (b ? +((100 * a) / b).toFixed(1) : null);

function segmentDistance(p: Vec2, a: Vec2, b: Vec2) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
  );
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

export interface CanopyInput {
  area: Area;
  city: City;
  cloud: Cloud & { e: Float64Array; n: Float64Array };
  classes: Uint8Array;
  terrain: Grid;
  crowns: Crown[];
  /** Names the audit images' variant (`phase0`, `final`, ...); no audit when absent. */
  audit?: string;
}

export async function canopyScores(input: CanopyInput) {
  const { area, city, cloud, classes, terrain, crowns } = input;
  const [ax0, ay0, ax1, ay1] = area.box;
  const box: [number, number, number, number] = [
    ax0 - MARGIN_M,
    ay0 - MARGIN_M,
    ax1 + MARGIN_M,
    ay1 + MARGIN_M,
  ];
  const cir = await channels(
    await naip(`${area.name}-nir-red-green.png`, box, PIXEL_M, '3,0,1', 'None'),
  );
  const W = cir.width,
    H = cir.height;
  const ndvi = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const nir = cir.pairs[2 * i]!,
      red = cir.pairs[2 * i + 1]!;
    ndvi[i] = nir + red ? (nir - red) / (nir + red) : 0;
  }
  // Vegetation at a UTM point on the photograph, with the projection's shift and lean.
  let threshold = NDVI_BRIEF;
  let dx = 0,
    dy = 0,
    kx = 0,
    ky = 0;
  const ndviAt = (e: number, n: number, h: number) => {
    const c = Math.floor((e + dx + kx * h - box[0]) / PIXEL_M),
      r = Math.floor((box[3] - (n + dy + ky * h)) / PIXEL_M);
    return c < 0 || r < 0 || c >= W || r >= H ? NaN : ndvi[r * W + c]!;
  };
  const vegetationAt = (e: number, n: number, h: number) => {
    const c = Math.floor((e + dx + kx * h - box[0]) / PIXEL_M),
      r = Math.floor((box[3] - (n + dy + ky * h)) / PIXEL_M);
    if (c < 0 || r < 0 || c >= W || r >= H) return false;
    return ndvi[r * W + c]! >= threshold;
  };

  // The LiDAR on 1 m UTM cells: the highest non-ground, non-building return above the ground; and
  // the highest held-out vegetation return.
  const cols = box[2] - box[0],
    rows = box[3] - box[1];
  const top = new Float32Array(cols * rows).fill(-Infinity);
  const heldTop = new Float32Array(cols * rows).fill(-Infinity);
  const building = new Uint8Array(cols * rows);
  for (let j = 0; j < cloud.count; j++) {
    const c = Math.floor(cloud.e[j]! - box[0]),
      r = Math.floor(cloud.n[j]! - box[1]);
    if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
    const cls = classes[j]!;
    const i = r * cols + c;
    if (cls === Class.building) {
      building[i] = 1;
      continue;
    }
    if (cls === Class.ground || cls === Class.noise) continue;
    const h = cloud.z[j]! - gridAt(terrain, cloud.x[j]!, cloud.y[j]!);
    if (h > top[i]!) top[i] = h;
    if (
      (cls === Class.low || cls === Class.medium || cls === Class.high) &&
      hash01(j) < 0.2 &&
      h > heldTop[i]!
    )
      heldTop[i] = h;
  }
  const centre = (i: number) => ({
    e: box[0] + (i % cols) + 0.5,
    n: box[1] + Math.floor(i / cols) + 0.5,
  });

  // The projection: the shift that best splits open ground from low canopy, then the lean per metre
  // of height for the tall canopy, then the shift again.
  const canopyCells: number[] = [],
    openCells: number[] = [];
  for (let i = 0; i < top.length; i++)
    if (top[i]! >= TALL_M && !building[i]) canopyCells.push(i);
    else if (top[i]! < 0.5 && !building[i]) openCells.push(i);
  const sample = (list: number[], k: number) => list.filter((_, i) => i % k === 0);
  const canopySample = sample(canopyCells, Math.max(1, Math.floor(canopyCells.length / 20000)));
  const openSample = sample(openCells, Math.max(1, Math.floor(openCells.length / 20000)));
  const agreement = () => {
    let hit = 0,
      clear = 0;
    for (const i of canopySample) {
      const { e, n } = centre(i);
      if (vegetationAt(e, n, top[i]!)) hit++;
    }
    for (const i of openSample) {
      const { e, n } = centre(i);
      if (!vegetationAt(e, n, 0)) clear++;
    }
    return hit / (canopySample.length || 1) + clear / (openSample.length || 1);
  };
  const searchShift = () => {
    let best = -1,
      bx = dx,
      by = dy;
    for (let sx = -3; sx <= 3.001; sx += 0.3)
      for (let sy = -3; sy <= 3.001; sy += 0.3) {
        dx = sx;
        dy = sy;
        const a = agreement();
        if (a > best) [best, bx, by] = [a, sx, sy];
      }
    [dx, dy] = [bx, by];
    return best;
  };
  const before = agreement();
  searchShift();
  const searchLean = () => {
    let best = -1,
      bkx = 0,
      bky = 0;
    for (let sx = -0.5; sx <= 0.501; sx += 0.025)
      for (let sy = -0.5; sy <= 0.501; sy += 0.025) {
        kx = sx;
        ky = sy;
        const a = agreement();
        if (a > best) [best, bkx, bky] = [a, sx, sy];
      }
    [kx, ky] = [bkx, bky];
  };
  searchLean();
  searchShift();
  // The threshold: where the LiDAR's canopy (non-building cells with returns 3 m up) and roofs
  // (cells with building points, at 6 m) are told apart with equal error. Then the projection again.
  const roofCells: number[] = [];
  for (let i = 0; i < building.length; i++) if (building[i]) roofCells.push(i);
  const values = (cells: number[], h: (i: number) => number) =>
    sample(cells, Math.max(1, Math.floor(cells.length / 20000)))
      .map((i) => {
        const { e, n } = centre(i);
        return ndviAt(e, n, h(i));
      })
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
  const canopyNdvi = values(canopyCells, (i) => top[i]!),
    roofNdvi = values(roofCells, () => 6);
  const below = (v: number[], t: number) => {
    let lo = 0,
      hi = v.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (v[mid]! < t) lo = mid + 1;
      else hi = mid;
    }
    return lo / (v.length || 1);
  };
  let gap = Infinity;
  for (let t = -0.5; t <= 0.6; t += 0.01) {
    const g = Math.abs(below(canopyNdvi, t) - (1 - below(roofNdvi, t)));
    if (g < gap) [gap, threshold] = [g, +t.toFixed(2)];
  }
  const equalError = below(canopyNdvi, threshold);
  searchLean();
  searchShift();
  const fitted = agreement();

  // Crowns in UTM.
  const inArea = (e: number, n: number) => e >= ax0 && e < ax1 && n >= ay0 && n < ay1;
  const utm = crowns.map((c) => {
    const [e, n] = localToUtm(city, c.pos) as unknown as [number, number];
    return { crown: c, e, n };
  });
  const own = utm.filter((c) => inArea(c.e, c.n));
  // Building outlines near the area, in UTM.
  const outlines: { ring: Vec2[] }[] = [];
  for (const f of city.context?.features ?? []) {
    if (f.kind !== 'area' || f.class !== 'building') continue;
    const ring = (f as ContextAreaFeature).rings[0]!.map((p) => {
      const [e, n] = localToUtm(city, p) as unknown as [number, number];
      return { x: e, y: n };
    });
    if (ring.some((p) => p.x >= box[0] && p.x <= box[2] && p.y >= box[1] && p.y <= box[3]))
      outlines.push({ ring });
  }
  const outlineDistance = (p: Vec2) => {
    let best = Infinity;
    for (const { ring } of outlines) {
      if (pointInPolygon(p, ring)) return 0;
      for (let i = 1; i < ring.length; i++)
        best = Math.min(best, segmentDistance(p, ring[i - 1]!, ring[i]!));
    }
    return best;
  };
  const disk = (e: number, n: number, radius: number, h: number) => {
    let veg = 0,
      all = 0;
    const step = PIXEL_M / 2;
    for (let x = -radius; x <= radius + 1e-9; x += step)
      for (let y = -radius; y <= radius + 1e-9; y += step) {
        if (x * x + y * y > radius * radius) continue;
        all++;
        if (vegetationAt(e + x, n + y, h)) veg++;
      }
    return { veg, all };
  };
  let onVegetation = 0,
    eave = 0,
    diskVeg = 0,
    diskAll = 0;
  const heightErrors: number[] = [];
  const nearOutline: number[] = [];
  const judged = own.map(({ crown, e, n }) => {
    const h = crown.heightM * 0.8;
    const core = disk(e, n, Math.max(PIXEL_M, crown.crownM / 4), h);
    const whole = disk(e, n, crown.crownM / 2, h);
    diskVeg += whole.veg;
    diskAll += whole.all;
    const on = core.veg >= 0.5 * core.all;
    if (on) onVegetation++;
    const d = outlineDistance({ x: e, y: n });
    if (d <= 1.5) nearOutline.push(d);
    if (d <= 1.5 && !on) eave++;
    let held = -Infinity;
    const radius = Math.max(1, crown.crownM / 4);
    for (let x = Math.floor(e - radius); x <= Math.floor(e + radius); x++)
      for (let y = Math.floor(n - radius); y <= Math.floor(n + radius); y++) {
        const c = x - box[0],
          r = y - box[1];
        if (c >= 0 && r >= 0 && c < cols && r < rows) held = Math.max(held, heldTop[r * cols + c]!);
      }
    if (Number.isFinite(held)) heightErrors.push(crown.heightM - held);
    return { crown, e, n, on, d };
  });

  // Canopy found: tall vegetation cells in the area inside a crown's disk.
  const bucket = new Map<string, { e: number; n: number; r: number }[]>();
  for (const { crown, e, n } of utm) {
    const key = `${Math.floor(e / 10)},${Math.floor(n / 10)}`;
    let list = bucket.get(key);
    if (!list) bucket.set(key, (list = []));
    list.push({ e, n, r: crown.crownM / 2 });
  }
  const covered = (e: number, n: number) => {
    for (let i = Math.floor(e / 10) - 1; i <= Math.floor(e / 10) + 1; i++)
      for (let j = Math.floor(n / 10) - 1; j <= Math.floor(n / 10) + 1; j++)
        for (const c of bucket.get(`${i},${j}`) ?? [])
          if (Math.hypot(c.e - e, c.n - n) <= c.r) return true;
    return false;
  };
  let tall = 0,
    found = 0;
  for (const i of canopyCells) {
    const { e, n } = centre(i);
    if (!inArea(e, n) || !vegetationAt(e, n, top[i]!)) continue;
    tall++;
    if (covered(e, n)) found++;
  }
  // Vegetation over footprints in the area: photograph pixels at roof height (the cell's top, or
  // 6 m) inside an outline.
  let footprintAll = 0,
    footprintVeg = 0;
  for (let i = 0; i < top.length; i++) {
    if (!building[i]) continue;
    const { e, n } = centre(i);
    if (!inArea(e, n)) continue;
    footprintAll++;
    if (vegetationAt(e, n, 6)) footprintVeg++;
  }

  // NDVI where the LiDAR sees canopy, roofs and open ground: how well the threshold splits them.
  const ndviBy = (cells: number[], h: (i: number) => number) => {
    const v = cells
      .map((i) => {
        const { e, n } = centre(i);
        return inArea(e, n) ? ndviAt(e, n, h(i)) : NaN;
      })
      .filter(Number.isFinite);
    return [0.1, 0.25, 0.5, 0.75, 0.9].map((q) => r2(quantile(v, q)));
  };
  const ndviQuantiles = {
    canopy: ndviBy(canopyCells, (i) => top[i]!),
    roof: ndviBy(roofCells, () => 6),
    open: ndviBy(openCells, () => 0),
  };

  if (input.audit)
    await drawAudit(input, box, { dx, dy, kx, ky }, top, building, utm, outlines, {
      eave: judged.filter((j) => !j.on && j.d <= 1.5),
      inside: judged.filter((j) => j.on && j.d === 0),
      ...lostSheet(input.area.name, judged),
    });

  return {
    projection: {
      shift: { e: r2(dx), n: r2(dy) },
      leanPerMetre: { e: +kx.toFixed(3), n: +ky.toFixed(3) },
      agreementBefore: r2(before),
      agreement: r2(fitted),
    },
    vegetationThreshold: { ndvi: threshold, equalErrorPct: r2(100 * equalError) },
    ndviQuantiles,
    crowns: own.length,
    onVegetation: pct(onVegetation, own.length),
    eave: { crowns: eave, share: pct(eave, own.length), withinOutline1_5m: nearOutline.length },
    insideOutline: {
      crowns: judged.filter((j) => j.d === 0).length,
      onVegetation: judged.filter((j) => j.d === 0 && j.on).length,
    },
    canopyFound: pct(found, tall),
    tallVegetationCells: tall,
    canopyOnVegetation: pct(diskVeg, diskAll),
    overFootprints: pct(footprintVeg, footprintAll),
    heights: {
      n: heightErrors.length,
      bias: r2(median(heightErrors)),
      median: r2(median(heightErrors.map(Math.abs))),
      p90: r2(quantile(heightErrors.map(Math.abs), 0.9)),
    },
    small: { crowns: own.filter((c) => c.crown.crownM <= 3.01).length },
    all: judged.map((j) => ({
      e: r2(j.e),
      n: r2(j.n),
      heightM: r2(j.crown.heightM),
      crownM: r2(j.crown.crownM),
      on: j.on,
      outlineM: r2(j.d),
    })),
    falseCandidates: judged
      .filter((j) => !j.on)
      .map((j) => ({
        e: r2(j.e),
        n: r2(j.n),
        heightM: r2(j.crown.heightM),
        crownM: r2(j.crown.crownM),
        outlineM: r2(j.d),
      })),
  };
}

/** A crown a contact sheet centres on: one of this run's, or (lost) one of an earlier run's. */
interface Focus {
  e: number;
  n: number;
  crown?: { heightM: number; crownM: number };
  heightM?: number;
  crownM?: number;
}

/** With CITYFLOWS_CANOPY_BEFORE=<dir> (a copy of an earlier lidar-data/out), the crowns that were
 * on vegetation then and have no crown within 2 m now: the trees a change lost. */
function lostSheet(area: string, now: { e: number; n: number }[]): Record<string, Focus[]> {
  const dir = process.env.CITYFLOWS_CANOPY_BEFORE;
  if (!dir) return {};
  const before = JSON.parse(readFileSync(join(dir, `canopy-${area}.json`), 'utf8')) as {
    all: (Focus & { on: boolean })[];
  };
  const lost = before.all.filter(
    (b) => b.on && !now.some((c) => Math.hypot(c.e - b.e, c.n - b.n) < 2),
  );
  console.error(`${area}: ${lost.length} crowns on vegetation lost`);
  return { lost };
}

/** The audit tiles: photograph (left, crowns where their tops appear) and LiDAR heights (right,
 * crowns at their positions), both with the outlines; named by a hash. With `sheet`, also a contact
 * sheet of the crowns the photograph calls eaves (lidar-data/audit/sheet-<area>-<variant>.jpg). */
async function drawAudit(
  input: CanopyInput,
  box: [number, number, number, number],
  p: { dx: number; dy: number; kx: number; ky: number },
  top: Float32Array,
  building: Uint8Array,
  utm: { crown: Crown; e: number; n: number }[],
  outlines: { ring: Vec2[] }[],
  sheets: Record<string, Focus[]>,
) {
  const { area } = input;
  mkdirSync(auditDir, { recursive: true });
  const photo = await naip(`${area.name}-rgb.png`, box, PHOTO_M, '0,1,2', 'None');
  const photoUrl = `data:image/png;base64,${readFileSync(photo).toString('base64')}`;
  const keyFile = join(auditDir, 'key.json');
  const key = existsSync(keyFile)
    ? (JSON.parse(readFileSync(keyFile, 'utf8')) as Record<string, unknown>)
    : {};
  const cols = box[2] - box[0];
  const page = await browserPage();

  /** The two panels of a square tile in UTM, S px a metre; crowns numbered in reading order. */
  const panels = (tile: [number, number, number, number], S: number, focus?: Focus) => {
    const size = (tile[2] - tile[0]) * S;
    const inTile = utm.filter(
      (c) => c.e >= tile[0] - 3 && c.e <= tile[2] + 3 && c.n >= tile[1] - 3 && c.n <= tile[3] + 3,
    );
    inTile.sort(
      (a, b) => Math.floor((tile[3] - a.n) / 20) - Math.floor((tile[3] - b.n) / 20) || a.e - b.e,
    );
    const toPx = (e: number, n: number) => [(e - tile[0]) * S, (tile[3] - n) * S] as const;
    const lean = (e: number, n: number, h: number) =>
      toPx(e + p.dx + p.kx * h, n + p.dy + p.ky * h);
    const outlineSvg = (shift: boolean) =>
      outlines
        .map(
          ({ ring }) =>
            `<polygon points="${ring
              .map((q) =>
                (shift ? lean(q.x, q.y, 0) : toPx(q.x, q.y)).map((v) => v.toFixed(1)).join(','),
              )
              .join(' ')}" fill="none" stroke="#fff" stroke-width="1.5" stroke-opacity=".8"/>`,
        )
        .join('');
    const crownSvg = (shift: boolean) =>
      inTile
        .map((c, k) => {
          const [cx, cy] = shift ? lean(c.e, c.n, c.crown.heightM * 0.8) : toPx(c.e, c.n);
          const colour =
            focus && Math.hypot(c.e - focus.e, c.n - focus.n) < 0.01 ? '#ff3b30' : '#ffd400';
          return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${((c.crown.crownM / 2) * S).toFixed(1)}" fill="none" stroke="${colour}" stroke-width="2"/>${focus ? '' : `<text x="${cx.toFixed(1)}" y="${(cy + 5).toFixed(1)}" fill="#ffd400" stroke="#000" stroke-width="3" paint-order="stroke" text-anchor="middle" style="font:bold 14px sans-serif">${k + 1}</text>`}`;
        })
        .join('') +
      (focus && !focus.crown
        ? (() => {
            const h = focus.heightM ?? 0;
            const [cx, cy] = shift ? lean(focus.e, focus.n, h * 0.8) : toPx(focus.e, focus.n);
            return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(((focus.crownM ?? 3) / 2) * S).toFixed(1)}" fill="none" stroke="#ff3b30" stroke-width="2" stroke-dasharray="5 4"/>`;
          })()
        : '');
    const cells: string[] = [];
    for (let e = Math.floor(tile[0]); e < tile[2]; e++)
      for (let n = Math.floor(tile[1]); n < tile[3]; n++) {
        const c = e - box[0],
          r = n - box[1];
        if (c < 0 || r < 0 || c >= cols || r >= box[3] - box[1]) continue;
        const i = r * cols + c;
        const [px, py] = toPx(e, n + 1);
        if (building[i])
          cells.push(`<rect x="${px}" y="${py}" width="${S}" height="${S}" fill="#888"/>`);
        else if (top[i]! >= 1) {
          const h = Math.min(1, top[i]! / 25);
          cells.push(
            `<rect x="${px}" y="${py}" width="${S}" height="${S}" fill="rgb(${Math.round(30 * (1 - h))},${Math.round(90 + 140 * h)},${Math.round(40 + 40 * h)})"/>`,
          );
        }
      }
    const offsetX = -(tile[0] - box[0]) * S,
      offsetY = -(box[3] - tile[3]) * S;
    const photoW = (box[2] - box[0]) * S;
    const html = `<div style="display:flex;gap:6px">
<div style="position:relative;width:${size}px;height:${size}px;overflow:hidden">
<img src="${photoUrl}" style="position:absolute;left:${offsetX}px;top:${offsetY}px;width:${photoW}px">
<svg width="${size}" height="${size}" style="position:absolute;inset:0">${outlineSvg(true)}${crownSvg(true)}</svg></div>
<div style="position:relative;width:${size}px;height:${size}px;background:#2a2a2a">
<svg width="${size}" height="${size}" style="position:absolute;inset:0">${cells.join('')}${outlineSvg(false)}${crownSvg(false)}</svg></div></div>`;
    return { html, size, inTile };
  };
  const shoot = async (html: string, width: number, height: number, file: string) => {
    await page.setViewportSize({ width, height });
    await page.setContent(
      `<!doctype html><body style="margin:0;background:#111;font:14px sans-serif;color:#eee">${html}</body>`,
    );
    await page.screenshot({ path: file, type: 'jpeg', quality: 88 });
  };

  const [x0, y0] = area.box;
  const tiles: [number, number, number, number][] = [
    [x0 + 40, y0 + 40, x0 + 120, y0 + 120],
    [x0 + 180, y0 + 180, x0 + 260, y0 + 260],
  ];
  for (const [t, tile] of tiles.entries()) {
    const name = createHash('sha256')
      .update(`${area.name}|${t}|${input.audit}|582`)
      .digest('hex')
      .slice(0, 10);
    const { html, size, inTile } = panels(tile, 8);
    await shoot(
      `<div style="padding:8px">${html}</div><div style="padding:0 8px 8px">Tile ${name}: left, NAIP 2019-09-18 (USDA, public domain), crowns where their tops appear; right, LiDAR heights above the ground (green, brighter is taller; buildings grey), crowns at their positions. 80 m square, north up.</div>`,
      2 * size + 22,
      size + 60,
      join(auditDir, `${name}.jpg`),
    );
    key[name] = {
      area: area.name,
      tile: t,
      variant: input.audit,
      crowns: inTile.map((c, k) => ({
        n: k + 1,
        e: r2(c.e),
        north: r2(c.n),
        heightM: r2(c.crown.heightM),
        crownM: r2(c.crown.crownM),
      })),
    };
  }
  writeFileSync(keyFile, JSON.stringify(key, null, 1));

  // The contact sheets: up to 24 crowns each (red), 24 m around each.
  for (const [sheet, list] of Object.entries(sheets)) {
    const chosen = list.slice(0, 24);
    if (!chosen.length) continue;
    const items = chosen.map((c, k) => {
      const tile: [number, number, number, number] = [c.e - 12, c.n - 12, c.e + 12, c.n + 12];
      const heightM = c.crown?.heightM ?? c.heightM ?? 0,
        crownM = c.crown?.crownM ?? c.crownM ?? 0;
      const { html } = panels(tile, 8, c);
      return `<div style="padding:4px"><div>${k + 1}: ${heightM.toFixed(1)} m high, ${crownM.toFixed(1)} m across${c.crown ? '' : ' (lost)'}</div>${html}</div>`;
    });
    const perRow = 4;
    await shoot(
      `<div style="display:grid;grid-template-columns:repeat(${perRow},auto);gap:6px;padding:6px">${items.join('')}</div>`,
      perRow * (2 * 192 + 20) + 20,
      Math.ceil(items.length / perRow) * (192 + 30) + 20,
      join(auditDir, `sheet-${area.name}-${input.audit}-${sheet}.jpg`),
    );
  }
}
