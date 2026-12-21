import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { hash01 } from '../../src/importers/lidar/roofs';
import { buildingPieces, buildRoof } from '../../src/render3d/roofs';
import type { City, ContextAreaFeature } from '../../src/schema';
import { browserPage, closeCanopy } from './canopy';
import { boxRing, localToUtm, readAreas, readCloud, readProject, SOURCE, type Area } from './load';

// TASK-583: the roof audit. Per area, a fixed sample of buildings with a LiDAR roof: each drawn on
// the State's leaf-off orthophoto (NYS ITS Geospatial Services, statewide orthoimagery 2022 to 2025,
// about 0.3 m) and on a hillshade of the LiDAR's first surface, with the drawn roof's lines over
// both: eaves and part outlines white, ridges, hips and valleys yellow. With --before and --after,
// each building is drawn twice and the tiles are shuffled onto contact sheets under four-letter
// codes; lidar-data/roof-audit/key.json says which is which. Everything stays in lidar-data/.
//
//   node --experimental-transform-types --import ./bench/register.ts bench/lidar/roof-audit.ts \
//     --before <city> [--after <city>] --variant <name> [area ...]

const SERVICE = 'https://orthos.its.ny.gov/arcgis/rest/services/wms/Latest/MapServer';
const PHOTO_M = 0.2,
  MARGIN_M = 30,
  DSM_M = 0.5,
  SAMPLE = 12,
  SPLIT = 8;
const dir = 'lidar-data/roof-audit';

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
const beforeFile = option('--before') ?? 'lidar-data/ithaca/ithaca-lidar.cityflows.json';
const afterFile = option('--after');
const variant = option('--variant') ?? 'audit';
// TASK-586: --margin <m> samples the buildings past the box, within <m> of it, that --after gives a
// LiDAR roof (12 an area by hash, no split extras); the photograph and hillshade reach that far.
const marginM = Number(option('--margin') ?? 0);
const named = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const areas = readAreas().filter((a) => (named.length ? named.includes(a.name) : true));

type Feature = ContextAreaFeature;
const before = readProject(beforeFile).city;
const after = afterFile ? readProject(afterFile).city : undefined;

/** The State's orthophoto over a UTM box, cached. */
async function ortho(name: string, box: [number, number, number, number]) {
  mkdirSync('lidar-data/nys', { recursive: true });
  const file = join('lidar-data/nys', name);
  if (!existsSync(file)) {
    const width = Math.round((box[2] - box[0]) / PHOTO_M),
      height = Math.round((box[3] - box[1]) / PHOTO_M);
    const url =
      `${SERVICE}/export?bbox=${box.join(',')}&bboxSR=26918&imageSR=26918` +
      `&size=${width},${height}&format=png24&transparent=false&f=image`;
    const response = await fetch(url);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!response.ok || bytes[0] !== 0x89 || bytes[1] !== 0x50)
      throw new Error(`${url}: ${response.status} ${response.headers.get('content-type')}`);
    writeFileSync(file, bytes);
  }
  return file;
}

/** A PNG's grey levels, decoded by the browser. */
async function grey(file: string) {
  const page = await browserPage();
  const out = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const g = new Uint8Array(pixels.length / 4);
    for (let i = 0, k = 0; i < pixels.length; i += 4, k++)
      g[k] = Math.round((pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 3);
    let binary = '';
    for (let i = 0; i < g.length; i += 0x8000)
      binary += String.fromCharCode(...g.subarray(i, i + 0x8000));
    return { width: image.width, height: image.height, g: btoa(binary) };
  }, readFileSync(file).toString('base64'));
  return { width: out.width, height: out.height, g: Buffer.from(out.g, 'base64') };
}

/** A grey image as a PNG data URL, drawn by the browser. */
async function pngOf(width: number, height: number, g: Uint8Array) {
  const page = await browserPage();
  let binary = '';
  for (let i = 0; i < g.length; i += 0x8000)
    binary += String.fromCharCode(...g.subarray(i, i + 0x8000));
  return page.evaluate(
    ({ width, height, data }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d')!;
      const image = context.createImageData(width, height);
      for (let i = 0; i < bytes.length; i++) {
        image.data[4 * i] = image.data[4 * i + 1] = image.data[4 * i + 2] = bytes[i]!;
        image.data[4 * i + 3] = 255;
      }
      context.putImageData(image, 0, 0);
      return canvas.toDataURL('image/png');
    },
    { width, height, data: btoa(binary) },
  );
}

