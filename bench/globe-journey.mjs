// Prototype (not for main): flies fixed journeys through the globe prototype and measures, at each
// step, what it loads, what a frame costs and whether the picture has holes.
//   node bench/globe-journey.mjs <out.json> [pictures-dir] [journey ...]
// Journeys: frankfurt-opening, frankfurt-street, frankfurt-apron, freiburg-zoom, freiburg-basel,
// shinjuku-streets.
// Without names it flies them all, each in a new browser context (empty caches).
// Uses the server at GLOBE_URL (bench/globe-with-server.mjs sets it), else the dev server on port
// 5173. GLOBE_QUERY is added to the page's address, for example "detail=4"; GLOBE_NOTE is written
// into the output's header.
//
// Whatever is asked of the page has a time limit. A page whose process is gone (globe-crash.ts), or that
// gives no answer within the limit, ends its journey: what was measured so far is written with `ended`,
// the other journeys are flown, and the bench ends with exit code 1. It does so too where a step did not
// settle or could not be measured, for an error of a page or its console, and where a tile or near detail
// was not there when a step was measured: `summary` counts them. Near detail that the memory budget has no
// room for, or that is only without car parks which the importer leaves out each time, is counted and printed
// too, and is no failure.
//
// It reads the page through `window.globe` only. A member it needs and does not find is listed under
// `members.missing`, and what depends on it is null. The keys are always the same and in the same
// order (counts by host, level or state are sorted by name), so that two outputs can be compared
// with a text diff. What each measure means is in
// `definitions` below, which the output repeats.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PageProcess, crashIn, endBench, inTime, pause, within } from './globe-crash.ts';
import { listenTo, nearCounts, nearText, untilTried } from './globe-problems.ts';

const definitions = {
  readyMs: 'navigation start to the first animation frame that finds window.globe',
  firstTrianglesMs: 'navigation start to the first frame drawn with any tile geometry in the scene',
  settledMs:
    'start of the first 2 s with no request in flight, no worker job running (for a tile that was dropped since, too) and window.globe idle() and settled(); from navigation start, or from the arrival of the camera on a later step. The 2 s are not included. Null when that did not come within 180 s: waitedFor then says what was still to come',
  requests:
    'requests of the page and its workers since the step began (its flight included) until it settled; fromCache of them were answered by the HTTP cache; MB is 10^6 bytes of response body as sent; unsized of them ended without a status or size that could be read, so MB, fromCache and notFound may lack them',
  frame:
    'the camera turned 1.5 degrees at a time; from the turn to the frame drawn and one pixel read back; 12 frames left out, then 40; p95 is the sorted value at 95 % of the count',
  travel: 'every frame of the flight to the step, a pixel read back after each',
  horizonRow:
    "the picture's row where a level line of sight from the camera falls (a flat world), from the camera's own matrices; 0 when it is above the picture",
  backgroundShare:
    'of the pixels below the horizon, those that look the same (2 of 255 a channel) with the tiles hidden; ground lost in haze counts too',
  uncoveredShare:
    'of the pixels below the horizon, those no geometry covers, from a plain draw over a key colour. Should be zero',
  nearestUncoveredM: 'ground distance from the camera to the nearest of them',
  nearDetail:
    'the tiles that are to have near detail by the settings, the nearest first, and what became of each: done (with a reason: without the layers it names), queued, building, failed (with the reason) or no room; `summary` counts those without a layer as lacking, and apart those that are only without the car parks which the importer leaves out each time (lasting); null when the page does not say',
  errors:
    "the page's console errors and exceptions since the last step, and what of this step could not be measured. An answer 404 for a height tile is not among them: there is none for the open sea. Nor is a try of a tile that failed, which is noted on the standard error: `tiles.failed` has those that were not there in the end, and `tiles.short` those that are drawn without something that did not come",
  ended:
    'why the journey ended before its last step: crashed (its process is gone; `crash` is what the browser wrote down of it) or no answer; null when it did not',
  factor:
    'how many times larger an error on screen the tiles may have than their rule asks, so that they fit the memory budget: 1 to 8, null when the page does not say',
  doubles:
    'pairs of drawn tiles of which one lies inside the other, in a cell that the other does not leave out (`mask`). Should be zero',
};

const street = { pitch: 38, bearing: 20 };
const freiburg = { lon: 7.8522, lat: 47.9959, ...street };
const km = (text) => Number(text) * 1000;
const zoomOut = [200, 500, km(1.2), km(3), km(9), km(20), km(50), km(100), km(150)];
const distanceName = (m) => (m < 1000 ? `${m}m` : `${m / 1000}km`);
const zoomStep = (way) => (dist) => ({ name: `${way}-${distanceName(dist)}`, ...freiburg, dist });

