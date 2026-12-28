// Prototype (not for main): opens a view of the globe prototype again and again and keeps a heartbeat
// of the page's main thread from outside, to find out when it stops answering and in what.
//   node bench/globe-with-server.mjs node bench/globe-freeze.mjs <out.json> [key=value ...]
//     view=lon|lat|dist|pitch|bearing   Shinjuku without it
//     query=detail=2                    added to the page's address, for example detail=2&block=quarter
//     runs=6 visits=2                   each run has a new browser profile; the second visit of a run is
//                                       a new browser on the same profile, whose store is then filled
//     shaders=drop                      the profile's shader caches are deleted between the visits
//     timeout=300                       seconds until a visit is given up
//     probe=0                           without the counters round the page's WebGL calls
//     draw=0                            the page draws nothing of its 3D view, and so uploads and
//                                       compiles nothing for it
//     profile=1                         samples the main thread's stack; saves what the gaps were spent in
//     trace=1                           saves a Chrome trace of every visit beside the JSON
//     cpu=4                             the main thread slowed down so many times
//     workingset=3000                   (Windows) the page's process gets no more of the memory than so
//                                       many MB: beyond that Windows takes pages from it (they stay
//                                       in the memory of the machine while that has room: no reads from disk)
//     cores=2                           (Windows) the whole browser shares the last so many processors of
//                                       the machine, as on a small machine or one that others load
//     angle=d3d11 flags=--a,--b         the browser's renderer and more of its flags
//     picture=1                         saves a picture of every visit beside the JSON
// The heartbeat is an expression the browser is asked to evaluate, the next one 100 ms after the
// answer to the last: the time to its answer is how long the main thread was away. `gaps` are those of
// half a second or more, `stalls` those of 5 s or more. While one is under way the page is asked for
// V8's counters, which it gives between two steps of a script but not from inside a native call
// (`scriptAnswered`), and the processor time of each process of the browser is taken before and after.
import { chromium } from '@playwright/test';
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, freemem, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const GAP_MS = 500;
const STALL_MS = 5000;