/** A roof's lines in the city's frame with heights: boundary edges (eaves, part outlines) and
 * creases between faces whose normals differ by more than 10° (ridges, hips, valleys). */
function roofLines(feature: Feature) {
  const lines: { a: Vec2; b: Vec2; ha: number; hb: number; kind: 'eave' | 'crease' | 'part' }[] =
    [];
  // An edge of a part off the building's outline is a part boundary.
  const onOutline = (p: Vec2) =>
    feature.rings.some((ring) =>
      ring.some((q, i) => {
        if (!i) return false;
        const o = ring[i - 1]!;
        const dx = q.x - o.x,
          dy = q.y - o.y;
        const t = Math.max(
          0,
          Math.min(1, ((p.x - o.x) * dx + (p.y - o.y) * dy) / (dx * dx + dy * dy || 1)),
        );
        return Math.hypot(p.x - o.x - t * dx, p.y - o.y - t * dy) < 0.1;
      }),
    );
  for (const piece of buildingPieces(feature)) {
    const geometry = buildRoof(piece);
    const v = geometry.roof.getAttribute('position').array as Float32Array;
    const base = piece.minHeightM ?? 0;
    const edges = new Map<string, { a: number[]; b: number[]; normals: number[][] }>();
    const key = (p: number[]) => p.map((c) => c.toFixed(2)).join(',');
    for (let t = 0; t < v.length; t += 9) {
      const p = [0, 1, 2].map((k) => [v[t + 3 * k]!, v[t + 3 * k + 1]!, v[t + 3 * k + 2]!]);
      const u = p[1]!.map((c, k) => c - p[0]![k]!),
        w = p[2]!.map((c, k) => c - p[0]![k]!);
      const n = [
        u[1]! * w[2]! - u[2]! * w[1]!,
        u[2]! * w[0]! - u[0]! * w[2]!,
        u[0]! * w[1]! - u[1]! * w[0]!,
      ];
      const length = Math.hypot(...n);
      if (length < 1e-9) continue;
      const normal = n.map((c) => c / length);
      if (normal[1]! < 0) normal.forEach((c, k) => (normal[k] = -c));
      for (const [i, j] of [
        [0, 1],
        [1, 2],
        [2, 0],
      ] as const) {
        const [a, b] = [p[i]!, p[j]!].sort((x, y) => key(x).localeCompare(key(y)));
        const k = `${key(a!)}|${key(b!)}`;
        const edge = edges.get(k) ?? { a: a!, b: b!, normals: [] };
        edge.normals.push(normal);
        edges.set(k, edge);
      }
    }
    for (const { a, b, normals } of edges.values()) {
      const crease =
        normals.length >= 2 &&
        normals[0]!.reduce((s, c, k) => s + c * normals[1]![k]!, 0) <
          Math.cos((10 * Math.PI) / 180);
      if (normals.length !== 1 && !crease) continue;
      const pa = { x: a[0]!, y: a[2]! },
        pb = { x: b[0]!, y: b[2]! };
      const kind = crease
        ? 'crease'
        : feature.parts?.length && !onOutline({ x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 })
          ? 'part'
          : 'eave';
      lines.push({ a: pa, b: pb, ha: a[1]! + base, hb: b[1]! + base, kind });
    }
  }
  return lines;
}

const lidarRoof = (f: Feature) =>
  f.sources?.roof?.source === SOURCE ||
  (f.parts ?? []).some((p) => p.sources?.roof?.source === SOURCE);
const centreOf = (ring: Vec2[]) => {
  const open = ring.slice(0, -1);
  return {
    x: open.reduce((s, p) => s + p.x, 0) / open.length,
    y: open.reduce((s, p) => s + p.y, 0) / open.length,
  };
};
const code = (s: string) =>
  createHash('sha256')
    .update(s)
    .digest('base64')
    .replace(/[^A-Za-z]/g, '')
    .slice(0, 4)
    .toUpperCase();