/** A camera that looks at a point 300 m below it, along its way. */
const FLIGHT_PITCH = 20;
const FLIGHT_DIST = 300 / Math.sin((FLIGHT_PITCH * Math.PI) / 180);
const FLIGHT_MPS = 300;
// Along the Rhine plain: the straight line crosses the Blauen, 1165 m.
const flightPlaces = [
  ['freiburg', 7.8522, 47.9959],
  ['bad-krozingen', 7.7, 47.917],
  ['muellheim', 7.625, 47.808],
  ['bad-bellingen', 7.557, 47.733],
  ['weil-am-rhein', 7.611, 47.593],
  ['basel', 7.5886, 47.5596],
];
const eastSouthM = ([, lonA, latA], [, lonB, latB]) => [
  (lonB - lonA) * 111320 * Math.cos((((latA + latB) / 2) * Math.PI) / 180),
  (latA - latB) * 111320,
];
const flight = flightPlaces.map((place, i) => {
  const [east, south] = i
    ? eastSouthM(flightPlaces[i - 1], place)
    : eastSouthM(place, flightPlaces[1]);
  return {
    name: place[0],
    lon: place[1],
    lat: place[2],
    dist: FLIGHT_DIST,
    pitch: FLIGHT_PITCH,
    // The page's bearing is the side of the target the camera is on: behind it.
    bearing: (Math.atan2(-east, -south) * 180) / Math.PI,
    travelS: i ? Math.hypot(east, south) / FLIGHT_MPS : 0,
  };
});

// The first step of a journey is the page's address; the others are flown to.
const journeys = {
  'frankfurt-opening': [
    { name: 'opening', lon: 8.6821, lat: 50.1109, dist: 4000, pitch: 35, bearing: 20 },
  ],
  'frankfurt-street': [
    { name: 'street', lon: 8.6821, lat: 50.1109, dist: 300, pitch: 15, bearing: 20 },
  ],
  'frankfurt-apron': [
    { name: 'apron', lon: 8.5622, lat: 50.0379, dist: 600, pitch: 35, bearing: 20 },
  ],
  'freiburg-zoom': [
    ...zoomOut.map(zoomStep('out')),
    ...zoomOut.slice(0, -1).reverse().map(zoomStep('back')),
  ],
  'freiburg-basel': flight,
  // The densest near detail there is, at the lines between three tiles.
  'shinjuku-streets': [
    ['west', 139.669],
    ['station', 139.6802],
    ['east', 139.70215],
  ].map(([name, lon]) => ({ name, lon, lat: 35.6802, dist: 160, ...street, travelS: 15 })),
};

/** What the driver reads of `window.globe`: what for, and what it does without it. */
const members = [
  ['idle', 'settled', 'the network alone'],
  ['settled', 'settled', 'idle() and the network'],
  ['report', 'tiles', null],
  ['settings', 'the header', null],
  ['tiles.root', 'first triangles, holes', null],
  ['tiles.toScene', 'moving the camera', null],
  ['tiles.groundAt', 'height above ground', null],
  ['tiles.pending', 'what a step that never settled waited for', null],
  ['centreLonLat', 'the place reached', null],
  ['view.look', 'moving the camera', null],
  ['view.pose', 'the camera reached', null],
  ['view.redraw', 'holes', null],
  ['view.frames', 'first triangles', null],
  ['view.camera', 'horizon, height above ground', null],
  ['view.controls', 'distance of a hole', null],
  ['view.scene', 'holes', null],
  ['view.renderer', 'frame times, triangles, draw calls, holes', null],
  ['globe.map', 'the place and zoom reached while the globe shows', null],
  ['show', 'back from the globe to the 3D view', null],
  ['mode', 'whether the globe or the 3D view shows', "the body's data-mode"],
  ['tiles.running', 'settled: worker jobs running', 'tiles.jobs and tiles.detailJobs'],
  ['tiles.jobs', 'settled, without tiles.running', null],
  ['tiles.detailJobs', 'settled, without tiles.running', null],
  ['tiles.fetcher.inFlight', 'settled', "the browser's network events"],
  ['report().near', 'what became of the near detail', null],
  ['report().tiles[].level', 'tiles by level', "the tile's zoom, near or far"],
  ['report().tiles[].drawn', 'doubles', 'none while every tile has one zoom, else null'],
];

const [out, pictures = '', ...names] = process.argv.slice(2);
const unknown = names.filter((name) => !Object.hasOwn(journeys, name));
if (!out || unknown.length) {
  if (unknown.length) console.error(`no such journey: ${unknown.join(', ')}`);
  console.error('usage: node bench/globe-journey.mjs <out.json> [pictures-dir] [journey ...]');
  console.error(`journeys: ${Object.keys(journeys).join(', ')}`);
  process.exit(2);
}
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const query = process.env.GLOBE_QUERY ?? '';
if (pictures) mkdirSync(pictures, { recursive: true });

const QUIET_MS = 2000;
const SETTLE_LIMIT_MS = 180000;
/** What is asked of the page, all of its answer, may take this long; a flight or a wait longer by its own
 * time. */
const ANSWER_LIMIT_MS = 60000;
const viewport = { width: 1600, height: 900 };
const flags = [
  '--use-angle=d3d11',
  '--enable-gpu',
  '--ignore-gpu-blocklist',
  // Frames as fast as they draw, so that a frame's time is its cost.
  '--disable-gpu-vsync',
  '--disable-frame-rate-limit',
];

