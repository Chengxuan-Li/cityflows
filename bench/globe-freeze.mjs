// Prototype (not for main): opens a view of the globe prototype again and again and keeps a heartbeat
// of the page's main thread from outside, to find out when it stops answering and in what.
//   node bench/globe-with-server.mjs node bench/globe-freeze.mjs <out.json> [key=value ...]
//     view=lon|lat|dist|pitch|bearing   Shinjuku without it
//     query=detail=2                    added to the page's address, for example "query=detail=2&block=quarter"
//                                       (in quotes: a bare & ends the command in every shell)
//     runs=6 visits=2                   each run has a new browser profile; the second visit of a run is
//                                       a new browser on the same profile, whose store is then filled
//     shaders=drop                      the profile's shader caches are deleted between the visits
//     timeout=300                       seconds until a visit is given up
//     stay=0                            seconds the page is watched for at least, also once it has settled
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
//     angle=d3d11                       the browser's renderer: d3d11 on Windows, its own choice elsewhere
//     flags=--a,--b                     more flags of the browser
//     picture=1                         saves a picture of every visit beside the JSON
//     to="139.68|35.68;139.70|35.68"    once a tile is drawn the camera moves on to these places, one after
//                                       the other, at the view's distance; the visit settles after the last
//     leg=20                            seconds for each of them
//     edit=0.5|0.6                      once it has settled the building at that place on the picture is
//                                       patched (globe-edit-page.mjs), and it settles again: `edited`
// GLOBE_NOTE in the environment is saved with the results, for example the commit that was measured.
// The exit code is 1 if a visit or its edit failed, one did not settle, crashed or never answered again, a page
// or its console had an error (a warning is only kept), or a tile or near detail was not there at the end.
//
// The heartbeat is an expression the browser is asked to evaluate, the next one 100 ms after the
// answer to the last: the time to its answer is how long the main thread was away. `gaps` are those of
// half a second or more, `stalls` those of 5 s or more. While one is under way the page is asked for
// V8's counters, which it gives between two steps of a script but not from inside a native call
// (`scriptAnswered`), and the processor time of each process of the browser is taken before and after.
// Every answer brings what joined the scene and which calls were slow since the last one, so a page that
// never answers again, or crashes, has told all up to its last answer. What it did in the gap it did not
// come back from is not known: `inIt` of that gap is then 'calls unknown', which is not "no slow call".
//
// A page whose process is gone looks like one that is stuck: when V8 runs out of memory the browser
// tells nobody that the page crashed, and nothing ever answers. So the processes are watched as well,
// (globe-crash.ts) and `crash` says what the browser's own crash report has: the thread, and V8's last
// words. All threads of a page share one V8 heap of 4 GB, that of the page and of its workers together:
// `busiest` is the largest sum of theirs in MB, `held` for them and `used` of it. A worker answers only
// between two stages of its work, so what it takes within one is not seen.
import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, freemem, tmpdir, totalmem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { PageProcess, crashIn, inTime, pause, within } from './globe-crash.ts';
import { makeEdits } from './globe-edit-page.mjs';
import { exitCode, listenTo, problemsIn, untilTried } from './globe-problems.ts';

const GAP_MS = 500;
const STALL_MS = 5000;
const WINDOWS = process.platform === 'win32';

const options = {
  view: '139.70215|35.6802|160|38|20',
  query: 'detail=2',
  runs: 6,
  visits: 2,
  shaders: 'keep',
  timeout: 300,
  stay: 0,
  probe: 1,
  draw: 1,
  profile: 0,
  trace: 0,
  cpu: 1,
  workingset: 0,
  cores: 0,
  angle: WINDOWS ? 'd3d11' : '',
  flags: '',
  picture: 0,
  to: '',
  leg: 20,
  edit: '',
};
const [out, ...args] = process.argv.slice(2);
const given = args.map((arg) => [
  arg.slice(0, Math.max(0, arg.indexOf('='))),
  arg.slice(arg.indexOf('=') + 1),
]);
const unknown = args.filter((_, i) => !Object.hasOwn(options, given[i][0]));
if (!out || unknown.length) {
  if (unknown.length) console.error(`not an option: ${unknown.join(' ')}`);
  console.error('usage: node bench/globe-freeze.mjs <out.json> [key=value ...]');
  console.error(`options: ${Object.keys(options).join(' ')}`);
  process.exit(2);
}
for (const [key, value] of given) options[key] = /^[\d.]+$/.test(value) ? Number(value) : value;
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const [lon, lat, dist = '160', pitch = '38', bearing = '20'] = options.view.split('|');
const url = `${base}/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&${options.query}`;
mkdirSync(dirname(out), { recursive: true });
const beside = (name) => join(dirname(out), `${basename(out, '.json')}-${name}`);
/** The places the camera moves on to. */
const legs = String(options.to)
  .split(';')
  .filter(Boolean)
  .map((place) => place.split('|').map(Number));