async function runArea(area: Area) {
  const city: City = before;
  const ring = boxRing(city, area.box);
  const [ax0, ay0, ax1, ay1] = area.box;
  const grown = boxRing(city, [ax0 - marginM, ay0 - marginM, ax1 + marginM, ay1 + marginM]);
  const features = city.context!.features;
  const own = features.flatMap((f, i) => {
    if (f.kind !== 'area' || f.class !== 'building') return [];
    const c = centreOf(f.rings[0]!);
    const inBox = pointInPolygon(c, ring);
    return (marginM ? !inBox && pointInPolygon(c, grown) : inBox) ? [i] : [];
  });
  const beforeOf = (i: number) => features[i] as Feature;
  const afterOf = (i: number) => after?.context!.features[i] as Feature | undefined;
  const roofed = own.filter((i) =>
    marginM ? !!afterOf(i) && lidarRoof(afterOf(i)!) : lidarRoof(beforeOf(i)),
  );
  const byHash = (list: number[]) =>
    list.toSorted((a, b) => hash01(a * 7 + 583) - hash01(b * 7 + 583));
  const sample = byHash(roofed).slice(0, SAMPLE);
  const split =
    after && !marginM
      ? byHash(
          own.filter((i) => !sample.includes(i) && (afterOf(i)?.parts?.length ?? 0) > 1),
        ).slice(0, SPLIT)
      : [];
  const chosen = [...sample, ...split];

  // The photograph, its grey levels and their gradient, smoothed.
  const box: [number, number, number, number] = [
    area.box[0] - MARGIN_M - marginM,
    area.box[1] - MARGIN_M - marginM,
    area.box[2] + MARGIN_M + marginM,
    area.box[3] + MARGIN_M + marginM,
  ];
  const photo = await ortho(marginM ? `${area.name}-m${marginM}.png` : `${area.name}.png`, box);
  const { width: W, height: H, g } = await grey(photo);
  const gradient = new Float32Array(W * H);
  for (let r = 1; r < H - 1; r++)
    for (let c = 1; c < W - 1; c++) {
      const at = (dr: number, dc: number) => g[(r + dr) * W + c + dc]!;
      const gx = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1);
      const gy = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1);
      gradient[r * W + c] = Math.hypot(gx, gy);
    }
  const smooth = new Float32Array(W * H);
  for (let r = 2; r < H - 2; r++)
    for (let c = 2; c < W - 2; c++) {
      let s = 0;
      for (let dr = -2; dr <= 2; dr++)
        for (let dc = -2; dc <= 2; dc++) s += gradient[(r + dr) * W + c + dc]!;
      smooth[r * W + c] = s / 25;
    }

  // Registration: a shift and a lean per metre of height that put the drawn roofs' lines (all the
  // area's LiDAR roofs, as before) on the photograph's edges.
  const samples: { e: number; n: number; h: number }[] = [];
  const utm = (p: Vec2) => {
    const [e, n] = localToUtm(city, p);
    return { e, n };
  };
  for (const i of roofed)
    for (const line of roofLines(beforeOf(i))) {
      const a = utm(line.a),
        b = utm(line.b);
      const steps = Math.max(1, Math.round(Math.hypot(b.e - a.e, b.n - a.n) / 0.25));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        samples.push({
          e: a.e + t * (b.e - a.e),
          n: a.n + t * (b.n - a.n),
          h: line.ha + t * (line.hb - line.ha),
        });
      }
    }
  let dx = 0,
    dy = 0,
    kx = 0,
    ky = 0;
  const score = () => {
    let s = 0,
      n = 0;
    for (const p of samples) {
      const c = Math.round((p.e + dx + kx * p.h - box[0]) / PHOTO_M),
        r = Math.round((box[3] - (p.n + dy + ky * p.h)) / PHOTO_M);
      if (c < 0 || r < 0 || c >= W || r >= H) continue;
      s += smooth[r * W + c]!;
      n++;
    }
    return n ? s / n : 0;
  };
  const search = (set: (a: number, b: number) => void, from: number, to: number, step: number) => {
    let best = -1,
      ba = 0,
      bb = 0;
    for (let a = from; a <= to + 1e-9; a += step)
      for (let b = from; b <= to + 1e-9; b += step) {
        set(a, b);
        const s = score();
        if (s > best) [best, ba, bb] = [s, a, b];
      }
    set(ba, bb);
    return best;
  };
  const start = score();
  search((a, b) => ([dx, dy] = [a, b]), -3, 3, 0.2);
  search((a, b) => ([kx, ky] = [a, b]), -0.3, 0.3, 0.02);
  const fitted = search((a, b) => ([dx, dy] = [a, b]), dx - 0.6, dx + 0.6, 0.1);

  // The LiDAR's first surface on 0.5 m cells, hillshaded from the northwest.
  const cloud = readCloud(city, area.name);
  const cols = Math.round((box[2] - box[0]) / DSM_M),
    rows = Math.round((box[3] - box[1]) / DSM_M);
  const dsm = new Float32Array(cols * rows).fill(NaN);
  for (let j = 0; j < cloud.count; j++) {
    if (cloud.survey[j] === 7 || cloud.survey[j] === 18) continue;
    const c = Math.floor((cloud.e[j]! - box[0]) / DSM_M),
      r = Math.floor((box[3] - cloud.n[j]!) / DSM_M);
    if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
    const z = cloud.z[j]!;
    if (!(dsm[r * cols + c]! >= z)) dsm[r * cols + c] = z;
  }
  for (let pass = 0; pass < 2; pass++)
    for (let r = 1; r < rows - 1; r++)
      for (let c = 1; c < cols - 1; c++) {
        if (!Number.isNaN(dsm[r * cols + c]!)) continue;
        let best = NaN;
        for (const [dr, dc] of [
          [0, 1],
          [0, -1],
          [1, 0],
          [-1, 0],
        ] as const) {
          const v = dsm[(r + dr) * cols + c + dc]!;
          if (!(v <= best)) best = v;
        }
        dsm[r * cols + c] = best;
      }
  // A 3 by 3 median: one or two returns a cell leave a speckled surface.
  const raw = dsm.slice();
  for (let r = 1; r < rows - 1; r++)
    for (let c = 1; c < cols - 1; c++) {
      const v: number[] = [];
      for (let dr = -1; dr <= 1; dr++)
        for (let dc = -1; dc <= 1; dc++) {
          const z = raw[(r + dr) * cols + c + dc]!;
          if (!Number.isNaN(z)) v.push(z);
        }
      if (v.length) dsm[r * cols + c] = v.sort((a, b) => a - b)[v.length >> 1]!;
    }
  const shade = new Uint8Array(cols * rows);
  const sun = [
    -Math.SQRT1_2 * Math.cos(Math.PI / 4),
    Math.SQRT1_2 * Math.cos(Math.PI / 4),
    Math.sin(Math.PI / 4),
  ];
  for (let r = 1; r < rows - 1; r++)
    for (let c = 1; c < cols - 1; c++) {
      const z = (dr: number, dc: number) => dsm[(r + dr) * cols + c + dc]!;
      const gx = (z(0, 1) - z(0, -1)) / (2 * DSM_M),
        gy = (z(-1, 0) - z(1, 0)) / (2 * DSM_M);
      const n = [-gx, -gy, 1];
      const l = Math.hypot(...n);
      const v = (n[0]! * sun[0]! + n[1]! * sun[1]! + n[2]! * sun[2]!) / l;
      shade[r * cols + c] = Number.isFinite(v)
        ? Math.max(0, Math.min(255, Math.round(40 + 215 * v)))
        : 0;
    }
  const shadeUrl = await pngOf(cols, rows, shade);
  const photoUrl = `data:image/png;base64,${readFileSync(photo).toString('base64')}`;

  // The tiles: per chosen building and variant, photograph and hillshade, 200 px each.
  const PX = 200;
  const tiles: { code: string; html: string; key: Record<string, unknown> }[] = [];
  const variants: [string, City][] = after
    ? [
        ['before', before],
        ['after', after],
      ]
    : [['before', before]];
  for (const i of chosen)
    for (const [name, c] of variants) {
      const feature = c.context!.features[i] as Feature;
      const outer = feature.rings[0]!.map(utm);
      const e0 = Math.min(...outer.map((p) => p.e)) - 6,
        e1 = Math.max(...outer.map((p) => p.e)) + 6,
        n0 = Math.min(...outer.map((p) => p.n)) - 6,
        n1 = Math.max(...outer.map((p) => p.n)) + 6;
      const side = Math.max(e1 - e0, n1 - n0);
      const ce = (e0 + e1) / 2,
        cn = (n0 + n1) / 2;
      const S = PX / side;
      const toPx = (e: number, n: number) => [(e - (ce - side / 2)) * S, (cn + side / 2 - n) * S];
      const lines = roofLines(feature).map((l) => ({ ...l, a: utm(l.a), b: utm(l.b) }));
      const svg = (lean: boolean) =>
        lines
          .map((l) => {
            const [ax, ay] = toPx(
              l.a.e + (lean ? dx + kx * l.ha : 0),
              l.a.n + (lean ? dy + ky * l.ha : 0),
            );
            const [bx, by] = toPx(
              l.b.e + (lean ? dx + kx * l.hb : 0),
              l.b.n + (lean ? dy + ky * l.hb : 0),
            );
            return `<line x1="${ax!.toFixed(1)}" y1="${ay!.toFixed(1)}" x2="${bx!.toFixed(1)}" y2="${by!.toFixed(1)}" stroke="${{ crease: '#ffd400', part: '#00e5ff', eave: '#fff' }[l.kind]}" stroke-width="${l.kind === 'eave' ? 1.5 : 2}" stroke-opacity=".9"/>`;
          })
          .join('');
      // Each image is embedded once per sheet, as a class's background (img-photo, img-shade).
      const img = (url: 'photo' | 'shade', cell: number, shiftE: number, shiftN: number) => {
        const scale = cell * S;
        const left = -(ce - side / 2 - shiftE - box[0]) * S,
          top = -(box[3] - (cn + side / 2 - shiftN)) * S;
        const width = ((box[2] - box[0]) / cell) * scale,
          height = ((box[3] - box[1]) / cell) * scale;
        return `<div class="img-${url}" style="position:absolute;left:${left.toFixed(1)}px;top:${top.toFixed(1)}px;width:${width.toFixed(1)}px;height:${height.toFixed(1)}px"></div>`;
      };
      const pieces = buildingPieces(feature);
      const label = pieces
        .map(
          (p) => (p.roof?.shape ?? 'flat') + (p.roof?.orientation ? ` ${p.roof.orientation}` : ''),
        )
        .join(' + ');
      const tileCode = code(`${area.name}|${i}|${name}|${variant}|583`);
      const panel = (inner: string) =>
        `<div style="position:relative;width:${PX}px;height:${PX}px;overflow:hidden;background:#222">${inner}</div>`;
      // The photograph is moved by the registration's shift (its lean is drawn on the lines).
      const html = `<div style="padding:3px"><div style="font:bold 13px sans-serif;color:#eee">${tileCode} <span style="font-weight:normal;color:#aaa">${label}</span></div><div style="display:flex;gap:3px">${panel(
        `${img('photo', PHOTO_M, 0, 0)}<svg width="${PX}" height="${PX}" style="position:absolute;inset:0">${svg(true)}</svg>`,
      )}${panel(`${img('shade', DSM_M, 0, 0)}<svg width="${PX}" height="${PX}" style="position:absolute;inset:0">${svg(false)}</svg>`)}</div></div>`;
      tiles.push({
        code: tileCode,
        html,
        key: {
          area: area.name,
          feature: i,
          variant: name,
          sampled: sample.includes(i),
          run: variant,
          parts: feature.parts?.length ?? 0,
          shapes: pieces.map((p) => p.roof?.shape ?? 'flat'),
        },
      });
    }

  // Shuffled by code onto sheets of 16.
  tiles.sort((a, b) => a.code.localeCompare(b.code));
  mkdirSync(dir, { recursive: true });
  const page = await browserPage();
  const perSheet = 16,
    perRow = 4;
  for (let s = 0; s * perSheet < tiles.length; s++) {
    const sheet = tiles.slice(s * perSheet, (s + 1) * perSheet);
    const rowsOf = Math.ceil(sheet.length / perRow);
    await page.setViewportSize({
      width: perRow * (2 * PX + 12) + 8,
      height: rowsOf * (PX + 26) + 30,
    });
    await page.setContent(
      `<!doctype html><style>.img-photo{background:url(${photoUrl}) 0 0/100% 100%}.img-shade{background:url(${shadeUrl}) 0 0/100% 100%}</style><body style="margin:0;background:#111;font:12px sans-serif;color:#ccc"><div style="display:grid;grid-template-columns:repeat(${perRow},auto);padding:4px">${sheet.map((t) => t.html).join('')}</div><div style="padding:2px 6px">Left: NYS ITS orthoimagery 2022-2025; right: LiDAR first-surface hillshade (USGS 3DEP 2020). Eaves white, ridges/hips/valleys yellow, part boundaries cyan.</div></body>`,
    );
    await page.screenshot({
      path: join(dir, `${variant}-${code(`${area.name}|${variant}`)}-${s + 1}.jpg`),
      type: 'jpeg',
      quality: 88,
    });
  }
  const keyFile = join(dir, 'key.json');
  const key = existsSync(keyFile)
    ? (JSON.parse(readFileSync(keyFile, 'utf8')) as Record<string, unknown>)
    : {};
  for (const t of tiles) key[t.code] = t.key;
  writeFileSync(keyFile, JSON.stringify(key, null, 1));
  console.log(
    JSON.stringify({
      area: area.name,
      buildings: chosen.length,
      split: split.length,
      tiles: tiles.length,
      registration: {
        shift: [+dx.toFixed(2), +dy.toFixed(2)],
        leanPerMetre: [+kx.toFixed(3), +ky.toFixed(3)],
        edge: [+start.toFixed(1), +fitted.toFixed(1)],
      },
    }),
  );
}

for (const area of areas) await runArea(area);
await closeCanopy();