const round = (value, digits = 0) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
/** Median, 95th percentile and worst of some times, as bench/tiled-frame.mjs of the Frankfurt line. */
const spread = (times) => {
  const sorted = [...(times ?? [])].sort((a, b) => a - b);
  const at = (share) => round(sorted[Math.floor(sorted.length * share)], 1);
  return {
    frames: sorted.length,
    medianMs: at(0.5),
    p95Ms: at(0.95),
    worstMs: round(sorted.at(-1), 1),
  };
};

/** Counts the requests of a page and of its workers, which Playwright reports on the page too. */
function network(page) {
  const own = new URL(base).host;
  const inFlight = new Set();
  const sizing = new Set();
  let hosts = new Map();
  let lastEvent = Date.now();
  const counted = (request) => /^https?:/.test(request.url());
  const of = (request) => {
    const { host } = new URL(request.url());
    const name = host === own ? 'page' : host;
    if (!hosts.has(name))
      hosts.set(name, { requests: 0, fromCache: 0, notFound: 0, failed: 0, unsized: 0, bytes: 0 });
    return hosts.get(name);
  };
  page.on('request', (request) => {
    if (!counted(request)) return;
    lastEvent = Date.now();
    inFlight.add(request);
    of(request).requests++;
  });
  const ended = (request) => {
    lastEvent = Date.now();
    inFlight.delete(request);
  };
  page.on('requestfailed', (request) => {
    if (!counted(request)) return;
    ended(request);
    of(request).failed++;
  });
  page.on('requestfinished', (request) => {
    if (!counted(request)) return;
    ended(request);
    const host = of(request);
    const work = (async () => {
      const response = await request.response();
      if (response.status() >= 400) host.notFound++;
      const sizes = await request.sizes();
      // Nothing came over the wire for a cached answer: the size is then below zero (the headers).
      if (sizes.responseBodySize < 0) host.fromCache++;
      else host.bytes += sizes.responseBodySize;
    })().catch(() => host.unsized++);
    sizing.add(work);
    void work.then(() => sizing.delete(work));
  });
  return {
    inFlight: () => inFlight.size,
    lastEvent: () => lastEvent,
    /** What was counted since the last call. */
    async take() {
      await Promise.all(sizing);
      const taken = [...hosts].sort(([a], [b]) => (a < b ? -1 : 1));
      hosts = new Map();
      const sum = (key) => taken.reduce((total, [, host]) => total + host[key], 0);
      const row = (get) => ({
        requests: get('requests'),
        fromCache: get('fromCache'),
        notFound: get('notFound'),
        failed: get('failed'),
        unsized: get('unsized'),
        MB: round(get('bytes') / 1e6, 3),
      });
      return {
        ...row(sum),
        byHost: Object.fromEntries(taken.map(([name, host]) => [name, row((key) => host[key])])),
      };
    },
  };
}