const [out, ...args] = process.argv.slice(2);
if (!out || args.some((arg) => !/^\w+=/.test(arg))) {
  console.error('usage: node bench/globe-freeze.mjs <out.json> [key=value ...]');
  process.exit(2);
}
const given = Object.fromEntries(
  args.map((arg) => [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const options = {
  view: '139.70215|35.6802|160|38|20',
  query: 'detail=2',
  runs: 6,
  visits: 2,
  shaders: 'keep',
  timeout: 300,
  probe: 1,
  draw: 1,
  profile: 0,
  trace: 0,
  cpu: 1,
  workingset: 0,
  cores: 0,
  angle: 'd3d11',
  flags: '',
  picture: 0,
  ...given,
};
for (const [key, value] of Object.entries(options))
  if (/^[\d.]+$/.test(value)) options[key] = Number(value);
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const [lon, lat, dist = '160', pitch = '38', bearing = '20'] = options.view.split('|');
const url = `${base}/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&${options.query}`;
mkdirSync(dirname(out), { recursive: true });
const beside = (name) => join(dirname(out), `${basename(out, '.json')}-${name}`);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const idsOf = (list) => list.map(({ id }) => id);
const mb = (bytes) => Math.round(bytes / 1e5) / 10;

/** In the page, before its own scripts: how long the calls that can block take, by name, and each of
 * them that took long; the animation frames; the longest tasks; and what joined the scene. */
function probe([on, draws]) {
  const SLOW_MS = 30;
  const watch = (window.freeze = {
    calls: {},
    slow: [],
    frames: { n: 0, longest: 0, over100: 0 },
    tasks: [],
    joined: [],
    lost: [],
  });
  document.addEventListener('webglcontextlost', () => watch.lost.push(performance.now()), true);
  new PerformanceObserver((list) => {
    for (const { startTime, duration } of list.getEntries())
      if (duration >= 200) watch.tasks.push({ at: startTime, ms: duration });
  }).observe({ type: 'longtask', buffered: true });
  const note = (name, start, bytes, of) => {
    const ms = performance.now() - start;
    const sum = (watch.calls[name] ??= { n: 0, ms: 0, longest: 0, bytes: 0, largest: 0 });
    sum.n++;
    sum.ms += ms;
    sum.longest = Math.max(sum.longest, ms);
    sum.bytes += bytes;
    sum.largest = Math.max(sum.largest, bytes);
    if (ms >= SLOW_MS) watch.slow.push({ name, at: start, ms, bytes, of: of?.() });
  };
  const request = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (call) =>
    request((now) => {
      const start = performance.now();
      try {
        call(now);
      } finally {
        const ms = performance.now() - start;
        watch.frames.n++;
        watch.frames.longest = Math.max(watch.frames.longest, ms);
        if (ms > 100) watch.frames.over100++;
        if (ms >= 200) watch.slow.push({ name: 'animation frame', at: start, ms, bytes: 0 });
      }
    });
  // What joins the scene, once the page has its tiles.
  const partOf = (part) => {
    let triangles = 0,
      largest = 0;
    part.group.traverse(({ geometry, count = 1 }) => {
      if (!geometry) return;
      const { index, attributes } = geometry;
      triangles += (((index ?? attributes.position)?.count ?? 0) / 3) * count;
      for (const a of [index, ...Object.values(attributes)])
        largest = Math.max(largest, a?.array?.byteLength ?? 0);
    });
    return { triangles: Math.round(triangles), largestBytes: largest };
  };
  const timer = setInterval(() => {
    const tiles = window.globe?.tiles;
    if (!tiles) return;
    clearInterval(timer);
    if (!draws) window.globe.view.draw = () => {};
    const timed = (object, name, more = () => ({})) => {
      const call = object[name]?.bind(object);
      if (!call) return;
      object[name] = (...given) => {
        const start = performance.now();
        const result = call(...given);
        const ms = performance.now() - start;
        const told = more(result, ...given);
        if (told) watch.joined.push({ step: name, at: start, ms, ...told });
        else if (ms >= SLOW_MS) watch.slow.push({ name: `tiles ${name}`, at: start, ms, bytes: 0 });
        return result;
      };
    };
    const { details, layers } = tiles;
    timed(details, 'make', (part, _, { name, block, bytes, tile: { z, x, y } }) => ({
      ...{ tile: `N ${z}/${x}/${y}`, name, block, bytes },
      ...partOf(part),
    }));
    timed(details, 'join', (_, __, { name, block, bytes }) => ({ name, block, bytes }));
    timed(layers, 'make', (_, { tile, stats }) => ({
      ...{ tile: tile && `${tile.z}/${tile.x}/${tile.y}`, bytes: stats?.bytes },
    }));
    timed(details, 'mergeDensity', () => undefined);
    timed(tiles, 'received', () => undefined);
    timed(tiles, 'tick', () => undefined);
    timed(tiles, 'report', () => undefined);
  }, 5);
  if (!on) return;
  // The calls of WebGL that may wait for the GPU process, and those that send it much.
  const gl = WebGL2RenderingContext.prototype;
  const sources = new WeakMap(),
    programs = new WeakMap();
  const nameOf = (program) => {
    const texts = programs.get(program) ?? [];
    const name = texts.map((text) => /#define SHADER_NAME (\S*)/.exec(text)?.[1]).find(Boolean);
    let hash = 0;
    for (const text of texts)
      for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return `${name ?? '?'} ${(hash >>> 0).toString(16)} ${texts.map((text) => text.length).join('+')}`;
  };
  const { shaderSource, attachShader } = gl;
  gl.shaderSource = function (shader, text) {
    sources.set(shader, text);
    return shaderSource.call(this, shader, text);
  };
  gl.attachShader = function (program, shader) {
    programs.set(program, [...(programs.get(program) ?? []), sources.get(shader) ?? '']);
    return attachShader.call(this, program, shader);
  };
  const bytesOf = (values) => {
    for (const value of values)
      if (value?.byteLength !== undefined) return value.byteLength;
      else if (value instanceof ImageBitmap) return value.width * value.height * 4;
    return 0;
  };
  for (const name of Object.getOwnPropertyNames(gl)) {
    if (
      !/^(compileShader|linkProgram|get(Program|Shader|Active|Uniform|Attrib|Error|Param|Ext|Sync)|bufferData|bufferSubData|tex|copyTex|compressedTex|generateMipmap|readPixels|checkFramebuffer|draw|clear$|flush|finish|fenceSync|clientWaitSync|blitFramebuffer)/.test(
        name,
      )
    )
      continue;
    const call = Object.getOwnPropertyDescriptor(gl, name)?.value;
    if (typeof call !== 'function') continue;
    gl[name] = function (...values) {
      const start = performance.now();
      const result = call.apply(this, values);
      const program = values[0] instanceof WebGLProgram ? values[0] : undefined;
      note(name, start, bytesOf(values), () =>
        program ? nameOf(program) : name.startsWith('draw') ? values.join(' ') : undefined,
      );
      return result;
    };
  }
  for (const [of, names] of [
    [IDBObjectStore.prototype, ['put', 'get']],
    [Worker.prototype, ['postMessage']],
  ])
    for (const name of names) {
      const call = of[name];
      of[name] = function (...values) {
        const start = performance.now();
        const result = call.apply(this, values);
        note(name, start, bytesOf(values));
        return result;
      };
    }
  // A message from a worker is read out of its bytes when the page first looks at it.
  const { get } = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data');
  Object.defineProperty(MessageEvent.prototype, 'data', {
    get() {
      const start = performance.now();
      const data = get.call(this);
      note('message data', start, 0);
      return data;
    },
  });
}

/** Asked of one PowerShell that stays open: working set, private memory and page faults of processes;
 * and a bound on the working set of some. */
function memoryOf() {
  if (process.platform !== 'win32') return { of: async () => ({}), bound() {}, end() {} };
  const script = `
$ErrorActionPreference = "SilentlyContinue"
Add-Type -Namespace Globe -Name Memory -MemberDefinition '
[StructLayout(LayoutKind.Sequential)] public struct Counters { public uint cb; public uint faults;
  public UIntPtr peakWorkingSet, workingSet, a, b, c, d, pagefile, peakPagefile; }
[DllImport("psapi.dll")] public static extern bool GetProcessMemoryInfo(IntPtr process, out Counters counters, uint size);
[DllImport("kernel32.dll")] public static extern bool SetProcessWorkingSetSizeEx(IntPtr process, IntPtr least, IntPtr most, uint flags);'
while ($line = [Console]::In.ReadLine()) {
  $most, $cores, $pids = $line -split " "
  $r = foreach ($p in Get-Process -Id ($pids -split ",")) {
    # A hard bound: QUOTA_LIMITS_HARDWS_MAX_ENABLE, QUOTA_LIMITS_HARDWS_MIN_DISABLE.
    if ($most -ne "0") { [void][Globe.Memory]::SetProcessWorkingSetSizeEx($p.Handle, [IntPtr]1MB, [IntPtr]([long]$most * 1000000), 6) }
    if ($cores -ne "0") { $p.ProcessorAffinity = [IntPtr][long]$cores }
    $c = New-Object Globe.Memory+Counters
    [void][Globe.Memory]::GetProcessMemoryInfo($p.Handle, [ref]$c, 80)
    "$($p.Id):$($p.WorkingSet64):$($p.PrivateMemorySize64):$($c.faults)"
  }
  [Console]::Out.WriteLine(@($r) -join ",")
}`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const shell = spawn('powershell', ['-NoProfile', '-EncodedCommand', encoded], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: shell.stdout });
  const ask = (most, processors, pids) =>
    new Promise((done) => {
      lines.once('line', (line) =>
        done(
          Object.fromEntries(
            line
              .split(',')
              .filter(Boolean)
              .map((entry) => entry.split(':').map(Number))
              .map(([pid, workingSet, held, faults]) => [pid, { workingSet, held, faults }]),
          ),
        ),
      );
      shell.stdin.write(`${most} ${processors} ${pids.join(',')}\n`);
    });
  return {
    of: (pids) => ask(0, 0, pids),
    bound: ask,
    end: () => shell.kill(),
  };
}

/** What the main thread's samples of a stretch of time were in, the most first. */
function spentIn(profile, from, to) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map();
  for (const { id, children = [] } of profile.nodes)
    for (const child of children) parents.set(child, id);
  const stackOf = (id) => {
    const names = [];
    for (let at = id; at !== undefined && names.length < 14; at = parents.get(at)) {
      const { functionName, url, lineNumber } = nodes.get(at).callFrame;
      names.push(
        `${functionName || '(anonymous)'}${url ? ` ${url.split('/').pop().split('?')[0]}:${lineNumber + 1}` : ''}`,
      );
    }
    return names.join(' < ');
  };
  const spent = new Map();
  let at = profile.startTime;
  profile.samples.forEach((id, i) => {
    const before = at;
    at += profile.timeDeltas[i];
    const us = Math.min(at, to) - Math.max(before, from);
    // A sample stands for the time up to it: during a long call V8 takes none.
    if (us > 0) spent.set(id, (spent.get(id) ?? 0) + us);
  });
  return [...spent]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([id, us]) => ({ ms: Math.round(us / 1000), stack: stackOf(id) }));
}

async function visit(folder, name) {
  const context = await chromium.launchPersistentContext(folder, {
    channel: 'chromium',
    viewport: { width: 1600, height: 900 },
    args: [
      `--use-angle=${options.angle}`,
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--enable-precise-memory-info',
      ...options.flags.split(',').filter(Boolean),
    ],
  });
  const memory = memoryOf();
  const errors = [];
  let crashed = false;
  let result;
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    page.on('pageerror', (error) => errors.push(`page: ${String(error).slice(0, 300)}`));
    page.on('crash', () => (crashed = true));
    page.on('console', (message) => {
      if (['error', 'warning'].includes(message.type()))
        errors.push(`${message.type()}: ${message.text().slice(0, 300)}`);
    });
    await page.addInitScript(probe, [Boolean(options.probe), Boolean(options.draw)]);
    const cdp = await context.newCDPSession(page);
    // A session of its own: its answers do not wait behind the heartbeat's.
    const side = await context.newCDPSession(page);
    const whole = await context.browser()?.newBrowserCDPSession();
    await side.send('Performance.enable');
    if (options.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: options.cpu });
    // The workers' heaps, asked through the page's session. A worker answers between two stages.
    const workers = new Map();
    side.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
      if (targetInfo.type === 'worker') workers.set(sessionId, {});
    });
    side.on('Target.detachedFromTarget', ({ sessionId }) => workers.delete(sessionId));
    const heapPeaks = new Map();
    side.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
      const { result: used } = JSON.parse(message);
      if (used?.usedSize === undefined || !workers.has(sessionId)) return;
      const now = {
        usedMB: mb(used.usedSize),
        totalMB: mb(used.totalSize),
        buffersMB: mb(used.backingStorageSize ?? 0),
      };
      workers.set(sessionId, now);
      const peak = heapPeaks.get(sessionId) ?? { usedMB: 0, totalMB: 0, buffersMB: 0 };
      for (const key of Object.keys(now)) peak[key] = Math.max(peak[key], now[key]);
      heapPeaks.set(sessionId, peak);
    });
    await side.send('Target.setAutoAttach', {
      ...{ autoAttach: true, waitForDebuggerOnStart: false, flatten: false },
    });
    let asks = 0;
    const askWorkers = () =>
      [...workers.keys()].map((sessionId) =>
        side
          .send('Target.sendMessageToTarget', {
            sessionId,
            message: JSON.stringify({ id: ++asks, method: 'Runtime.getHeapUsage' }),
          })
          .catch(() => {}),
      );
    const processes = async () =>
      whole
        ? (await whole.send('SystemInfo.getProcessInfo')).processInfo.map(
            ({ type, id, cpuTime }) => ({ type, id, cpuTime }),
          )
        : [];
    if (options.profile) {
      await side.send('Profiler.enable');
      await side.send('Profiler.setSamplingInterval', { interval: 2000 });
      await side.send('Profiler.start');
    }
    if (options.trace)
      await context.browser()?.startTracing(page, {
        path: beside(`${name}-trace.json`),
        categories: [
          ...['toplevel', 'gpu', 'gpu.angle', 'blink.user_timing', 'devtools.timeline', 'v8'],
          ...['disabled-by-default-v8.gc', 'disabled-by-default-gpu.service', 'mojom', 'ipc'],
        ],
      });

    // Two minutes after its start the browser runs a second GPU process for a moment, to learn what the
    // graphics card can do: that is no restart. The first one gone is.
    let gpu,
      gpuRestarts = 0;
    const bounded = new Set();
    const peak = {};
    const timeline = [];
    let freeMB = Infinity;
    const started = Date.now();
    const at = () => Date.now() - started;
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        try {
          const list = await processes();
          const gpusNow = idsOf(list.filter(({ type }) => type === 'GPU'));
          if (gpu !== undefined && gpusNow.length && !gpusNow.includes(gpu)) gpuRestarts++;
          if (!gpusNow.includes(gpu)) gpu = gpusNow[0] ?? gpu;
          const fresh = list.filter(({ id }) => !bounded.has(id));
          for (const { id } of fresh) bounded.add(id);
          const { workingset, cores } = options;
          const pages = fresh.filter(({ type }) => type === 'renderer');
          if (workingset && pages.length) await memory.bound(workingset, 0, idsOf(pages));
          if (cores && fresh.length)
            await memory.bound(
              0,
              (2 ** cores - 1) * 2 ** (availableParallelism() - cores),
              idsOf(fresh),
            );
          const held = await memory.of(idsOf(list));
          freeMB = Math.min(freeMB, mb(freemem()));
          askWorkers();
          const sums = {};
          for (const { type, id } of list) {
            sums[type] ??= { workingSet: 0, held: 0, faults: 0 };
            sums[type].faults += held[id]?.faults ?? 0;
            sums[type].workingSet += held[id]?.workingSet ?? 0;
            sums[type].held += held[id]?.held ?? 0;
          }
          for (const [type, sum] of Object.entries(sums)) {
            peak[type] ??= { workingSetMB: 0, privateMB: 0 };
            peak[type].workingSetMB = Math.max(peak[type].workingSetMB, mb(sum.workingSet));
            peak[type].privateMB = Math.max(peak[type].privateMB, mb(sum.held));
          }
          timeline.push([
            at(),
            mb(sums.renderer?.workingSet ?? 0),
            mb(sums.renderer?.held ?? 0),
            mb(sums.GPU?.held ?? 0),
            Math.round(freemem() / 1e6),
            sums.renderer?.faults ?? 0,
            ...[...workers.values()].map(({ usedMB = 0, buffersMB = 0 }) => usedMB + buffersMB),
          ]);
        } catch {
          // The browser is closing.
        }
        await pause(500);
      }
    })();

    await page.goto(url, { waitUntil: 'commit' });
    const gaps = [];
    let settledMs,
      beats = 0,
      heapPeak = 0,
      lastHeap = 0,
      given = false;
    while (settledMs === undefined && !given && !crashed) {
      const start = at();
      const beat = cdp
        .send('Runtime.evaluate', {
          expression:
            '({ now: performance.now(), heap: performance.memory?.usedJSHeapSize ?? 0, joined: window.freeze?.joined.length ?? 0, settled: Boolean(window.globe?.idle() && window.globe.report().tiles.length && window.globe.settled()) })',
          returnByValue: true,
        })
        .then(({ result }) => result.value)
        .catch(() => undefined);
      let answer = await Promise.race([beat, pause(GAP_MS).then(() => 'late')]);
      const gap = answer === 'late' ? { atMs: start } : undefined;
      if (gap) {
        const before = await processes();
        // Asked once the gap is a long one, so that a short one is not made longer.
        let script;
        const asked = Promise.race([beat, pause(1500)]).then((early) => {
          if (early) return;
          script = false;
          return side.send('Performance.getMetrics').then(
            () => (script = at()),
            () => {},
          );
        });
        const left = options.timeout * 1000 - at();
        answer = await Promise.race([beat, pause(Math.max(1000, left)).then(() => 'never')]);
        gap.ms = at() - start;
        await Promise.race([asked, pause(200)]);
        const after = await processes();
        gap.scriptAnswered =
          script === undefined ? undefined : script !== false && script < start + gap.ms - 200;
        gap.cpuS = Object.fromEntries(
          after.map(({ type, id, cpuTime }) => [
            `${type} ${id}`,
            Math.round((cpuTime - (before.find((b) => b.id === id)?.cpuTime ?? 0)) * 100) / 100,
          ]),
        );
        gap.pageNow = answer?.now;
        gap.joinedAfter = answer?.joined;
        gap.neverEnded = answer === 'never' || undefined;
        gaps.push(gap);
      }
      beats++;
      if (answer?.settled) settledMs = at();
      heapPeak = Math.max(heapPeak, (lastHeap = answer?.heap ?? lastHeap));
      if (at() > options.timeout * 1000) given = true;
      await pause(100);
    }
    const frozen = gaps.at(-1)?.neverEnded;
    const read = (call) =>
      frozen || crashed
        ? undefined
        : Promise.race([page.evaluate(call), pause(30000)]).catch(() => undefined);
    const seen = await read(() => window.freeze);
    const end = await read(() => {
      const { view } = window.globe;
      const gl = view.renderer.getContext();
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const report = window.globe.report();
      return {
        gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown',
        render: { ...view.renderer.info.render },
        memory: { ...view.renderer.info.memory },
        programs: view.renderer.info.programs.length,
        factor: report.factor,
        levels: report.levels,
        store: report.store,
        near: report.tiles
          .filter(({ detailState }) => detailState)
          .map(({ tile, detailState, detailStats, detailParts, detailDoneMs, detailError }) => ({
            ...{ tile, detailState, detailError, detailDoneMs, cache: detailStats?.cache },
            bytes: detailParts?.reduce((sum, { bytes }) => sum + bytes, 0),
          })),
      };
    });
    if (options.picture && !frozen && !crashed) {
      await pause(1500);
      await page.locator('#view').screenshot({ path: beside(`${name}.png`), timeout: 60000 });
    }
    let profile;
    if (options.profile && !frozen && !crashed)
      ({ profile } = await side.send('Profiler.stop').catch(() => ({})));
    if (options.trace && !crashed) await context.browser()?.stopTracing();
    sampling = false;
    await sampler;
    // From the page's clock to the profile's: both are taken where a gap ended.
    const clock =
      profile && (await side.send('Runtime.evaluate', { expression: 'performance.now()' }));
    const zero = clock && profile.endTime - clock.result.value * 1000;
    const inGap = ({ at, ms }, { pageNow, ms: length }) =>
      pageNow !== undefined && at + ms > pageNow - length && at < pageNow;
    result = {
      name,
      settledMs,
      gaveUp: given || undefined,
      crashed: crashed || undefined,
      beats,
      stalls: gaps.filter(({ ms }) => ms >= STALL_MS).length,
      longestGapMs: Math.max(0, ...gaps.map(({ ms }) => ms)),
      gpuRestarts,
      contextLost: seen?.lost,
      gaps: gaps.map((gap) => ({
        ...gap,
        joinedBefore: seen?.joined
          .filter(({ at }) => gap.pageNow !== undefined && at < gap.pageNow - gap.ms)
          .slice(-6),
        inIt: seen?.slow.filter((call) => inGap(call, gap)),
        profile:
          profile && gap.pageNow !== undefined
            ? spentIn(profile, zero + (gap.pageNow - gap.ms) * 1000, zero + gap.pageNow * 1000)
            : undefined,
      })),
      peakMB: {
        ...{ heap: mb(heapPeak), processes: peak, workers: [...heapPeaks.values()] },
        leastFreeOfMachine: freeMB,
      },
      /** ms, the renderer's working set and private memory, the GPU process's, what the
       * machine has free (MB), the renderer's page faults so far, each worker's heap with its buffers (MB). */
      memory: timeline.map((row) => row.join(' ')),
      frames: seen?.frames,
      calls: seen?.calls,
      slow: seen?.slow.sort((a, b) => b.ms - a.ms).slice(0, 40),
      tasks: seen?.tasks.sort((a, b) => b.ms - a.ms).slice(0, 20),
      joined: seen?.joined,
      end,
      errors,
    };
  } finally {
    memory.end();
    // A browser whose page is stuck may not close by itself.
    const closed = await Promise.race([context.close().then(() => true), pause(20000)]).catch(
      () => true,
    );
    if (!closed && process.platform === 'win32')
      execSync(
        `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${basename(folder)}*' -and $_.Name -like 'chrome*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"`,
      );
  }
  return result;
}

