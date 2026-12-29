// Prototype (not for main): what the globe prototype's tiles weigh, and how many of them a view gets
// for its memory budget.
//   node bench/globe-weights.mjs <out-dir> <query> "name|lon|lat|dist|pitch|bearing[|factor]" ...
//   node bench/globe-weights.mjs compare <dir> <prefix> <dir> <prefix> <name> ...
// The first form opens each place, waits until it settles, saves its picture, and writes to
// `weights.json`: the plan's factor and its tiles by level; the bytes of every tile the workers sent,
// by mesh and attribute, beside what the budget counts for it; and the bytes of the buffers WebGL
// holds. With `factor` the view is drawn at that factor whatever its tiles weigh, and nothing out of
// view is held: two versions of the code then draw the same tiles, and their pictures can be compared.
// The second form compares pictures pixel by pixel.
// Run it through bench/globe-with-server.mjs. GLOBE_SHOT_PREFIX is put before every file name.
// The exit code is 1 if a page or its console had an error, a tile or near detail was not there at rest (one
// that the budget has no room for is only noted), or a picture to compare is not in both folders.
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { exitCode, listenTo, pageProblems } from './globe-problems.ts';

const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const problems = [];
const prefix = process.env.GLOBE_SHOT_PREFIX ?? '';
const slugOf = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});

/** Runs in the page before its own code: weighs what the workers send and what WebGL is given. */
function weigh() {
  const seen = (window.__weights = { tiles: {}, buffers: 0 });
  const views = (value, path, add) => {
    if (!value || typeof value !== 'object') return;
    if (ArrayBuffer.isView(value)) return add(path, value.byteLength);
    if (value instanceof ArrayBuffer || value instanceof ImageBitmap) return;
    if (Array.isArray(value)) return;
    for (const [key, item] of Object.entries(value))
      views(item, key === 'array' ? path : path ? `${path}.${key}` : key, add);
  };
  const size = { Float64Array: 8, Float32Array: 4, Uint32Array: 4, Int32Array: 4 };
  const sizeOf = ({ type, length }) => length * (size[type] ?? (type.includes('16') ? 2 : 1));
  /** A packed layer of the near detail (dev/globe/pack.ts): each stretch of a buffer once. */
  const near = (layer, add) => {
    const known = new Set();
    const once = (path, ref) => {
      if (!ref) return;
      const key = `${ref.buffer}:${ref.offset}:${ref.length}`;
      if (!known.has(key)) add(path, sizeOf(ref));
      known.add(key);
    };
    for (const object of layer.objects) {
      const mesh = `${object.layer}/${object.name || object.element || object.kind}`;
      const geometry = layer.geometries[object.geometry];
      for (const [name, { array }] of Object.entries(geometry.attributes))
        once(`${mesh}.${name}`, array);
      once(`${mesh}.index`, geometry.index?.array);
      once(`${mesh}.instanceMatrix`, object.instanceMatrix);
      once(`${mesh}.instanceColor`, object.instanceColor);
      once(`${mesh}.ids (memory)`, object.ids?.ranges);
    }
    for (const texture of layer.textures) once('textures', texture.data);
  };
  const note = (message) => {
    const { type, tile } = message;
    if (!tile || !['first', 'complete', 'coarse', 'part'].includes(type)) return;
    const level =
      type === 'part'
        ? 'N'
        : (message.level ??
          (type === 'first' ? (message.bitmap.width > 1024 ? 'L1' : 'L1-plain') : undefined));
    const place = `${tile.z}/${tile.x}/${tile.y}`;
    if (type === 'complete') {
      const own = Object.values(seen.tiles).filter((t) => t.tile === place && t.level !== 'N');
      for (const t of own) t.trees = message.trees.length / 5;
      return;
    }
    const key = `${level} ${place}`;
    // A tile that is made again starts anew; the parts of a near detail come one by one.
    const row =
      type === 'part' && seen.tiles[key]?.job === message.id
        ? seen.tiles[key]
        : (seen.tiles[key] = { level, tile: place, job: message.id, bytes: {} });
    const add = (path, bytes) => (row.bytes[path] = (row.bytes[path] ?? 0) + bytes);
    if (type === 'part') return near(message.layer, add);
    const { attributes } = message.buildings ?? {};
    if (attributes?.position)
      row.vertices = attributes.position.array.length / attributes.position.itemSize;
    row.buildings = message.stats.buildings;
    row.triangles = message.stats.triangles;
    views(message.buildings, 'buildings', add);
    views(message.ground, 'ground', add);
    views(message.built, 'built', add);
  };
  const Own = window.Worker;
  window.Worker = class extends Own {
    constructor(...given) {
      super(...given);
      this.addEventListener('message', (event) => note(event.data));
    }
  };
  const gl = WebGL2RenderingContext.prototype;
  const { bindBuffer, bufferData, deleteBuffer } = gl;
  const bound = new Map(),
    held = new Map();
  gl.bindBuffer = function (target, buffer) {
    bound.set(target, buffer);
    return bindBuffer.call(this, target, buffer);
  };
  gl.bufferData = function (target, data, ...rest) {
    const buffer = bound.get(target);
    const bytes = typeof data === 'number' ? data : (data?.byteLength ?? 0);
    seen.buffers += bytes - (held.get(buffer) ?? 0);
    held.set(buffer, bytes);
    return bufferData.call(this, target, data, ...rest);
  };
  gl.deleteBuffer = function (buffer) {
    seen.buffers -= held.get(buffer) ?? 0;
    held.delete(buffer);
    return deleteBuffer.call(this, buffer);
  };
}