/** Runs in the page before its own scripts: notes when it is ready and when a tile is first drawn. */
function watchStart() {
  const seen = (window.__journey = { readyMs: null, firstTrianglesMs: null });
  let framesBefore;
  const look = () => {
    const g = window.globe;
    if (g) {
      seen.readyMs ??= performance.now();
      const frames = g.view?.frames;
      if (framesBefore !== undefined && frames > framesBefore) {
        seen.firstTrianglesMs = performance.now();
        return;
      }
      if (framesBefore === undefined) {
        let any = false;
        g.tiles?.root?.traverse((object) => {
          const geometry = object.geometry;
          any ||= Boolean(geometry?.index?.count || geometry?.attributes?.position?.count);
        });
        // In the scene: the next frame that is drawn shows it.
        if (any && frames !== undefined) framesBefore = frames;
      }
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

const membersIn = (page) =>
  page.evaluate(
    (paths) => {
      const report = window.globe?.report?.();
      const tile = report?.tiles?.[0];
      return paths.map((path) => {
        if (path === 'report().near') return report?.near !== undefined;
        const [, ofTile] = path.split('report().tiles[].');
        if (ofTile) return tile?.[ofTile] !== undefined;
        return path.split('.').reduce((at, key) => at?.[key], window.globe) !== undefined;
      });
    },
    members.map(([path]) => path),
  );

/** Worker jobs that run. `idle()` and `settled()` look at the tiles that are held and wanted, so
 * they do not see the job of a tile the camera has left. */
const runningJobs = (page) =>
  page.evaluate(() => {
    const tiles = window.globe?.tiles;
    return tiles?.running?.() ?? (tiles?.jobs?.size ?? 0) + (tiles?.detailJobs?.size ?? 0);
  });

/** Whether a job runs or a request is in flight. */
const busy = async (page, net) =>
  (await page.evaluate(() => {
    const g = window.globe;
    return !g || g.idle?.() === false || g.settled?.() === false || g.tiles?.fetcher?.inFlight > 0;
  })) ||
  (await runningJobs(page)) > 0 ||
  net.inFlight() > 0;

/** Waits for the first 2 s in which nothing is in flight and no job runs. `quietSince`: it was
 * quiet at that time already. */
async function settle(page, net, quietSince) {
  const began = Date.now();
  for (;;) {
    const working = await busy(page, net);
    const now = Date.now();
    if (working) quietSince = undefined;
    else quietSince = Math.max(quietSince ?? now, net.lastEvent());
    if (quietSince !== undefined && now - quietSince >= QUIET_MS)
      return { at: quietSince, waitedFor: null };
    if (now - began > SETTLE_LIMIT_MS) {
      const waiting = await page.evaluate(() => {
        const g = window.globe;
        const report = g?.report?.();
        const list = (test) => report?.tiles?.filter(test).map((tile) => tile.tile) ?? null;
        return {
          tiles: g?.tiles?.pending?.() ?? null,
          building: list((tile) => tile.state === 'building'),
          nearDetail: report?.detailPending ?? null,
          nearDetailBuilding: list((tile) => tile.detailState === 'building'),
        };
      });
      const jobs = await runningJobs(page);
      return { at: undefined, waitedFor: { requests: net.inFlight(), jobs, ...waiting } };
    }
    await page.waitForTimeout(50);
  }
}

/** Flies the camera to a step: straight over the ground, the distance at an even rate of zoom. */
const travel = (page, step, seconds) =>
  page.evaluate(
    async ({ step, seconds }) => {
      const g = window.globe;
      const mode = () => g.mode?.() ?? document.body.dataset.mode;
      if (mode() === 'globe') g.show('view');
      const WORLD = 4096 * 2 ** 14;
      const unit = ({ lon, lat }) => {
        const s = Math.sin((lat * Math.PI) / 180);
        return [
          ((lon + 180) / 360) * WORLD,
          (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD,
        ];
      };
      const from = { ...g.view.pose(), at: unit(g.centreLonLat()) };
      const to = unit(step);
      const turn = ((((step.bearing - from.bearing) % 360) + 540) % 360) - 180;
      const gl = g.view.renderer.getContext();
      const pixel = new Uint8Array(4);
      const times = [];
      const start = performance.now();
      let last = start;
      for (let t = 0; t < 1;) {
        t = Math.min(1, (performance.now() - start) / (seconds * 1000));
        // The turn into a leg takes 3 s at most.
        const turned = Math.min(1, t * Math.max(1, seconds / 3));
        // Asked for again each frame: the scene's anchor may move under the camera.
        const { x, z } = g.tiles.toScene(
          from.at[0] + (to[0] - from.at[0]) * t,
          from.at[1] + (to[1] - from.at[1]) * t,
        );
        g.view.look(
          x,
          z,
          from.distance * (step.dist / from.distance) ** t,
          from.pitch + (step.pitch - from.pitch) * t,
          from.bearing + turn * turned,
        );
        await new Promise((done) => requestAnimationFrame(done));
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        const now = performance.now();
        times.push(now - last);
        last = now;
        // Above the hand-over height the globe takes the camera.
        if (mode() === 'globe') break;
      }
      return times;
    },
    { step, seconds },
  );

/** Where the camera is, and what is drawn. */
const state = (page) =>
  page.evaluate(() => {
    const g = window.globe;
    const mode = g.mode?.() ?? document.body.dataset.mode ?? null;
    // While the globe shows, the 3D view's camera is where it was left.
    const map = mode === 'globe' ? g.globe?.map : undefined;
    const pose = mode === 'globe' ? undefined : g.view?.pose?.();
    const centre = map?.getCenter();
    const at =
      mode === 'globe' ? centre && { lon: centre.lng, lat: centre.lat } : g.centreLonLat?.();
    const camera = pose && g.view.camera?.position;
    const ground = camera && g.tiles?.groundAt?.(camera.x, camera.z);
    const { tiles, factor, near } = g.report?.() ?? {};
    const count = (key) => {
      const counts = {};
      for (const tile of tiles) counts[key(tile)] = (counts[key(tile)] ?? 0) + 1;
      return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
    };
    const parse = (tile) => tile.tile.split('/').map(Number);
    let doubles = null;
    if (tiles) {
      const oneZoom = new Set(tiles.map((tile) => parse(tile)[0])).size <= 1;
      const known = tiles.every((tile) => tile.drawn !== undefined);
      // A coarse tile may be held without being drawn: only the page knows.
      if (known || oneZoom) {
        const drawn = new Map(
          tiles.filter((tile) => tile.drawn ?? true).map((tile) => [tile.tile, tile.mask ?? 0]),
        );
        doubles = 0;
        for (const key of drawn.keys()) {
          const [z, x, y] = key.split('/').map(Number);
          for (let k = 1; k <= z; k++) {
            const mask = drawn.get(`${z - k}/${x >> k}/${y >> k}`);
            if (mask === undefined) continue;
            // The cell of the coarser tile's 4 by 4 that this one lies in; none for its child
            // of the next zoom, which covers four.
            const j = k - 2;
            const bit = j < 0 ? 0 : 1 << (4 * ((y >> j) & 3) + ((x >> j) & 3));
            if (!(mask & bit)) doubles++;
          }
        }
      }
    }
    return {
      mode,
      globeZoom: map?.getZoom(),
      lon: at?.lon,
      lat: at?.lat,
      distanceM: pose?.distance,
      pitchDeg: pose?.pitch,
      bearingDeg: pose?.bearing,
      aboveGroundM: ground === undefined ? undefined : camera.y - ground,
      tiles: tiles && {
        held: tiles.length,
        byLevel: count((tile) => tile.level ?? `z${parse(tile)[0]} ${tile.detail}`),
        byState: count((tile) => tile.state),
        failed: tiles.filter((tile) => tile.state === 'failed').map((tile) => tile.tile),
        // Where its near detail is drawn, that hides what is missing.
        short: tiles.filter((tile) => tile.short && tile.level !== 'N').map((tile) => tile.tile),
        nearDetail: near ?? null,
        doubles,
        factor: Number.isFinite(factor) ? Number(factor.toFixed(2)) : null,
      },
    };
  });

/** The pixels below the horizon that no geometry covers. */
const uncovered = (page) =>
  page.evaluate(() => {
    const { view, tiles } = window.globe;
    const { renderer, scene, camera } = view;
    const background = scene.background;
    if (!background?.isColor) return null;
    const gl = renderer.getContext();
    const width = gl.drawingBufferWidth,
      height = gl.drawingBufferHeight;
    camera.updateMatrixWorld();
    // A level line of sight ahead of the camera. The camera never rolls, so it is one row.
    const ahead = camera.getWorldDirection(camera.position.clone()).setY(0).normalize();
    const level = camera.position.clone().addScaledVector(ahead, 1000).project(camera).y;
    const horizon = Math.min(height, Math.max(0, Math.ceil(((1 - level) / 2) * height)));

    const pixels = new Uint8Array(width * height * 4);
    const key = new Uint8Array(4);
    const visible = tiles.root.visible;
    // The page's own drawn style lays a sky over the scene's background, so a hole does not show
    // that colour there. A plain draw does, here in a colour no tile has.
    scene.background = background.clone().setRGB(1, 0, 1);
    try {
      tiles.root.visible = false;
      renderer.render(scene, camera);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, key);
      tiles.root.visible = visible;
      renderer.render(scene, camera);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    } finally {
      tiles.root.visible = visible;
      scene.background = background;
      view.redraw();
    }
    // Something else than a tile is drawn there, or the draw did not take the colour.
    if (key[0] !== 255 || key[1] !== 0 || key[2] !== 255)
      return {
        horizon: horizon / height,
        share: null,
        nearestM: null,
        problem: `the key colour was drawn as ${key.slice(0, 3).join(', ')}`,
      };
    let holes = 0,
      nearest;
    // The buffer's first row is the picture's last: the nearest ground first.
    for (let up = 0; up < height - horizon; up++)
      for (let x = 0; x < width; x++) {
        const i = (up * width + x) * 4;
        if (pixels[i] !== key[0] || pixels[i + 1] !== key[1] || pixels[i + 2] !== key[2]) continue;
        holes++;
        nearest ??= [((x + 0.5) / width) * 2 - 1, ((up + 0.5) / height) * 2 - 1];
      }
    let nearestM = null;
    if (nearest && view.controls) {
      const ray = camera.position.clone().set(nearest[0], nearest[1], 0.5).unproject(camera);
      ray.sub(camera.position);
      const fall = camera.position.y - view.controls.target.y;
      if (ray.y < 0) nearestM = (Math.hypot(ray.x, ray.z) / -ray.y) * fall;
    }
    const below = (height - horizon) * width;
    return {
      horizon: horizon / height,
      share: below ? holes / below : null,
      nearestM,
      problem: null,
    };
  });

/** A few frames, so that what was asked for is on the screen. */
const drawn = (page) =>
  page.evaluate(async () => {
    window.globe.view.redraw();
    for (let i = 0; i < 4; i++) await new Promise((done) => requestAnimationFrame(done));
  });

/** The pixels below the horizon that look as they do with the tiles hidden. */
async function background(page, picture, horizon) {
  const setTiles = (visible) =>
    page.evaluate((visible) => (window.globe.tiles.root.visible = visible), visible);
  let empty;
  await setTiles(false);
  try {
    await drawn(page);
    empty = await page.locator('#view').screenshot();
  } finally {
    await setTiles(true);
    await drawn(page);
  }
  return page.evaluate(
    async ({ pictures, horizon }) => {
      const read = async (base64) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [full, empty] = await Promise.all(pictures.map(read));
      // What lies over the picture is the same in both: the line of credits, and the panel, which
      // reaches a pixel into it. Left out.
      const view = document.querySelector('#view').getBoundingClientRect();
      const scale = full.width / view.width;
      const over = ['#credit', '#panel']
        .flatMap((id) => document.querySelector(id)?.getBoundingClientRect() ?? [])
        .map((box) => ({
          left: Math.floor((box.left - view.left) * scale),
          right: Math.ceil((box.right - view.left) * scale),
          top: Math.floor((box.top - view.top) * scale),
          bottom: Math.ceil((box.bottom - view.top) * scale),
        }));
      const covered = (x, y) =>
        over.some((box) => x >= box.left && x < box.right && y >= box.top && y < box.bottom);
      let below = 0,
        same = 0;
      for (let y = Math.ceil(horizon * full.height); y < full.height; y++)
        for (let x = 0; x < full.width; x++) {
          if (covered(x, y)) continue;
          below++;
          const i = (y * full.width + x) * 4;
          let apart = 0;
          for (let c = 0; c < 3; c++)
            apart = Math.max(apart, Math.abs(full.data[i + c] - empty.data[i + c]));
          if (apart <= 2) same++;
        }
      return below ? same / below : null;
    },
    { pictures: [picture, empty].map((png) => png.toString('base64')), horizon },
  );
}

/** Frame times of a turning camera, and what one frame draws over all its passes. */
const frames = (page) =>
  page.evaluate(async () => {
    const { view } = window.globe;
    const pose = view.pose();
    const gl = view.renderer.getContext();
    const pixel = new Uint8Array(4);
    const twoFrames = () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const turned = (by) =>
      view.look(pose.x, pose.z, pose.distance, pose.pitch, pose.bearing + by * 1.5);
    // bench/globe-detail.mjs: drawn, then one pixel read back so that the GPU has finished it.
    const frame = async (by) => {
      turned(by);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      const start = performance.now();
      await twoFrames();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return performance.now() - start;
    };
    // The first frames compile programs and upload buffers: not counted.
    for (let i = 0; i < 12; i++) await frame(i);
    const times = [];
    for (let i = 0; i < 40; i++) times.push(await frame(i % 20));
    const { info } = view.renderer;
    info.autoReset = false;
    info.reset();
    turned(0);
    await twoFrames();
    const { calls, triangles } = info.render;
    info.autoReset = true;
    return { times, calls, triangles };
  });

/** Where the browser writes down its crashes. */
const crashes = mkdtempSync(join(tmpdir(), 'globe-journey-'));
const browser = await chromium.launch({
  channel: 'chromium',
  args: flags,
  env: { ...process.env, BREAKPAD_DUMP_LOCATION: crashes },
});
const system = await inTime(
  ANSWER_LIMIT_MS,
  browser.newBrowserCDPSession(),
  "the browser's session",
);

/** The page is gone, or gives no answer: the journey cannot go on. */
class Ended extends Error {}

/** Watches the page of one journey, and says when it is of no use any more. */
function watchPage() {
  const started = Date.now();
  const process = new PageProcess();
  let answeredMs, end;
  const ended = new Promise((_, reject) => (end = (why) => reject(new Ended(why))));
  // Nobody may be waiting when it ends.
  ended.catch(() => undefined);
  let watching = true;
  void (async () => {
    for (; watching; await pause(500)) {
      const info = await within(5000, system.send('SystemInfo.getProcessInfo'));
      if (!info) continue;
      const renderers = info.processInfo
        .filter(({ type }) => type === 'renderer')
        .map(({ id, cpuTime }) => ({ id, weight: cpuTime }));
      if (process.see(Date.now(), renderers, answeredMs)) return end('crashed');
    }
  })();
  return {
    started,
    /** What some work with the page gives, unless the page ends first or it takes too long. */
    async answer(work, limitMs) {
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Ended('no answer')), limitMs);
      });
      try {
        const answer = await Promise.race([work(), ended, late]);
        answeredMs = Date.now();
        return answer;
      } finally {
        clearTimeout(timer);
      }
    },
    stop: () => (watching = false),
  };
}

