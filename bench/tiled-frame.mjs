import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

// The tiled 3D view's frame, broken down (2026-12-23, A2 frame time): headless Chromium on the GPU
// (ANGLE Direct3D 11, vsync and the frame rate limit off), a test build's page (`--mode test`).
// After `--wait` seconds at the page's first view (or `--pose x,y,zoom,pitch,bearing`, the 3D
// view's own frame, set after the wait and given `--settle` seconds more), it measures for
// `--seconds` each: the frame (rAF interval), the main thread's work a frame (the rAF callbacks),
// and the GPU's time by pass (EXT_disjoint_timer_query_webgl2: the shadow map, the scene, the
// water's reflection, each post pass, the overlay, and the gaps between them). With
// `--breakdown` it measures again with each part of the frame off in turn (a layer hidden, the
// shadow map not redrawn, the occlusion off, a lower resolution), each between two measurements
// of the whole frame. JSON lines out.
// Usage: node bench/tiled-frame.mjs <page url> [--wait 60] [--seconds 5] [--pose ...]
//          [--orbit 10] [--cpu-throttle 4] [--breakdown] [--only name,name] [--shot out.png] [--profile out.cpuprofile]
const [url, ...rest] = process.argv.slice(2);
if (!url) throw new Error('Usage: node bench/tiled-frame.mjs <page url> [options]');
const option = (name) => {
  const at = rest.indexOf(`--${name}`);
  return at < 0 ? undefined : rest[at + 1];
};
const flag = (name) => rest.includes(`--${name}`);
const waitS = Number(option('wait') ?? 60);
const seconds = Number(option('seconds') ?? 5);
const settleS = Number(option('settle') ?? 20);
const pose = option('pose')
  ?.split(',')
  .map((v) => (v === '' ? null : Number(v)));
const orbit = Number(option('orbit') ?? 0);
const only = option('only')?.split(',');
const shot = option('shot');
const profile = option('profile');
/** `--cpu-throttle <n>`: the page's main thread n times slower (CDP), a laptop's CPU's stand-in,
 * while measuring. */
const throttle = Number(option('cpu-throttle') ?? 1);