/** Holds the plan at a factor, whatever its tiles weigh, and keeps it from tiles out of view. */
function pin(factor) {
  const { tiles, settings } = window.globe;
  settings.budget = { N: 300e6, L1: 0, coarse: 120e6 };
  const { budget } = tiles.plan;
  budget.limits = { N: 1e12, L1: 1e12, coarse: 1e12 };
  budget.rest = () => {};
  Object.defineProperty(budget, 'factor', { get: () => factor });
}

async function measure(out, query, places) {
  mkdirSync(out, { recursive: true });
  const rows = [];
  for (const place of places) {
    const [name, lon, lat, dist, pitch, bearing, factor] = place.split('|');
    // New each time: a view must not depend on the one before.
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    listenTo(page, errors);
    await page.addInitScript(weigh);
    if (factor) {
      // Entered by hand, once the plan is pinned.
      await page.goto(
        `${base}/dev/globe.html?dist=${dist}&pitch=${pitch}&bearing=${bearing}&${query}`,
      );
      await page.waitForFunction(() => window.globe);
      await page.evaluate(pin, Number(factor));
      await page.evaluate(([lon, lat]) => window.globe.enter(lon, lat), [+lon, +lat]);
    } else
      await page.goto(
        `${base}/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&${query}`,
      );
    const settled = () =>
      page.waitForFunction(
        () => window.globe?.settled() && window.globe.report().tiles.length > 0,
        null,
        { timeout: 300000, polling: 250 },
      );
    await settled();
    // The factor comes to rest some selections after the last tile.
    await page.waitForTimeout(3000);
    await settled();
    await page.waitForTimeout(1500);
    const slug = slugOf(name);
    await page.locator('#view').screenshot({ path: `${out}/${prefix}${slug}.png` });
    const found = await page.evaluate(() => {
      const { tiles, view } = window.globe;
      const report = tiles.report();
      const { budget, slots } = tiles.plan;
      const { tiles: sent, buffers } = window.__weights;
      const drawn = new Set(tiles.plan.drawn.keys());
      const rows = Object.entries(sent)
        .filter(([name]) => slots.has(name))
        .map(([name, row]) => ({ name, ...row, drawn: drawn.has(name), held: budget.held(name) }));
      const active = {};
      for (const program of view.renderer.info.programs) {
        const attributes = Object.keys(program.getAttributes()).sort().join(' ');
        const key = `${program.type}: ${attributes}`;
        active[key] = (active[key] ?? 0) + 1;
      }
      return {
        factor: report.factor,
        levels: report.levels,
        budget: budget.report(),
        near: report.tiles.map(({ detailState }) => detailState).filter(Boolean),
        gpuBuffers: buffers,
        triangles: view.renderer.info.render.triangles,
        programs: active,
        tiles: rows,
      };
    });
    errors.push(...(await pageProblems(page)));
    problems.push(...errors.map((problem) => `${name}: ${problem}`));
    rows.push({ name, slug, query, pinned: factor ? Number(factor) : null, errors, ...found });
    writeFileSync(`${out}/${prefix}weights.json`, JSON.stringify(rows, null, 1));
    const levels = found.levels
      .filter(({ drawn, bytes }) => drawn || bytes)
      .map(({ level, drawn, ready, bytes }) => `${level} ${drawn}/${ready} ${(bytes / 1e6) | 0} MB`)
      .join(', ');
    console.log(
      `${name}: factor ${found.factor.toFixed(2)}, ${levels}; buffers ${(found.gpuBuffers / 1e6).toFixed(1)} MB; near ${found.near.join() || 'none'}${errors.length ? `; ERRORS ${errors.join(' | ')}` : ''}`,
    );
    await context.close();
  }
}

async function compare(dirA, prefixA, dirB, prefixB, names) {
  const page = await browser.newPage();
  for (const name of names) {
    const files = [`${dirA}/${prefixA}${name}.png`, `${dirB}/${prefixB}${name}.png`];
    if (!files.every(existsSync)) {
      problems.push(`${name}: not in both`);
      continue;
    }
    const found = await page.evaluate(
      async (pictures) => {
        const [a, b] = await Promise.all(
          pictures.map(async (text) => {
            const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
            const bitmap = await createImageBitmap(new Blob([bytes]));
            const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
            ctx.drawImage(bitmap, 0, 0);
            return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
          }),
        );
        const over = { 0: 0, 1: 0, 4: 0, 16: 0, 32: 0 };
        let largest = 0,
          at = null,
          sum = 0;
        for (let i = 0; i < a.data.length; i += 4) {
          let apart = 0;
          for (let c = 0; c < 3; c++)
            apart = Math.max(apart, Math.abs(a.data[i + c] - b.data[i + c]));
          sum += apart;
          for (const step of Object.keys(over)) if (apart > step) over[step]++;
          if (apart > largest) {
            largest = apart;
            at = [(i / 4) % a.width, Math.floor(i / 4 / a.width)];
          }
        }
        const pixels = a.width * a.height;
        return { pixels, over, largest, at, mean: sum / pixels };
      },
      files.map((file) => readFileSync(file).toString('base64')),
    );
    console.log(`${name}: ${JSON.stringify(found)}`);
  }
}

try {
  const [first, ...rest] = process.argv.slice(2);
  if (first === 'compare') await compare(...rest.slice(0, 4), rest.slice(4));
  else await measure(first, rest[0] ?? '', rest.slice(1));
} finally {
  await browser.close();
}
process.exitCode = exitCode(problems);