const newContext = () =>
  inTime(ANSWER_LIMIT_MS, browser.newContext({ viewport }), 'a new browser context');
const newPage = (context) => inTime(ANSWER_LIMIT_MS, context.newPage(), 'a new page');

/** Whether a request made inside one of the page's workers is counted, tried on the page itself.
 * Null, and why, if that could not be tried. */
async function workersCounted() {
  const context = await newContext();
  try {
    const page = await newPage(context);
    const url = `${base}/dev/globe.html?asked-by=worker`;
    await page.goto(`${base}/dev/globe.html`);
    await page.waitForFunction(() => window.globe, null, { timeout: 120000 });
    const worker = page.workers().find((w) => w.url().includes('/dev/globe/worker'));
    if (!worker) throw new Error('the page has no tile worker');
    // Only now: a page that loads slowly must not use up the time.
    const seen = page.waitForEvent('requestfinished', {
      predicate: (request) => request.url() === url,
      timeout: 30000,
    });
    const reported = seen.catch(() => undefined);
    const asked = worker.evaluate(
      (url) => fetch(url).then(async (response) => (await response.arrayBuffer()).byteLength),
      url,
    );
    const bytes = await inTime(ANSWER_LIMIT_MS, asked, 'a request of a worker');
    const request = await reported;
    const counted = Boolean(request) && (await request.sizes()).responseBodySize === bytes;
    return { counted, problem: null };
  } catch (error) {
    return { counted: null, problem: String(error).split('\n')[0].slice(0, 300) };
  } finally {
    await within(10000, context.close());
  }
}

