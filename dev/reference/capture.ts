import { chromium, type Browser, type Page } from '@playwright/test';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createGeoReference, lonLatToLocal } from '../../src/geo/projection';
import type { Vec2 } from '../../src/geo/vec2';
import { polygonSources } from '../../src/importers/osm/buildings';
import { parseOsm, type OsmData } from '../../src/importers/osm/parse';
import {
  BLOCK_STREETS,
  fingerprint,
  streetClass,
  type Bbox,
} from '../../src/importers/reference/fingerprint';
import {
  compareFingerprint,
  targetKeyOf,
  type Targets,
} from '../../src/importers/reference/targets';

// TASK-562: the matched capture series. For each reference area (fixtures/reference) or generated
// town (TASK-556's generator, when this checkout has it) it writes, with one renderer and fixed
// cameras, so that two series differ by their geometry only:
//
//   <out>/<series>/figure-ground.png  buildings black on white, plan view, 0.5 m a pixel
//                  map2d.png          the app's 2D map, 1 m a pixel, the study square
//                  oblique-a.png      the 3D view, Model city, pitch 60°, bearing 30°, 7 px/m at
//                                     the centre: the town's inside only, never its edge
//                  oblique-b.png      the same from bearing 210°
//                  street.png         the 3D view from 1.7 m on a typical street that runs on 60 m
//                                     inside the square, the eye 10 m in from a vertex (clear of the
//                                     junction), looking level along it, the line of sight inside
//                                     the square for 150 m where any street allows
//                  fingerprint.json   src/importers/reference/fingerprint.ts over the study square
//                  meta.json          kind (reference or generated: what the judge reads,
//                                     bench/judge), morphology, seed, bbox, source (the extract or
//                                     the generator's options), cameras, light; a generated town's
//                                     check against its morphology's targets
//   <out>/contact-sheet.png           every reference's figure-ground at 1.5 m a pixel, labelled
//
// Light: Fixed, 21 June 15:00 at 48° N 10° E (Europe/Berlin), summer foliage, for every series
// wherever it lies. The app is a test build (the `window.cityflows` hooks):
//
//   npm run build -- --mode test && npx vite preview --mode test --port 5762
//   node --experimental-strip-types --import ./bench/register.ts dev/reference/capture.ts
//        --url http://127.0.0.1:5762/ --out <dir> [--refs all|id,id] [--generated m:seed[:size[:preset]],...]
//        [--only figure-ground,map2d,oblique,street] [--sheet]

const args = process.argv.slice(2);
const opt = (name: string, fallback: string | null = null) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? fallback : args[i + 1]!;
};
const url = opt('url', 'http://127.0.0.1:5762/')!;
const out = opt('out', 'series')!;
const refs = opt('refs', 'all')!;
const generated = opt('generated');
const only = new Set(opt('only', 'figure-ground,map2d,oblique,street')!.split(','));
const sheet = args.includes('--sheet');

export const FIGURE_GROUND_M_PER_PX = 0.5;
export const MAP2D_M_PER_PX = 1;
// Steep and close enough that the frame's ground (about 110 m behind the centre to 135 m beyond it,
// 165 m either side at the far edge) lies inside the smallest square (500 m): the frame shows the
// town's inside only, never its edge or the field round a generated town (TASK-563's judge read the
// edge as a giveaway). `edgeInFrame` in meta.json records a check of every series.
const OBLIQUE = { pitch: 60, zoom: 7, bearings: { a: 30, b: 210 } };
// The target is `lookM` ahead: the 3D view's near plane is a tenth of the distance to its target,
// and the ground 4 m in front of the eye must stay in it.
// `sightM`: the eye's line of sight stays inside the square at least this far (else the longest).
const STREET = { eyeHeightM: 1.7, backM: 10, aheadM: 60, lookM: 15, sightM: 150 };
const LIGHT = {
  mode: 'fixed' as const,
  date: '2026-06-21',
  time: '15:00',
  location: { lon: 10, lat: 48 },
  timeZone: 'Europe/Berlin',
  foliageSeason: 'summer' as const,
  focalBlur: false,
};
const VIEWPORT = { width: 1600, height: 1300 };