const visits = [];
const save = () =>
  writeFileSync(
    out,
    JSON.stringify(
      {
        note: process.env.GLOBE_NOTE,
        options,
        page: url.replace(base, ''),
        startedAt,
        visits,
      },
      null,
      1,
    ),
  );
const startedAt = new Date().toISOString();
for (let run = 1; run <= options.runs; run++) {
  const folder = mkdtempSync(join(tmpdir(), 'globe-freeze-'));
  for (let n = 1; n <= options.visits; n++) {
    if (n > 1 && options.shaders === 'drop')
      for (const cache of ['ShaderCache', 'GrShaderCache', 'Default/GPUCache', 'GraphiteDawnCache'])
        rmSync(join(folder, cache), { recursive: true, force: true });
    const name = `run${run}-visit${n}`;
    let result;
    try {
      result = await visit(folder, name);
    } catch (error) {
      result = { name, failed: String(error).slice(0, 500) };
    }
    visits.push(result);
    save();
    const { settledMs, stalls, longestGapMs, gpuRestarts, frames, failed, errors } = result;
    console.log(
      failed
        ? `${name}: failed: ${failed}`
        : `${name}: settled ${settledMs ?? 'never'} ms, ${stalls} stalls, longest gap ${longestGapMs} ms, longest frame ${Math.round(frames?.longest ?? 0)} ms, GPU process restarts ${gpuRestarts}, ${errors.length} messages`,
    );
  }
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
// Timers of visits that are over are still set.
process.exit();