const commit = () => {
  try {
    const cwd = fileURLToPath(new URL('.', import.meta.url));
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd }).toString().trim();
  } catch {
    return null;
  }
};
const workers = await workersCounted();
const result = {
  format: 1,
  note: process.env.GLOBE_NOTE ?? null,
  comparisonNote:
    "The Frankfurt figures this bench is compared with were taken by that project's own session on its live site, and their exact method is not written down in its repository: the comparison is approximate.",
  startedAt: new Date().toISOString(),
  commit: commit(),
  query,
  viewport,
  picture: null,
  gpu: null,
  settings: null,
  workerRequestsCounted: workers.counted,
  workerRequestsProblem: workers.problem,
  definitions,
  members: { used: [], missing: [] },
  /** Of all journeys: how many ended early, tiles that had failed and near details that were missing when a
   * step was measured, and errors. */
  summary: null,
  journeys: [],
};
const summary = () => {
  const steps = result.journeys.flatMap((journey) => journey.steps);
  const near = steps.flatMap(({ tiles }) => tiles?.nearDetail ?? []);
  return {
    steps: steps.length,
    crashed: result.journeys.filter(({ ended }) => ended === 'crashed').length,
    noAnswer: result.journeys.filter(({ ended }) => ended === 'no answer').length,
    neverSettled: steps.filter(({ load }) => load.settledMs === null).length,
    failedTiles: steps.reduce((sum, { tiles }) => sum + (tiles?.failed.length ?? 0), 0),
    shortTiles: steps.reduce((sum, { tiles }) => sum + (tiles?.short.length ?? 0), 0),
    nearDetail: nearCounts(near),
    errors: result.journeys.reduce(
      (sum, { steps, errors = [] }) =>
        sum + errors.length + steps.reduce((all, step) => all + step.errors.length, 0),
      0,
    ),
  };
};
const write = () => {
  result.summary = summary();
  writeFileSync(out, `${JSON.stringify(result, null, 1)}\n`);
};