interface Series {
  id: string;
  kind: 'reference' | 'generated';
  morphology: string;
  /** The targets it is checked against: its morphology's, or its preset's own (TASK-557). */
  targetKey: string;
  name: string;
  xml: string;
  bbox: Bbox;
  sizeM: number;
  seed: number | null;
  source: Record<string, unknown>;
}

const manifest = JSON.parse(readFileSync('fixtures/reference/manifest.json', 'utf8')) as {
  areas: {
    id: string;
    morphology: string;
    targets?: string;
    place: string;
    sizeM: number;
    bbox: Bbox;
    fetch: Record<string, unknown>;
  }[];
};

const targets = existsSync('fixtures/reference/targets.json')
  ? (JSON.parse(readFileSync('fixtures/reference/targets.json', 'utf8')) as Record<string, Targets>)
  : {};

async function seriesList(): Promise<Series[]> {
  const list: Series[] = [];
  for (const area of manifest.areas) {
    if (refs === 'none' || (refs !== 'all' && !refs.split(',').includes(area.id))) continue;
    list.push({
      id: area.id,
      kind: 'reference',
      morphology: area.morphology,
      targetKey: targetKeyOf(area),
      name: area.place,
      xml: gunzipSync(readFileSync(`fixtures/reference/${area.id}.osm.gz`)).toString('utf8'),
      bbox: area.bbox,
      sizeM: area.sizeM,
      seed: null,
      source: {
        file: `fixtures/reference/${area.id}.osm.gz`,
        ...area.fetch,
        attribution: '© OpenStreetMap contributors, ODbL 1.0',
      },
    });
  }
  if (!generated) return list;
  // TASK-556's generator; this checkout may not have it yet.
  const generator = '../../src/citygen/morphology/generate.ts';
  const xmlModule = '../../src/citygen/xml.ts';
  let gen: {
    generate(o: object): { country: string; options: { sizeM: number; params: object } };
    morphologyOf(id: string): { presets?: Record<string, object> };
    generatedXml(g: object): string;
  };
  let planLonLat: (country: string, p: Vec2) => { lon: number; lat: number };
  try {
    gen = await import(generator);
    ({ planLonLat } = await import(xmlModule));
    if (typeof planLonLat !== 'function') throw new Error('no planLonLat');
  } catch (error) {
    throw new Error(
      "Generated capture needs TASK-556's generator (src/citygen/morphology) in this checkout",
      { cause: error },
    );
  }
  for (const spec of generated.split(',')) {
    // TASK-557: a fourth field names a preset (its name in words joined by dashes); it is checked
    // against the preset's own targets where its references have them.
    const [morphology, seedText, sizeText, presetSlug] = spec.split(':');
    const seed = Number(seedText ?? 1);
    const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const presets = gen.morphologyOf(morphology!).presets ?? {};
    const presetName = presetSlug
      ? Object.keys(presets).find((name) => slug(name) === presetSlug)
      : undefined;
    if (presetSlug && !presetName) throw new Error(`No preset ${presetSlug} of ${morphology}`);
    const targetKey =
      presetSlug && targets[`${morphology}/${presetSlug}`]
        ? `${morphology}/${presetSlug}`
        : morphology!;
    const reference =
      manifest.areas.find((a) => targetKeyOf(a) === targetKey) ??
      manifest.areas.find((a) => a.morphology === morphology);
    const sizeM = Number(sizeText || reference?.sizeM || 600);
    const options = {
      morphology,
      seed,
      styleSeed: seed,
      sizeM,
      ...(presetName && { params: presets[presetName] }),
    };
    const plan = gen.generate(options);
    const half = plan.options.sizeM / 2;
    const sw = planLonLat(plan.country, { x: -half, y: -half });
    const ne = planLonLat(plan.country, { x: half, y: half });
    list.push({
      id: `gen-${morphology}${presetSlug ? `-${presetSlug}` : ''}-s${seed}-${plan.options.sizeM}`,
      kind: 'generated',
      morphology: morphology!,
      targetKey,
      name: `Generated ${morphology}${presetName ? ` (${presetName})` : ''}, seed ${seed}`,
      xml: gen.generatedXml(plan),
      bbox: [
        Math.min(sw.lon, ne.lon),
        Math.min(sw.lat, ne.lat),
        Math.max(sw.lon, ne.lon),
        Math.max(sw.lat, ne.lat),
      ],
      sizeM: plan.options.sizeM,
      seed,
      source: { generator: 'src/citygen/morphology (TASK-556)', options: plan.options },
    });
  }
  return list;
}