const idsOf = (list) => list.map(({ id }) => id);
const mb = (bytes) => Math.round(bytes / 1e5) / 10;
/** The sum of what is known, and nothing (not 0) where nothing is. */
const sumOf = (values) => {
  const known = values.filter((value) => value !== undefined);
  return known.length ? known.reduce((a, b) => a + b, 0) : undefined;
};

/** In the page, before its own scripts: how long the calls that can block take, by name, and each of
 * them that took long; the animation frames; the longest tasks; and what joined the scene. */
function probe([on, draws, legs, seconds]) {
  const SLOW_MS = 30;
  const watch = (window.freeze = {
    calls: {},
    slow: [],
    frames: { n: 0, longest: 0, over100: 0 },
    tasks: [],
    joined: [],
    lost: [],
    moving: legs.length > 0,
  });
  const travel = async ({ tiles, view, centreLonLat }) => {
    const WORLD = 4096 * 2 ** 14;
    const unit = (lon, lat) => {
      const s = Math.sin((lat * Math.PI) / 180);
      return [
        ((lon + 180) / 360) * WORLD,
        (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD,
      ];
    };
    const { distance, pitch, bearing } = view.pose();
    const { lon, lat } = centreLonLat();
    let from = unit(lon, lat);
    for (const leg of legs) {
      const to = unit(...leg);
      const start = performance.now();
      for (let t = 0; t < 1;) {
        t = Math.min(1, (performance.now() - start) / (seconds * 1000));
        const [ux, uy] = [0, 1].map((i) => from[i] + (to[i] - from[i]) * t);
        // Asked for in each frame: the scene's anchor may move under the camera.
        const { x, z } = tiles.toScene(ux, uy);
        view.look(x, z, distance, pitch, bearing);
        await new Promise((done) => requestAnimationFrame(done));
      }
      from = to;
    }
    watch.moving = false;
  };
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
    if (legs.length) {
      const drawn = setInterval(() => {
        if (!tiles.report().tiles.some((tile) => tile.drawn)) return;
        clearInterval(drawn);
        void travel(window.globe);
      }, 100);
    }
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

/** Asked of one PowerShell that stays open: working set, private memory and page faults of processes, how
 * many of those faults waited for the disk, and the pages the machine has read from disk; a bound on the
 * working set or the processors of some; and how a process was started. What cannot be had is missing in
 * the answer, never 0: elsewhere than on Windows, and once the shell is gone, that is all of it. */
function memoryOf() {
  const none = { processes: {} };
  if (!WINDOWS)
    return { of: async () => none, bound: async () => none, who: async () => undefined, end() {} };
  const script = `
$ErrorActionPreference = "SilentlyContinue"
Add-Type -TypeDefinition '
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class GlobeMemory {
  [StructLayout(LayoutKind.Sequential)] public struct Counters { public uint cb; public uint faults;
    public UIntPtr peakWorkingSet, workingSet, a, b, c, d, pagefile, peakPagefile; }
  [DllImport("psapi.dll")] public static extern bool GetProcessMemoryInfo(IntPtr process, out Counters counters, uint size);
  [DllImport("kernel32.dll")] public static extern bool SetProcessWorkingSetSizeEx(IntPtr process, IntPtr least, IntPtr most, uint flags);
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int what, IntPtr to, int size, out int needed);
  // SystemProcessInformation: in the entry of a process HardFaultCount is at 16, its id at 80 (64 bit).
  public static Dictionary<int, uint> HardFaults() {
    if (IntPtr.Size != 8) return null;
    int size = 1 << 20, needed;
    while (true) {
      IntPtr all = Marshal.AllocHGlobal(size);
      try {
        int status = NtQuerySystemInformation(5, all, size, out needed);
        if (status == unchecked((int)0xC0000004)) { size = needed + (1 << 16); continue; }
        if (status != 0) return null;
        var found = new Dictionary<int, uint>();
        for (long at = all.ToInt64(); ; ) {
          IntPtr entry = new IntPtr(at);
          found[(int)Marshal.ReadInt64(entry, 80)] = (uint)Marshal.ReadInt32(entry, 16);
          int next = Marshal.ReadInt32(entry, 0);
          if (next == 0) return found;
          at += next;
        }
      } finally { Marshal.FreeHGlobal(all); }
    }
  }
}'
while ($line = [Console]::In.ReadLine()) {
  $most, $cores, $pids = $line -split " "
  if ($most -eq "who") {
    $w = Get-CimInstance Win32_Process -Filter "ProcessId=$pids" -OperationTimeoutSec 5
    $at = if ($w) { ([DateTimeOffset]$w.CreationDate).ToUnixTimeMilliseconds() }
    [Console]::Out.WriteLine("$at $($w.CommandLine)" -replace "[\\r\\n]", " ")
    continue
  }
  $hard = $null
  $hard = [GlobeMemory]::HardFaults()
  $r = foreach ($p in Get-Process -Id ($pids -split ",")) {
    # A hard bound: QUOTA_LIMITS_HARDWS_MAX_ENABLE, QUOTA_LIMITS_HARDWS_MIN_DISABLE.
    if ($most -ne "0") { [void][GlobeMemory]::SetProcessWorkingSetSizeEx($p.Handle, [IntPtr]1MB, [IntPtr]([long]$most * 1000000), 6) }
    if ($cores -ne "0") { $p.ProcessorAffinity = [IntPtr][long]$cores }
    $faults = $null
    $c = New-Object GlobeMemory+Counters
    if ([GlobeMemory]::GetProcessMemoryInfo($p.Handle, [ref]$c, 80)) { $faults = $c.faults }
    "$($p.Id):$($p.WorkingSet64):$($p.PrivateMemorySize64):$($faults):$(if ($hard) { $hard[$p.Id] })"
  }
  # The counter behind "Memory, Pages Input/sec", as a sum. Its name here is the same in every language.
  $m = $null
  $m = Get-CimInstance Win32_PerfRawData_PerfOS_Memory -Property PagesInputPersec -OperationTimeoutSec 2
  [Console]::Out.WriteLine("$(@($r) -join ",") $($m.PagesInputPersec)")
}`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const shell = spawn('powershell', ['-NoProfile', '-EncodedCommand', encoded], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const waiting = [];
  let gone = false;
  const over = () => {
    gone = true;
    for (const done of waiting.splice(0)) done('');
  };
  shell.on('error', over);
  shell.on('close', over);
  shell.stdin.on('error', over);
  createInterface({ input: shell.stdout }).on('line', (line) => waiting.shift()?.(line));
  const ask = (line) =>
    new Promise((done) => {
      if (gone) return done('');
      waiting.push(done);
      shell.stdin.write(`${line}\n`);
    });
  const numberOf = (text) => (text ? Number(text) : undefined);
  const askAll = async (most, processors, pids) => {
    const [list = '', pagesIn] = (await ask(`${most} ${processors} ${pids.join(',')}`)).split(' ');
    const entries = list.split(',').filter(Boolean);
    return {
      pagesIn: numberOf(pagesIn),
      processes: Object.fromEntries(
        entries.map((entry) => {
          const [pid, workingSet, held, faults, hardFaults] = entry.split(':').map(numberOf);
          return [pid, { workingSet, held, faults, hardFaults }];
        }),
      ),
    };
  };
  return {
    of: (pids) => askAll(0, 0, pids),
    bound: askAll,
    /** When a process was started and with which switches, without the values that may be paths. */
    who: async (pid) => {
      const [startedAt, ...command] = (await ask(`who 0 ${pid}`)).split(' ');
      if (!startedAt) return undefined;
      const switches = command.join(' ').match(/--[\w-]+(=[^\s"]+)?/g) ?? [];
      return {
        startedAt: Number(startedAt),
        switches: switches.map((text) =>
          /^--(type|use-gl|use-angle|utility-sub-type|gpu-[\w-]*kind)=/.test(text)
            ? text
            : text.split('=')[0],
        ),
      };
    },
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

/** The JS heaps of the page and of its workers, asked through a session of the page. A worker answers between two
 * stages of its work. */
async function workersOf(side) {
  const workers = new Map();
  const peaks = new Map();
  let page;
  const heapOf = (used) => ({
    usedMB: mb(used.usedSize),
    totalMB: mb(used.totalSize),
    buffersMB: mb(used.backingStorageSize ?? 0),
  });
  const written = ({ usedMB, totalMB, buffersMB } = {}) =>
    usedMB === undefined ? undefined : `${usedMB}/${totalMB}/${buffersMB}`;
  side.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (targetInfo.type === 'worker') workers.set(sessionId, {});
  });
  side.on('Target.detachedFromTarget', ({ sessionId }) => workers.delete(sessionId));
  side.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
    const { result: used } = JSON.parse(message);
    if (used?.usedSize === undefined || !workers.has(sessionId)) return;
    const now = heapOf(used);
    workers.set(sessionId, now);
    const peak = peaks.get(sessionId) ?? { usedMB: 0, totalMB: 0, buffersMB: 0 };
    for (const key of Object.keys(now)) peak[key] = Math.max(peak[key], now[key]);
    peaks.set(sessionId, peak);
  });
  await side.send('Target.setAutoAttach', {
    ...{ autoAttach: true, waitForDebuggerOnStart: false, flatten: false },
  });
  let asks = 0;
  return {
    peaks: () => [...peaks.values()],
    /** The page's heap, then each worker's. */
    now: () => [page, ...workers.values()].map(written),
    ask: () => {
      side
        .send('Runtime.getHeapUsage')
        .then((used) => (page = heapOf(used)))
        .catch(() => {});
      for (const sessionId of workers.keys())
        side
          .send('Target.sendMessageToTarget', {
            sessionId,
            message: JSON.stringify({ id: ++asks, method: 'Runtime.getHeapUsage' }),
          })
          .catch(() => {});
    },
  };
}

/** The columns of the timeline: MB, but for the time and the faults. The faults of the page's process so
 * far, and those of them that waited for the disk; what the whole machine has read from disk for faults
 * since the visit began, whoever asked. After these the page and each of its workers: JS heap used,
 * JS heap held for it, and its buffers, which are outside that heap. */
const COLUMNS = [
  ...['ms', 'rendererWorkingSet', 'rendererPrivate', 'gpuPrivate', 'machineFree'],
  ...['rendererFaults', 'rendererHardFaults', 'machinePagesInMB', 'pageHeap'],
];
const [HARD, PAGES_IN] = [
  COLUMNS.indexOf('rendererHardFaults'),
  COLUMNS.indexOf('machinePagesInMB'),
];

/** Every half second the memory of the browser's processes, until `end`. */
function sample({ at, started, processes, memory, workers, pulse, lost }) {
  const seen = {
    timeline: [],
    peak: {},
    freeMB: Infinity,
    gpuRestarts: 0,
    gpuProcesses: [],
    errors: {},
  };
  const known = new Set();
  const hardFaults = new Map();
  const page = new PageProcess();
  let gpu,
    firstPagesIn,
    sampling = true;
  const meet = async (fresh) => {
    for (const { id } of fresh) known.add(id);
    for (const { id } of fresh.filter(({ type }) => type === 'GPU')) {
      const seenMs = at();
      const who = await memory.who(id);
      seen.gpuProcesses.push({
        ...{ id, seenMs, startedMs: who && who.startedAt - started, switches: who?.switches },
      });
    }
    const { workingset, cores } = options;
    const pages = fresh.filter(({ type }) => type === 'renderer');
    if (workingset && pages.length) await memory.bound(workingset, 0, idsOf(pages));
    const last = (2 ** cores - 1) * 2 ** (availableParallelism() - cores);
    if (cores && fresh.length) await memory.bound(0, last, idsOf(fresh));
  };
  const once = async () => {
    // Taken before the list: a process that this answer came from is in it, or is gone since.
    const { answeredMs } = pulse;
    const list = await processes();
    if (!list) throw new Error('the browser does not tell its processes');
    // Two minutes after its start the browser runs a second GPU process for a moment (`gpuProcesses`):
    // that is no restart. The first one gone is.
    const gpus = idsOf(list.filter(({ type }) => type === 'GPU'));
    if (gpu !== undefined && gpus.length && !gpus.includes(gpu)) seen.gpuRestarts++;
    if (!gpus.includes(gpu)) gpu = gpus[0] ?? gpu;
    await meet(list.filter(({ id }) => !known.has(id)));
    const { processes: held, pagesIn } = await memory.of(idsOf(list));
    firstPagesIn ??= pagesIn;
    const pages = idsOf(list.filter(({ type }) => type === 'renderer'));
    const sized = pages.map((id) => ({ id, weight: held[id]?.workingSet ?? 0 }));
    if (page.see(at(), sized, answeredMs)) lost();
    const free = mb(freemem());
    seen.freeMB = Math.min(seen.freeMB, free);
    workers.ask();
    const sum = (type, key) =>
      sumOf(list.filter((entry) => entry.type === type).map(({ id }) => held[id]?.[key]));
    for (const type of new Set(list.map((entry) => entry.type)))
      for (const [name, key] of [
        ['workingSetMB', 'workingSet'],
        ['privateMB', 'held'],
      ]) {
        const bytes = sum(type, key);
        if (bytes === undefined) continue;
        const peak = (seen.peak[type] ??= {});
        peak[name] = Math.max(peak[name] ?? 0, mb(bytes));
      }
    // By process, so that one which ends does not take its faults out of the sum.
    for (const { type, id } of list)
      if (type === 'renderer' && held[id]?.hardFaults !== undefined)
        hardFaults.set(id, held[id].hardFaults);
    const inMB = (bytes) => bytes && mb(bytes);
    seen.timeline.push([
      at(),
      inMB(sum('renderer', 'workingSet')),
      inMB(sum('renderer', 'held')),
      inMB(sum('GPU', 'held')),
      free,
      sum('renderer', 'faults'),
      sumOf([...hardFaults.values()]),
      pagesIn === undefined ? undefined : mb((pagesIn - firstPagesIn) * 4096),
      ...workers.now(),
    ]);
  };
  const running = (async () => {
    while (sampling) {
      await once().catch((error) => {
        const text = String(error).slice(0, 200);
        seen.errors[text] = (seen.errors[text] ?? 0) + 1;
      });
      await pause(500);
    }
  })();
  return {
    seen,
    end: () => {
      sampling = false;
      return within(10000, running);
    },
  };
}

/** Asks the page again and again until it has settled (and `stay` is over), is given up, or is gone. */
async function heartbeat({ at, cdp, side, processes, gone, pulse, edit }) {
  const kept = { joined: [], slow: [], lost: [] };
  const gaps = [];
  let beats = 0,
    heapPeak = 0,
    ended,
    settledMs,
    edited,
    // The least that an answer's time here was ahead of the page's clock: where that clock began.
    zero = Infinity;
  while (!ended && at() < options.timeout * 1000) {
    if (edited?.failed) break;
    if (settledMs !== undefined && at() >= options.stay * 1000 && (!edit || edited?.ms)) break;
    const start = at();
    const beat = cdp
      .send('Runtime.evaluate', {
        expression: `(({ freeze, globe }) => ({ now: performance.now(), heap: performance.memory?.usedJSHeapSize ?? 0, joined: freeze?.joined.slice(${kept.joined.length}) ?? [], slow: freeze?.slow.slice(${kept.slow.length}) ?? [], lost: freeze?.lost ?? [], settled: Boolean(!freeze?.moving && globe?.idle() && globe.report().tiles.length && globe.settled()) }))(window)`,
        returnByValue: true,
      })
      // The time is taken here, where the answer comes in, not after what is asked of others meanwhile.
      .then(({ result }) => ({ ...result.value, answeredMs: at() }))
      .catch(() => new Promise(() => {}));
    const answered = Promise.race([beat, gone]);
    let answer = await Promise.race([answered, pause(GAP_MS).then(() => 'late')]);
    const gap = answer === 'late' ? { atMs: start } : undefined;
    if (gap) {
      const before = await processes();
      // Asked once the gap is a long one, so that a short one is not made longer.
      let script;
      const asked = Promise.race([answered, pause(1500)]).then((early) => {
        if (early) return;
        script = false;
        return side.send('Performance.getMetrics').then(
          () => (script = at()),
          () => {},
        );
      });
      const left = Math.max(1000, options.timeout * 1000 - at());
      answer = await Promise.race([answered, pause(left).then(() => 'never')]);
      const until = answer.answeredMs ?? at();
      gap.ms = until - start;
      await Promise.race([asked, pause(200)]);
      const after = await processes();
      if (script !== undefined) gap.scriptAnswered = script !== false && script < until - 200;
      if (before && after)
        gap.cpuS = Object.fromEntries(
          after.map(({ type, id, cpuTime }) => [
            `${type} ${id}`,
            Math.round((cpuTime - (before.find((b) => b.id === id)?.cpuTime ?? 0)) * 100) / 100,
          ]),
        );
      gap.pageNow = answer.now;
      gap.neverEnded = answer === 'never' || undefined;
      gap.crashed = answer === 'gone' || undefined;
      gaps.push(gap);
    }
    if (typeof answer === 'string') ended = answer;
    else {
      beats++;
      pulse.answeredMs = answer.answeredMs;
      const { now, heap = 0, joined = [], slow = [], lost, settled, answeredMs } = answer;
      if (now !== undefined) zero = Math.min(zero, answeredMs - now);
      kept.joined.push(...joined);
      kept.slow.push(...slow);
      kept.lost = lost ?? kept.lost;
      heapPeak = Math.max(heapPeak, heap);
      if (edited) {
        // Settled twice running: the first answer can be from before the edit has reached the queue.
        if (settled && edited.since) edited.ms = edited.since - edited.atMs;
        edited.since = settled ? (edited.since ?? answeredMs) : undefined;
      } else if (settled && edit) {
        edited = { atMs: at() };
        edited.failed = await Promise.race([edit(), gone, pause(60000).then(() => 'no answer')]);
      }
      if (settled) settledMs ??= answeredMs;
      await pause(100);
    }
  }
  return { kept, gaps, beats, heapPeak, settledMs, edited, zero, frozen: ended === 'never' };
}

/** What is known of a gap once the visit is over. */
function told(gap, { kept, zero }, { timeline }, spent) {
  const { atMs, ms, pageNow } = gap;
  const known = pageNow !== undefined;
  // What of the time went by after the page had answered: the browser or the bench was late, not the page.
  const lagMs = known
    ? Math.min(ms, Math.max(0, Math.round(atMs + ms - pageNow - zero)))
    : undefined;
  const awayMs = ms - (lagMs ?? 0);
  // The gap in the page's clock.
  const from = known ? pageNow - awayMs : atMs - zero;
  const first = timeline.findLast(([at]) => at <= atMs) ?? timeline[0];
  const last = timeline.find(([at]) => at >= atMs + ms) ?? timeline.at(-1);
  const grown = (column) =>
    first?.[column] === undefined || last?.[column] === undefined
      ? undefined
      : Math.round(last[column] - first[column]);
  return {
    ...gap,
    lagMs,
    awayMs,
    /** Between the samples of the memory round the gap, which are `overMs` apart. */
    disk: {
      rendererHardFaults: grown(HARD),
      machinePagesInMB: grown(PAGES_IN),
      overMs: grown(0),
    },
    joinedBefore: kept.joined.filter(({ at }) => at < from).slice(-6),
    inIt: known
      ? kept.slow.filter(({ at, ms }) => at + ms > from && at < pageNow)
      : 'calls unknown',
    profile: known ? spent?.(from, pageNow) : undefined,
  };
}

/** The largest sum of the page's JS heap and its workers', in MB, by what is held for them and by what is
 * used; and each heap, `used/held/buffers`, when most was held: the page's first. */
function busiestOf(timeline) {
  const rows = timeline.map(([ms, ...rest]) => {
    const heaps = rest.slice(COLUMNS.indexOf('pageHeap') - 1).filter(Boolean);
    const sum = (i) => Math.round(sumOf(heaps.map((heap) => Number(heap.split('/')[i]))) ?? 0);
    return { ms, used: sum(0), held: sum(1), heaps };
  });
  const most = rows.toSorted((a, b) => b.held - a.held)[0];
  return most && { ...most, used: Math.max(...rows.map(({ used }) => used)) };
}

/** Closes the browser; one whose page is stuck may not close by itself, and is then ended. */
async function close(context, folder) {
  const closed = await Promise.race([
    context.close().then(
      () => true,
      () => true,
    ),
    pause(20000),
  ]);
  if (closed) return undefined;
  const name = basename(folder);
  const command = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${name}*' -and $_.Name -like 'chrome*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`;
  try {
    if (WINDOWS)
      execFileSync('powershell', ['-NoProfile', '-Command', command], { timeout: 60000 });
    else execFileSync('pkill', ['-f', name], { timeout: 60000 });
    return 'ended by the bench';
  } catch (error) {
    return `may still run: ${String(error).slice(0, 200)}`;
  }
}

/** What the page says of itself at the end of a visit. */
function reportOf() {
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
    /** On the page's clock: the tile under the camera drawn, and all tiles complete. */
    firstViewMs: report.epochMs + report.firstViewCentreMs,
    completeMs: report.epochMs + report.completeAllMs,
    levels: report.levels,
    store: report.store,
    near: report.tiles
      .filter(({ detailState }) => detailState)
      .map(({ tile, detailState, detailStats, detailParts, detailDoneMs, detailError }) => ({
        ...{ tile, detailState, detailError, detailDoneMs, cache: detailStats?.cache },
        bytes: detailParts?.reduce((sum, { bytes }) => sum + bytes, 0),
      })),
    /** What of the view is to be there, for `problemsIn`. */
    asked: {
      tiles: report.tiles.map(({ tile, state, error, short, level }) => {
        return { tile, state, error, short, level };
      }),
      near: report.near,
    },
  };
}

async function visit(folder, name) {
  const context = await chromium.launchPersistentContext(folder, {
    channel: 'chromium',
    viewport: { width: 1600, height: 900 },
    args: [
      ...(options.angle ? [`--use-angle=${options.angle}`] : []),
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--enable-precise-memory-info',
      ...options.flags.split(',').filter(Boolean),
    ],
  });
  const memory = memoryOf();
  const errors = [],
    problems = [];
  let result, failed;
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    let crashed = false;
    let lost;
    const gone = new Promise((done) => {
      const over = (lost = () => {
        crashed = true;
        done('gone');
      });
      page.on('crash', over);
      page.on('close', over);
    });
    page.on('pageerror', (error) => errors.push(`page: ${String(error).slice(0, 300)}`));
    page.on('console', (message) => {
      if (['error', 'warning'].includes(message.type()))
        errors.push(
          `${message.type()}: ${message.text().slice(0, 300)} (${message.location().url.replace(base, '').slice(0, 200)})`,
        );
    });
    listenTo(page, problems);
    await page.addInitScript(probe, [
      ...[Boolean(options.probe), Boolean(options.draw)],
      ...[legs, options.leg],
    ]);
    const cdp = await context.newCDPSession(page);
    // A session of its own: its answers do not wait behind the heartbeat's.
    const side = await context.newCDPSession(page);
    const session = context.browser()?.newBrowserCDPSession();
    const whole = session && (await inTime(30000, session, "the browser's session"));
    await side.send('Performance.enable');
    if (options.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: options.cpu });
    const workers = await workersOf(side);
    const processes = async () =>
      (await within(10000, whole?.send('SystemInfo.getProcessInfo')))?.processInfo;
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

    const started = Date.now();
    const at = () => Date.now() - started;
    /** What the heartbeat tells the sampler: when the page answered last. */
    const pulse = { answeredMs: undefined };
    const sampler = sample({ at, started, processes, memory, workers, pulse, lost });
    await page.goto(url, { waitUntil: 'commit' });
    const [x, y] = String(options.edit).split('|').map(Number);
    const roof = { height: 60, roofShape: 'pyramidal', roofColour: '#2255cc' };
    const edit = () =>
      page.evaluate(makeEdits, [[{ patches: [{ at: [x, y], set: roof }] }], 0]).then(
        () => undefined,
        (error) => String(error).slice(0, 300),
      );
    const beating = await heartbeat({
      ...{ at, cdp, side, processes, gone, pulse },
      edit: options.edit && edit,
    });
    const { kept, gaps, beats, heapPeak, settledMs, frozen } = beating;
    const answers = !frozen && !crashed;

    const seen = answers
      ? await within(
          30000,
          page.evaluate(() => window.freeze),
        )
      : undefined;
    // Not one that never settled: that is told as it is.
    if (answers && settledMs !== undefined)
      problems.push(...((await within(60000, untilTried(page))) ?? ['no answer at the end']));
    const end = answers ? await within(30000, page.evaluate(reportOf)) : undefined;
    if (options.picture && answers) {
      await pause(1500);
      await page
        .locator('#view')
        .screenshot({ path: beside(`${name}.png`), timeout: 60000 })
        .catch((error) => errors.push(`bench: no picture: ${String(error).slice(0, 200)}`));
    }
    let spent;
    if (options.profile && answers) {
      const profile = (await within(60000, side.send('Profiler.stop')))?.profile;
      // From the page's clock to the profile's: both are taken here.
      const now = await within(
        5000,
        side.send('Runtime.evaluate', { expression: 'performance.now()' }),
      );
      const zero = profile && now && profile.endTime - now.result.value * 1000;
      if (zero) spent = (from, to) => spentIn(profile, zero + from * 1000, zero + to * 1000);
    }
    if (options.trace && !crashed) await within(120000, context.browser()?.stopTracing());
    await sampler.end();

    const { timeline, peak, freeMB, gpuRestarts, gpuProcesses } = sampler.seen;
    const toldGaps = gaps.map((gap) => told(gap, beating, sampler.seen, spent));
    result = {
      name,
      settledMs,
      edited: beating.edited && {
        ...beating.edited,
        heaps: busiestOf(timeline.filter(([ms]) => ms >= beating.edited.atMs)),
        change: answers ? await page.evaluate(() => window.globe.tiles.lastChange) : undefined,
      },
      gaveUp: (settledMs === undefined && !crashed) || undefined,
      frozen: frozen || undefined,
      crashed: crashed || undefined,
      crash: answers ? undefined : crashIn(folder, started),
      beats,
      stalls: toldGaps.filter(({ awayMs }) => awayMs >= STALL_MS).length,
      longestGapMs: Math.max(0, ...toldGaps.map(({ awayMs }) => awayMs)),
      gpuRestarts,
      gpuProcesses,
      contextLost: kept.lost,
      gaps: toldGaps,
      peakMB: {
        ...{ heap: mb(heapPeak), processes: peak, workers: workers.peaks() },
        leastFreeOfMachine: Number.isFinite(freeMB) ? freeMB : undefined,
      },
      busiest: busiestOf(timeline),
      /** `-` where a value could not be had. */
      memory: {
        columns: [...COLUMNS, 'workers...'].join(' '),
        rows: timeline.map((row) => Array.from(row, (value) => value ?? '-').join(' ')),
      },
      samplerErrors: sampler.seen.errors,
      frames: seen?.frames,
      calls: seen?.calls,
      slow: kept.slow.toSorted((a, b) => b.ms - a.ms).slice(0, 40),
      tasks: seen?.tasks.sort((a, b) => b.ms - a.ms).slice(0, 20),
      joined: kept.joined,
      /** On the page's clock: the last part of the near detail joined. */
      nearMs: kept.joined.findLast(({ step }) => step === 'join')?.at,
      end,
      errors,
      /** Of these and of the view at the end, what must not be. */
      problems: [...new Set([...problems, ...(end ? problemsIn(end.asked) : [])])],
    };
    delete end?.asked;
  } catch (error) {
    failed = String(error).slice(0, 500);
  } finally {
    memory.end();
  }
  const browser = await close(context, folder);
  return { ...(result ?? { name, failed, errors }), browser };
}

const visits = [];
const machine = { processors: availableParallelism(), memoryMB: Math.round(totalmem() / 1e6) };
const startedAt = new Date().toISOString();
const save = () =>
  writeFileSync(
    out,
    JSON.stringify(
      {
        note: process.env.GLOBE_NOTE,
        options,
        page: url.replace(base, ''),
        machine,
        startedAt,
        visits,
      },
      null,
      1,
    ),
  );
for (let run = 1; run <= options.runs; run++) {
  const folder = mkdtempSync(join(tmpdir(), 'globe-freeze-'));
  for (let n = 1; n <= options.visits; n++) {
    if (n > 1 && options.shaders === 'drop')
      for (const cache of ['ShaderCache', 'GrShaderCache', 'Default/GPUCache', 'GraphiteDawnCache'])
        rmSync(join(folder, cache), { recursive: true, force: true });
    const name = `run${run}-visit${n}`;
    const result = await visit(folder, name).catch((error) => ({
      ...{ name, failed: String(error).slice(0, 500) },
    }));
    visits.push(result);
    save();
    const { settledMs, stalls, longestGapMs, failed, frozen, crashed, errors, busiest, edited } =
      result;
    const how = frozen ? 'frozen to the end, ' : crashed ? 'crashed, ' : '';
    const near = result.end?.near.map(
      ({ tile, detailState, detailError }) =>
        `${tile} ${detailState}${detailState === 'done' && detailError ? `, lacks ${detailError}` : ''}`,
    );
    console.log(
      failed
        ? `${name}: failed: ${failed}`
        : `${name}: ${how}settled ${settledMs ?? 'never'} ms, ${stalls} stalls, longest gap ${longestGapMs} ms, heaps ${busiest?.held} MB held and ${busiest?.used} used at most${edited ? `, edited: ${edited.failed ?? `settled after ${edited.ms} ms, heaps ${edited.heaps?.held} MB held`}` : ''}, near detail ${near?.join(', ') || 'unknown'}, ${errors.length} messages`,
    );
  }
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch (error) {
    console.error(`the profile of run ${run} is left behind: ${error.code}`);
  }
}
/** What of a visit is not as it must be. */
const wrongIn = ({ name, failed, edited, settledMs, frozen, crashed, problems = [] }) =>
  [
    ...(failed ? [`failed: ${failed}`] : []),
    ...(edited?.failed ? [`its edit failed: ${edited.failed}`] : []),
    ...(crashed ? ['crashed'] : frozen ? ['frozen to the end'] : []),
    ...(settledMs === undefined && !failed ? ['did not settle'] : []),
    ...(edited && !edited.failed && edited.ms === undefined && !crashed && !frozen
      ? ['did not settle after its edit']
      : []),
    ...problems,
  ].map((problem) => `${name}: ${problem}`);
// At once: timers of visits that are over are still set.
process.exit(exitCode(visits.flatMap(wrongIn)));