async function header(page) {
  const found = await membersIn(page);
  const listed = members.map(([name, usedFor, instead], i) => ({
    name,
    usedFor,
    instead,
    found: found[i],
  }));
  result.members = {
    used: listed.filter((m) => m.found).map((m) => m.name),
    missing: listed
      .filter((m) => !m.found)
      .map(({ name, usedFor, instead }) => ({ name, usedFor, instead })),
  };
  Object.assign(
    result,
    await page.evaluate(() => {
      const gl = window.globe.view?.renderer?.getContext();
      const names = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        picture: gl ? { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight } : null,
        gpu: names ? gl.getParameter(names.UNMASKED_RENDERER_WEBGL) : null,
        settings: structuredClone(window.globe.settings ?? null),
      };
    }),
  );
}

/** Runs a part of a step; what fails is noted, and the rest of the step goes on, unless the page is of no
 * use any more. */
const attemptOn =
  (watch) =>
  async (errors, what, work, moreMs = 0) => {
    try {
      return await watch.answer(work, ANSWER_LIMIT_MS + moreMs);
    } catch (error) {
      if (error instanceof Ended) throw error;
      // The browser says so before `watchPage` sees that the process is gone.
      if (/(Target|Page) crashed/.test(String(error))) throw new Ended('crashed');
      errors.push(`${what}: ${String(error).split('\n')[0].slice(0, 300)}`);
      return null;
    }
  };