/** The study square in the app's local frame (the importer's origin is the bbox centre). */
function frameOf(bbox: Bbox) {
  const geo = createGeoReference({ lon: (bbox[0] + bbox[2]) / 2, lat: (bbox[1] + bbox[3]) / 2 });
  const nw = lonLatToLocal(geo, { lon: bbox[0], lat: bbox[3] });
  const se = lonLatToLocal(geo, { lon: bbox[2], lat: bbox[1] });
  return { geo, minX: nw.x, minY: nw.y, maxX: se.x, maxY: se.y };
}

/** Building rings in figure-ground pixels. */
function figureRings(data: OsmData, bbox: Bbox): number[][][] {
  const f = frameOf(bbox);
  const nodes = new Map(data.node.map((n) => [n.id, lonLatToLocal(f.geo, n)]));
  const shapes: number[][][] = [];
  for (const s of polygonSources(
    data,
    (t) => !!t.building && !['no', 'roof', 'carport', 'canopy'].includes(t.building),
  )) {
    const rings = s.rings.flatMap(({ ids }) => {
      const ring = ids.map((id) => nodes.get(id));
      if (ring.some((p) => !p)) return [];
      return [
        ring.flatMap((p) => [
          (p!.x - f.minX) / FIGURE_GROUND_M_PER_PX,
          (p!.y - f.minY) / FIGURE_GROUND_M_PER_PX,
        ]),
      ];
    });
    if (rings.length) shapes.push(rings);
  }
  return shapes;
}

/** A typical street: of the block streets' most common class in the square, the point nearest
 *  the centre from which the street runs on `aheadM` inside the square; eye there, target ahead. */
function typicalStreet(data: OsmData, bbox: Bbox) {
  const f = frameOf(bbox);
  const centre = { x: (f.minX + f.maxX) / 2, y: (f.minY + f.maxY) / 2 };
  const nodes = new Map(data.node.map((n) => [n.id, lonLatToLocal(f.geo, n)]));
  const within = (p: Vec2) =>
    p.x > f.minX + 5 && p.x < f.maxX - 5 && p.y > f.minY + 5 && p.y < f.maxY - 5;
  const ways = data.way
    .filter((w) => BLOCK_STREETS.has(w.tag.highway ?? '') && w.tag.area !== 'yes')
    .map((w) => ({
      cls: streetClass(w.tag)!,
      points: w.nd.map((id) => nodes.get(id)!).filter(Boolean),
    }));
  const length = new Map<string, number>();
  for (const w of ways)
    for (let i = 1; i < w.points.length; i++)
      if (within(w.points[i]!) && within(w.points[i - 1]!))
        length.set(
          w.cls,
          (length.get(w.cls) ?? 0) +
            Math.hypot(w.points[i]!.x - w.points[i - 1]!.x, w.points[i]!.y - w.points[i - 1]!.y),
        );
  const cls = [...length].sort((a, b) => b[1] - a[1])[0]?.[0];
  let best: { eye: Vec2; target: Vec2; d: number; sight: number; cls: string } | null = null;
  for (const w of ways) {
    if (w.cls !== cls) continue;
    for (const pts of [w.points, [...w.points].reverse()])
      for (let i = 0; i < pts.length - 1; i++) {
        const eye = pts[i]!;
        if (!within(eye)) continue;
        // Walk `backM + aheadM` along the street; the eye stands `backM` in.
        let left = STREET.backM + STREET.aheadM,
          k = i,
          target: Vec2 | null = null;
        while (k < pts.length - 1) {
          const a = pts[k]!,
            b = pts[k + 1]!;
          const l = Math.hypot(b.x - a.x, b.y - a.y);
          if (!within(b) && l >= left) {
            target = null;
            break;
          }
          if (l >= left) {
            target = { x: a.x + ((b.x - a.x) * left) / l, y: a.y + ((b.y - a.y) * left) / l };
            break;
          }
          if (!within(b)) break;
          left -= l;
          k++;
        }
        if (!target || !within(target)) continue;
        const from = along(pts.slice(i), STREET.backM),
          to = along(pts.slice(i), STREET.backM + STREET.lookM);
        // How far the line of sight runs inside the square.
        const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
        const ux = (to.x - from.x) / len,
          uy = (to.y - from.y) / len;
        let sight = 0;
        while (
          sight < STREET.sightM &&
          within({ x: from.x + ux * (sight + 5), y: from.y + uy * (sight + 5) })
        )
          sight += 5;
        const d = Math.hypot(eye.x - centre.x, eye.y - centre.y);
        const better =
          !best ||
          Math.min(sight, STREET.sightM) > Math.min(best.sight, STREET.sightM) ||
          (Math.min(sight, STREET.sightM) === Math.min(best.sight, STREET.sightM) && d < best.d);
        if (better) best = { eye: from, target: to, d, sight, cls: cls! };
      }
  }
  return best;
}