const browser = await chromium.launch({
  channel: 'chromium',
  args: [
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--disable-gpu-vsync',
    '--disable-frame-rate-limit',
  ],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
// The main thread's work a frame: every rAF callback, timed.
await page.addInitScript(() => {
  const raf = window.requestAnimationFrame.bind(window);
  const probe = (window.__frameProbe = { cpu: [], stamps: [] });
  window.requestAnimationFrame = (callback) =>
    raf((now) => {
      const t0 = performance.now();
      try {
        callback(now);
      } finally {
        // The callbacks of one frame (the page's, `--orbit`'s) share its time.
        const ms = performance.now() - t0;
        if (probe.stamps.at(-1) === now) probe.cpu[probe.cpu.length - 1] += ms;
        else {
          probe.cpu.push(ms);
          probe.stamps.push(now);
        }
      }
    });
});
await page.goto(url);
await page.waitForFunction(() => !!window.cityflowsTiled3d, null, { timeout: 120_000 });
await page.waitForTimeout(waitS * 1000);
if (pose) {
  const [x, y, zoom, pitch, bearing] = pose;
  await page.evaluate(
    ([x, y, zoom, pitch, bearing]) => {
      // An empty x and y: the view's own centre.
      const at = window.cityflowsTiled.stats().view3d.camera.centre;
      window.cityflowsTiled.setView3D({ x: x ?? at.x, y: y ?? at.y }, zoom, pitch, bearing);
    },
    [x, y, zoom, pitch, bearing],
  );
  await page.waitForTimeout(settleS * 1000);
}

// `--orbit <deg/s>`: the camera turns about its target while measuring (the frame of a moving view).
if (orbit)
  await page.evaluate((rate) => {
    // The view once (the page's stats are not a frame's work), then turned from it.
    const { centre, zoom, pitch, bearing } = window.cityflowsTiled.stats().view3d.camera;
    const t0 = performance.now();
    const turn = (now) => {
      window.cityflowsTiled.setView3D(centre, zoom, pitch, bearing + (rate * (now - t0)) / 1000);
      requestAnimationFrame(turn);
    };
    requestAnimationFrame(turn);
  }, orbit);

// The GPU's time by pass: one timer query open at a time, switched as the frame's passes start
// and end (the shadow map draws inside the scene's render, the reflection inside a water surface's
// draw), read back a few frames later.
await page.evaluate(() => {
  const t = window.cityflowsTiled3d;
  const r = t.renderer;
  const gl = r.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const g = (window.__gpu = { frame: 0, results: [], look: [], drawn: [], post: 0 });
  let current = null;
  const open = [];
  const stack = [];
  const begin = (label) => {
    if (current) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      open.push(current);
      current = null;
    }
    if (!label) return;
    const q = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    current = { q, label, frame: g.frame };
  };
  const poll = () => {
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
    for (let i = 0; i < open.length;) {
      const o = open[i];
      if (!gl.getQueryParameter(o.q, gl.QUERY_RESULT_AVAILABLE)) {
        i++;
        continue;
      }
      if (!disjoint) g.results.push([o.frame, o.label, gl.getQueryParameter(o.q, gl.QUERY_RESULT)]);
      gl.deleteQuery(o.q);
      open.splice(i, 1);
    }
  };
  const nested = (label, run) => {
    stack.push(current?.label ?? 'gap');
    begin(label);
    try {
      return run();
    } finally {
      begin(stack.pop());
    }
  };
  const render = r.render.bind(r);
  r.render = (scene, camera) => {
    const label =
      scene === t.scene
        ? stack.includes('scene')
          ? 'reflect'
          : 'scene'
        : scene === t.look.overlay
          ? 'overlay'
          : `post${g.post++}`;
    return nested(label, () => render(scene, camera));
  };
  const shadow = r.shadowMap.render.bind(r.shadowMap);
  r.shadowMap.render = (...args) => nested('shadow', () => shadow(...args));
  const lookRender = t.look.render.bind(t.look);
  t.look.render = (camera) => {
    g.frame++;
    g.post = 0;
    const t0 = performance.now();
    begin('gap');
    try {
      lookRender(camera);
    } finally {
      begin(null);
      g.look.push(performance.now() - t0);
      // The frame's draws and triangles (the style pass sums its renders).
      g.drawn.push([r.info.render.calls, r.info.render.triangles]);
      poll();
    }
  };
});

if (throttle > 1) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  await page.waitForTimeout(3000);
}

const measure = async (name) => {
  await page.evaluate(() => {
    const p = window.__frameProbe;
    p.cpu.length = p.stamps.length = 0;
    window.__gpu.results.length = window.__gpu.look.length = window.__gpu.drawn.length = 0;
    window.__gpu.from = window.__gpu.frame + 1;
    window.cityflowsTiled.resetFrameTimes();
  });
  await page.waitForTimeout(seconds * 1000);
  const out = await page.evaluate(() => {
    const p = window.__frameProbe;
    const g = window.__gpu;
    const med = (a) => {
      const s = [...a].sort((x, y) => x - y);
      return s.length ? s[Math.floor(s.length / 2)] : 0;
    };
    const p95 = (a) => {
      const s = [...a].sort((x, y) => x - y);
      return s.length ? s[Math.floor(s.length * 0.95)] : 0;
    };
    const intervals = p.stamps.slice(1).map((s, i) => s - p.stamps[i]);
    // Each frame's GPU ms by pass (summed within the frame), then the median over frames.
    const byFrame = new Map();
    for (const [frame, label, ns] of g.results) {
      if (frame < g.from) continue;
      const f = byFrame.get(frame) ?? {};
      f[label] = (f[label] ?? 0) + ns / 1e6;
      byFrame.set(frame, f);
    }
    const frames = [...byFrame.values()];
    const labels = [...new Set(frames.flatMap((f) => Object.keys(f)))].sort();
    const gpu = {};
    for (const l of labels) gpu[l] = +med(frames.map((f) => f[l] ?? 0)).toFixed(2);
    const totals = frames.map((f) => Object.values(f).reduce((a, b) => a + b, 0));
    const v = window.cityflowsTiled.stats().view3d;
    return {
      frameMs: +med(intervals).toFixed(1),
      frameP95: +p95(intervals).toFixed(1),
      frames: intervals.length,
      cpuMs: +med(p.cpu).toFixed(1),
      lookCpuMs: +med(g.look).toFixed(1),
      gpuMs: +med(totals).toFixed(1),
      gpu,
      // A frame's at most (one with the shadow map drawn) and median.
      triangles: Math.max(...g.drawn.map((d) => d[1])),
      calls: Math.max(...g.drawn.map((d) => d[0])),
      callsMedian: med(g.drawn.map((d) => d[0])),
      geometryMB: v.geometryMB,
      near: v.near.shown,
      far: v.far.shown,
    };
  });
  console.log(JSON.stringify({ name, ...out }));
  return out;
};