async function fly(name) {
  const steps = journeys[name];
  const journey = { name, url: null, ended: null, endedAt: null, crash: null, steps: [] };
  result.journeys.push(journey);
  const context = await newContext();
  const page = await newPage(context);
  await inTime(ANSWER_LIMIT_MS, page.addInitScript(watchStart), 'a new page');
  const watch = watchPage();
  const attempt = attemptOn(watch);
  const net = network(page);
  let errors = [];
  // Into the list of the step that is under way.
  listenTo(page, { push: (problem) => errors.push(problem) });

  let at = 0;
  try {
    for (at = 0; at < steps.length; at++) await flyStep(at);
  } catch (error) {
    if (!(error instanceof Ended)) throw error;
    const crashed = error.message === 'crashed';
    // The report is written while the process ends.
    if (crashed) await pause(1500);
    Object.assign(journey, {
      ended: error.message,
      endedAt: steps[at].name,
      crash: (crashed && crashIn(crashes, watch.started)) || null,
      // What the page said since the last step that was measured.
      errors,
    });
    write();
    console.log(
      `${name} ${steps[at].name}: ENDED, ${error.message}${journey.crash ? ` (${journey.crash.thread}, ${journey.crash.v8 ?? journey.crash.code})` : ''}`,
    );
  } finally {
    watch.stop();
    await within(10000, context.close());
  }

  /** One step: the way there, and what is measured there. */
  async function flyStep(i) {
    const step = steps[i];
    const problems = errors;
    let flown = null,
      onArrival = null,
      began,
      quietSince;
    if (i === 0) {
      const at = `lat=${step.lat}&lon=${step.lon}&dist=${step.dist}&pitch=${step.pitch}&bearing=${step.bearing}`;
      const path = `/dev/globe.html?${at}${query ? `&${query}` : ''}`;
      journey.url = path;
      await attempt(
        problems,
        'open',
        async () => {
          await page.goto(`${base}${path}`);
          await page.waitForFunction(() => window.globe, null, { timeout: 120000 });
        },
        120000,
      );
      began = await attempt(problems, 'clock', () => page.evaluate(() => performance.timeOrigin));
    } else {
      const seconds = step.travelS ?? 2;
      const times = await attempt(
        problems,
        'travel',
        () => travel(page, step, seconds),
        seconds * 1000,
      );
      began = Date.now();
      if ((await attempt(problems, 'busy', () => busy(page, net))) === false) quietSince = began;
      onArrival = await attempt(problems, 'arrival', async () =>
        (await state(page)).mode === 'view' ? uncovered(page) : null,
      );
      if (onArrival?.problem) problems.push(`arrival: ${onArrival.problem}`);
      flown = {
        seconds: round(seconds, 1),
        ...spread(times),
        uncoveredShareOnArrival: round(onArrival?.share, 5),
      };
    }
    const rest = await attempt(
      problems,
      'settle',
      () => settle(page, net, quietSince),
      SETTLE_LIMIT_MS,
    );
    // What failed and is tried again within seconds is no fault of the page; the time of rest is the first.
    if (rest?.at)
      problems.push(...((await attempt(problems, 'tries', () => untilTried(page), 60_000)) ?? []));
    const start = i
      ? null
      : await attempt(problems, 'start', () => page.evaluate(() => window.__journey));
    const traffic = (await attempt(problems, 'network', () => net.take())) ?? {};
    if (!result.gpu) await attempt(problems, 'header', () => header(page));

    const now = await attempt(problems, 'state', () => state(page));
    const inView = now?.mode === 'view';
    let file = null,
      cover = null,
      share = null,
      turned = null;
    if (inView) await attempt(problems, 'draw', () => drawn(page));
    const picture = await attempt(problems, 'picture', () =>
      page.locator(inView ? '#view' : '#map').screenshot(),
    );
    if (pictures && picture) {
      file = `${name}-${String(i).padStart(2, '0')}-${step.name}.png`;
      writeFileSync(`${pictures}/${file}`, picture);
    }
    if (inView) {
      cover = await attempt(problems, 'uncovered', () => uncovered(page));
      if (cover?.problem) problems.push(`uncovered: ${cover.problem}`);
      if (picture && cover)
        share = await attempt(problems, 'background', () =>
          background(page, picture, cover.horizon),
        );
      turned = await attempt(problems, 'frames', () => frames(page));
    }
    errors = [];

    const row = {
      name: step.name,
      asked: {
        lon: step.lon,
        lat: step.lat,
        distanceM: round(step.dist),
        pitchDeg: round(step.pitch, 1),
        bearingDeg: round(step.bearing, 1),
      },
      reached: {
        mode: now?.mode ?? null,
        globeZoom: round(now?.globeZoom, 2),
        lon: round(now?.lon, 4),
        lat: round(now?.lat, 4),
        distanceM: round(now?.distanceM),
        pitchDeg: round(now?.pitchDeg, 1),
        bearingDeg: round(now?.bearingDeg, 1),
        aboveGroundM: round(now?.aboveGroundM),
      },
      reachedDistance: now?.distanceM ? Math.abs(now.distanceM / step.dist - 1) < 0.01 : null,
      travel: flown,
      load: {
        readyMs: round(start?.readyMs),
        firstTrianglesMs: round(start?.firstTrianglesMs),
        settledMs: round(rest?.at - began),
        waitedFor: rest?.waitedFor ?? null,
      },
      network: traffic,
      tiles: now?.tiles ?? null,
      frame: {
        ...spread(turned?.times),
        triangles: turned?.triangles ?? null,
        calls: turned?.calls ?? null,
      },
      holes: {
        horizonRow: cover ? round(cover.horizon * result.picture.height) : null,
        backgroundShare: round(share, 5),
        uncoveredShare: round(cover?.share, 5),
        nearestUncoveredM: round(cover?.nearestM),
      },
      picture: file,
      errors: problems,
    };
    journey.steps.push(row);
    write();
    console.log(
      `${name} ${step.name}: ${row.reached.distanceM} of ${row.asked.distanceM} m (${row.reached.mode}), settled ${row.load.settledMs} ms, ${traffic.requests} requests, ${traffic.MB} MB, frame ${row.frame.medianMs} / ${row.frame.p95Ms} ms, ${row.frame.triangles} triangles, ${row.frame.calls} calls, uncovered ${row.holes.uncoveredShare}, background ${row.holes.backgroundShare}, near detail ${nearText(now?.tiles?.nearDetail)}${problems.length ? `, ERRORS ${problems.slice(0, 3).join(' | ')}` : ''}`,
    );
  }
}

let failed;
try {
  for (const name of names.length ? names : Object.keys(journeys)) await fly(name);
} catch (error) {
  // Of the browser or the bench itself, not of a page: what was measured is written all the same.
  failed = error;
  console.error(error);
}
/** Whether all was measured, of whole views. */
const isGood = () => {
  const { crashed, noAnswer, neverSettled, failedTiles, shortTiles, nearDetail, errors } =
    result.summary;
  const { done, ...missing } = nearDetail;
  const wrong = { crashed, noAnswer, neverSettled, failedTiles, shortTiles, errors };
  for (const [what, count] of Object.entries(missing))
    if (!['no room', 'without car parks'].includes(what)) wrong[`near detail ${what}`] = count;
    else if (count) console.error(`note: near detail: ${count} ${what}`);
  const found = Object.entries(wrong).filter(([, count]) => count);
  if (found.length)
    console.error(`problems: ${found.map(([what, count]) => `${count} ${what}`).join(', ')}`);
  return !failed && !found.length;
};
await endBench({
  ...{ save: write, isGood, folders: [crashes] },
  close: () => browser.close(),
  exit: (code) => process.exit(code),
});