/** The point `m` metres along the polyline. */
function along(points: Vec2[], m: number): Vec2 {
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1]!,
      b = points[k]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l >= m) return { x: a.x + ((b.x - a.x) * m) / l, y: a.y + ((b.y - a.y) * m) / l };
    m -= l;
  }
  return points.at(-1)!;
}

async function figureGround(page: Page, rings: number[][][], sizePx: number, path: string) {
  const png = await page.evaluate(
    async ({ rings, size }) => {
      const canvas = new OffscreenCanvas(size, size);
      const g = canvas.getContext('2d')!;
      g.fillStyle = '#fff';
      g.fillRect(0, 0, size, size);
      g.fillStyle = '#000';
      for (const shape of rings) {
        g.beginPath();
        for (const ring of shape) {
          g.moveTo(ring[0]!, ring[1]!);
          for (let i = 2; i < ring.length; i += 2) g.lineTo(ring[i]!, ring[i + 1]!);
          g.closePath();
        }
        g.fill('evenodd');
      }
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return btoa(s);
    },
    { rings, size: sizePx },
  );
  writeFileSync(path, Buffer.from(png, 'base64'));
}

const settle = (page: Page, ms = 2500) =>
  page.waitForTimeout(ms).then(() =>
    page.evaluate(async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r));
    }),
  );

async function openApp(browser: Browser) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Offline: no map tiles, terrain or fonts from the network, as the other review tools.
  await page.route(/^https:\/\//, (r) => r.abort());
  const address = new URL(url);
  address.searchParams.set('city', 'grid5x5');
  await page.goto(address.href);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Play').click({ trial: true });
  return { context, page, errors, button };
}