// The parts of the frame to turn off in turn: taken out of the scene and put back (the page sets
// its tiles' visibility and layers itself). `test` picks a tile's roots, `each` their descendants.
const hideScript = (test, each = '(c, o) => c === o') => `(() => {
  const t = window.cityflowsTiled3d;
  const saved = (window.__hidden = []);
  const picked = [];
  for (const tile of t.tiles().values())
    for (const o of tile.meshes)
      if ((${test})(tile, o)) o.traverse((c) => (${each})(c, o) && picked.push(c));
  for (const c of picked) if (c.parent) { saved.push([c, c.parent]); c.removeFromParent(); }
})()`;
const showScript = `(() => { for (const [o, parent] of window.__hidden) parent.add(o); })()`;
const parts = [
  {
    name: 'no shadow map redraw',
    on: 'window.cityflowsTiled3d.renderer.shadowMap.autoUpdate = false',
    off: 'window.cityflowsTiled3d.renderer.shadowMap.autoUpdate = true',
  },
  {
    name: 'no occlusion',
    on: 'window.cityflowsTiled3d.look.styles.occlusion = false',
    off: 'window.cityflowsTiled3d.look.styles.occlusion = true',
  },
  {
    name: 'pixel ratio 0.5',
    on: 'window.cityflowsTiled3d.renderer.setPixelRatio(0.5)',
    off: 'window.cityflowsTiled3d.renderer.setPixelRatio(1)',
  },
  {
    name: 'pixel ratio 0.75',
    on: 'window.cityflowsTiled3d.renderer.setPixelRatio(0.75)',
    off: 'window.cityflowsTiled3d.renderer.setPixelRatio(1)',
  },
  ...[
    ['near buildings', `(t, o) => !t.layer && !t.far && o.name === 'detailedBuildings'`],
    ['near road surfaces', `(t, o) => !t.layer && !t.far && o.name === 'surfaces'`],
    [
      'near markings',
      `(t, o) => !t.layer && !t.far && (o.name === 'markings' || o.name === 'crossings')`,
    ],
    [
      'near other',
      `(t, o) => !t.layer && !t.far && !/^(detailedBuildings|surfaces|markings|crossings)$/.test(o.name)`,
    ],
    ['far tiles', '(t) => !t.layer && t.far'],
    ...[
      'ground',
      'ground-near',
      'roofs',
      'vegetation-lite',
      'ground-cover',
      'street',
      'water',
      'water-far',
      'rail',
      'rail-near',
      'footbridges',
      'labels',
    ].map((l) => [`layer ${l}`, `(t) => t.layer === '${l}'`]),
    ['all near', '(t) => !t.layer && !t.far'],
    ['instanced in layers', '(t) => !!t.layer', '(c) => !!c.isInstancedMesh'],
    ['plain meshes in layers', '(t) => !!t.layer', '(c) => !!c.isMesh && !c.isInstancedMesh'],
    ['all layers', '(t) => !!t.layer'],
  ].map(([name, test, each]) => ({ name, on: hideScript(test, each), off: showScript })),
].filter((p) => !only || only.includes(p.name));

const base = await measure('frame');
if (flag('breakdown')) {
  for (const part of parts) {
    await page.evaluate(part.on);
    await page.waitForTimeout(1000);
    await measure(part.name);
    await page.evaluate(part.off);
    await page.waitForTimeout(1000);
    await measure('frame');
  }
}
// The main thread's CPU profile over `--seconds` (a .cpuprofile; an unminified build names the
// functions).
if (profile) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  await page.waitForTimeout(seconds * 1000);
  const { profile: data } = await cdp.send('Profiler.stop');
  writeFileSync(profile, JSON.stringify(data));
}
if (shot) await page.screenshot({ path: shot });
console.log(JSON.stringify({ errors: errors.slice(0, 5), base: base.frameMs }));
await browser.close();