async function capture(browser: Browser, s: Series) {
  const dir = join(out, s.id);
  mkdirSync(dir, { recursive: true });
  const data = parseOsm(s.xml);
  if (typeof data === 'string') throw new Error(`${s.id}: ${data}`);
  const f = frameOf(s.bbox);
  const centre = { x: (f.minX + f.maxX) / 2, y: (f.minY + f.maxY) / 2 };
  const street = typicalStreet(data, s.bbox);
  const fp = fingerprint(data, s.bbox);
  writeFileSync(join(dir, 'fingerprint.json'), JSON.stringify(fp, null, 2) + '\n');
  const { context, page, errors, button } = await openApp(browser);
  const edgeInFrame: Record<string, boolean> = {};
  if (only.has('figure-ground'))
    await figureGround(
      page,
      figureRings(data, s.bbox),
      Math.round((f.maxX - f.minX) / FIGURE_GROUND_M_PER_PX),
      join(dir, 'figure-ground.png'),
    );
  if (only.has('map2d') || only.has('oblique') || only.has('street')) {
    // TASK-570: a generated town draws its design themes, as in the lab.
    await page.evaluate(
      ({ xml, bbox, name, themes }) => window.cityflows!.openOsm(xml, bbox, name, themes),
      { xml: s.xml, bbox: s.bbox, name: s.name, themes: s.kind === 'generated' },
    );
    await page.evaluate((light) => window.cityflows!.setModelStyle(light), LIGHT);
    // Map labels off: street names would tell a generated town from a real one.
    const show = page
      .getByRole('navigation', { name: 'Panels' })
      .getByRole('button', { name: 'Show', exact: true });
    await show.click();
    const layers = page.getByRole('region', { name: 'Map layers' });
    const closed = layers.locator('.disclosure-header[aria-expanded="false"]');
    while ((await closed.count()) > 0) await closed.first().click();
    const labels = layers.getByRole('switch', { name: 'All labels layers' });
    if (await labels.isChecked()) await labels.uncheck();
    await show.click();
    for (const name of ['Hide sidebar', 'Hide inspector'])
      if (await button(name).isVisible()) await button(name).click();
    await page.addStyleTag({ content: '.map-corner { visibility: hidden !important; }' });
    await page.mouse.move(0, 0);
  }
  if (only.has('map2d')) {
    const canvas = page.locator('canvas[data-view="2d"]');
    await page.evaluate(({ centre, zoom }) => window.cityflows!.setView2D!(centre, zoom), {
      centre,
      zoom: 1 / MAP2D_M_PER_PX,
    });
    await settle(page, 1500);
    const box = (await canvas.boundingBox())!;
    const w = (f.maxX - f.minX) / MAP2D_M_PER_PX,
      h = (f.maxY - f.minY) / MAP2D_M_PER_PX;
    await page.screenshot({
      path: join(dir, 'map2d.png'),
      clip: {
        x: Math.round(box.x + box.width / 2 - w / 2),
        y: Math.round(box.y + box.height / 2 - h / 2),
        width: Math.round(Math.min(w, box.width)),
        height: Math.round(Math.min(h, box.height)),
      },
    });
  }
  if (only.has('oblique') || only.has('street')) {
    await button('3D').click();
    // Off the button: its tooltip would show in the frames.
    await page.mouse.move(0, VIEWPORT.height - 1);
    await page.waitForFunction(
      () =>
        document.querySelector('canvas[data-view="3d"]')?.getAttribute('data-build-ms') &&
        window.cityflows?.view3D?.(),
    );
    await page.evaluate(
      () =>
        ((window as { cityflowsRenderContinuously?: boolean }).cityflowsRenderContinuously = true),
    );
    const canvas3D = page.getByLabel('3D city view', { exact: true });
    // The square's outline every 10 m, to check that no part of it shows in an oblique frame.
    const outline: Vec2[] = [];
    for (let t = 0; t <= 1; t += 10 / (f.maxX - f.minX))
      for (const [x, y] of [
        [f.minX + t * (f.maxX - f.minX), f.minY],
        [f.minX + t * (f.maxX - f.minX), f.maxY],
        [f.minX, f.minY + t * (f.maxY - f.minY)],
        [f.maxX, f.minY + t * (f.maxY - f.minY)],
      ] as const)
        outline.push({ x, y });
    if (only.has('oblique'))
      for (const [key, bearing] of Object.entries(OBLIQUE.bearings)) {
        await page.evaluate(
          (v) => window.cityflows!.setView3D!(v.centre, v.zoom, v.pitch, v.bearing),
          { centre, zoom: OBLIQUE.zoom, pitch: OBLIQUE.pitch, bearing },
        );
        await settle(page);
        await canvas3D.screenshot({ path: join(dir, `oblique-${key}.png`) });
        edgeInFrame[key] = await page.evaluate(async (points) => {
          await window.cityflows!.capture3D!();
          const c = document.querySelector('canvas[data-view="3d"]')!;
          return points.some((p) => {
            const s = window.cityflows!.worldToScreen!(p);
            return s.x >= 0 && s.y >= 0 && s.x <= c.clientWidth && s.y <= c.clientHeight;
          });
        }, outline);
        if (edgeInFrame[key]) console.log(`  ${s.id}: the square's edge shows in oblique-${key}`);
      }
    if (only.has('street') && street) {
      await page.evaluate((v) => window.cityflows!.lookFrom3D!(v.eye, v.h, v.target, v.h), {
        eye: street.eye,
        target: street.target,
        h: STREET.eyeHeightM,
      });
      await settle(page);
      await canvas3D.screenshot({ path: join(dir, 'street.png') });
    }
  }
  const meta = {
    series: s.id,
    kind: s.kind,
    morphology: s.morphology,
    name: s.name,
    seed: s.seed,
    bbox: s.bbox,
    sizeM: s.sizeM,
    source: s.source,
    images: {
      'figure-ground': { metresPerPixel: FIGURE_GROUND_M_PER_PX },
      map2d: { metresPerPixel: MAP2D_M_PER_PX, labels: false },
      oblique: { ...OBLIQUE, centre, style: 'model', edgeInFrame },
      street: street
        ? {
            eye: street.eye,
            target: street.target,
            eyeHeightM: STREET.eyeHeightM,
            sightInsideM: Math.min(street.sight, STREET.sightM),
            streetClass: street.cls,
          }
        : null,
    },
    // A generated town against its morphology's targets (fixtures/reference/targets.json).
    check:
      s.kind === 'generated' && targets[s.targetKey]
        ? { targets: s.targetKey, ...compareFingerprint(fp, targets[s.targetKey]!) }
        : null,
    light: LIGHT,
    viewport: VIEWPORT,
    app: execSync('git rev-parse HEAD').toString().trim(),
    captured: new Date().toISOString(),
    pageErrors: errors,
  };
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  await context.close();
  console.log(`${s.id}: ${dir}${errors.length ? ` (${errors.length} page errors)` : ''}`);
}

/** Every reference's figure-ground at 1.5 m a pixel, a row per morphology, labelled. */
async function contactSheet(browser: Browser) {
  const scale = FIGURE_GROUND_M_PER_PX / 1.5;
  const rows = new Map<string, typeof manifest.areas>();
  for (const a of manifest.areas) rows.set(a.morphology, [...(rows.get(a.morphology) ?? []), a]);
  const tiles = [...rows].map(
    ([m, areas]) =>
      `<div class="row"><div class="m">${m}</div>${areas
        .map((a) => {
          const png = readFileSync(join(out, a.id, 'figure-ground.png')).toString('base64');
          const px = Math.round((a.sizeM / FIGURE_GROUND_M_PER_PX) * scale);
          return `<figure><img src="data:image/png;base64,${png}" width="${px}" height="${px}"><figcaption><b>${a.id}</b> ${a.sizeM} m<br>${a.place}</figcaption></figure>`;
        })
        .join('')}</div>`,
  );
  const page = await browser.newPage({ viewport: { width: 1500, height: 400 } });
  await page.setContent(
    `<style>body{margin:16px;font:13px/1.3 Arial,sans-serif;background:#fff;color:#111}
    h1{font-size:18px;margin:0 0 8px}.row{display:flex;gap:16px;align-items:flex-start;margin:0 0 14px}
    .m{width:110px;font-weight:bold;padding-top:4px}figure{margin:0;width:min-content}img{display:block;border:1px solid #999}
    figcaption{font-size:11px;margin-top:3px;width:420px}</style>
    <h1>TASK-562 reference areas: figure-ground at 1.5 m a pixel. © OpenStreetMap contributors, ODbL 1.0</h1>${tiles.join('')}`,
  );
  await page.screenshot({ path: join(out, 'contact-sheet.png'), fullPage: true });
  await page.close();
  console.log(`contact sheet: ${join(out, 'contact-sheet.png')}`);
}

const browser = await chromium.launch({
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
try {
  for (const s of await seriesList()) await capture(browser, s);
  if (sheet) await contactSheet(browser);
} finally {
  await browser.close();
}
