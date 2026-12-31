import type { LonLat } from '../geo/projection';
import type { VehicleLabelKind } from '../render/vehicle-describe';
import { VehicleLabelChips } from '../ui/vehicle-labels';
import type { Vec2 } from '../geo/vec2';
import { cellMapColours, colourCells, punctualityColours } from '../render/debug-geometry';
import {
  DEMO_CUTOFF_M,
  activateCells,
  cellsInNearZone,
  demoBounds,
  tourFor,
  tourPose,
  type DemoCameraPose,
} from '../render/demo-camera';
import type { VisualSettings } from '../render/lighting';
import { punctualityBand } from '../sim/debug-snapshot';
import { blockOfTile, DAY_HEAD_PATH } from './day';
import { createDayClock, type CarWindow, type DayStep } from './day-clock';
import { createTiledDemoCamera, type TiledDemoCamera } from './demo';
import {
  cellDetail,
  mapTile,
  placePuppets,
  pointOnLine,
  type CellDetail,
  type MapTile,
} from './detail';
import { readTiled } from './format';
import type { CoreLayoutMessage, SnapshotMessage, ToPage, ToWorker } from './protocol';
import { openA2Source } from './extensions';
import { createTileDecoder } from './tile-decoder';
import { createLoader, tilesInView, type Bounds, type Grid } from './tiles';
import { createView3d, type View3d, type View3dStats } from './view3d';
import type { FollowTarget } from '../render/follow';
import type { BuildingPick } from './building-pick';

/**
 * Tiled region, phase B: the tiled page's 2D view on a canvas. The traffic runs in its worker
 * (`worker.ts`), which loads the core itself; this side loads the manifest, the map tiles of the
 * view (nearest first, a few at a time, least recently used dropped past a cap) and the detail
 * packages of the cells the demo camera activates, and draws the roads by cell, the records as
 * dots by punctuality where their road is loaded, the activated cells' lanes and puppets, and the
 * demo camera. Nothing drawn or loaded here goes back to the worker. Phase C2: the same, in 3D
 * (`view3d.ts`) on a second canvas while the mode is 3D; the map tiles then cover the ground round
 * the 3D camera's target, and the demo camera's handles are placed through the 3D camera.
 *
 * In the app's interface (app.tsx, `demo: false`) there is no demo camera: the owner's own 3D
 * camera activates the cells round what it looks at (the demo camera's rule, its near zone and
 * cut-off), the 3D view takes the viewer's Look settings (`setVisual`), and the 2D view draws the
 * roads in one grey without the cells' colours and names.
 */

export type ViewMode = '2d' | '3d';

interface Manifest {
  place: string;
  tileM: number;
  origin: { x: number; y: number };
  grid: { cols: number; rows: number };
  bbox: [number, number, number, number];
  counts: { roads: number; cells: number; trips: number };
  files: Record<string, { bytes: number; raw: number }>;
  /** TASK-734: a day with parts by block (day.ts), read from its head. */
  day?: { parts?: { blockTiles: number } };
}

/** Map tiles kept at most (the view's own are always kept), cell packages kept at most, and the
 * requests in flight at once. */
const MAP_CAP = 48;
const CELL_CAP = 24;
const MAP_IN_FLIGHT = 4;
const CELL_IN_FLIGHT = 3;
/** The owner's view does not follow the demo camera out below this (as the cells map). */
const FOLLOW_MIN_SCALE = 0.35;
const MIN_SCALE = 0.02;
const MAX_SCALE = 40;
const CORRIDOR = '#c4c6c8';
const BACKGROUND = '#f2f0eb';
const ACTIVATED = '#c2185b';
const CAMERA = '#1f4e9c';
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
/** The 3D view's camera's vertical field of view (view3d.ts), degrees. */
const FOV_3D_DEG = 45;
const BANDS = [...punctualityColours.map(hex), '#8e8e93'];

export interface TiledStats {
  /** The car run's time (the latest snapshot's), null before the first. */
  timeS: number | null;
  /** The traffic's first and last time (the core's window), once the core is in. */
  startS: number | null;
  endS: number | null;
  /** TASK-577: the day clock (day-clock.ts), seconds since midnight, and whether the cars show
   * (the clock is inside the car run's window). */
  dayTimeS: number;
  cars: boolean;
  /** The car run is being moved to the day clock's time (a seek; the clock holds). */
  seeking: boolean;
  /** The run controls' state: the day clock's play and speed. */
  playing: boolean;
  speed: number;
  trips: number;
  departed: number;
  onRoad: number;
  done: number;
  activated: number[];
  puppets: number;
  dotsDrawn: number;
  camera: DemoCameraPose | null;
  aboveCutoff: boolean;
  touring: boolean;
  following: boolean;
  core: { bytes: number; fetchMs: number; decodeMs: number } | null;
  warmUpMs: number | null;
  /** The map tiles (`wanted`: those the view asks for, `wantedIn`: of them, loaded or failed;
   * TASK-732). */
  map: {
    loaded: number;
    bytes: number;
    requested: number;
    inFlight: number;
    total: number;
    wanted: number;
    wantedIn: number;
  };
  cells: { loaded: number; bytes: number; requested: number; inFlight: number };
  heapMB: number | null;
  view: { centre: Vec2; zoom: number };
  mode: ViewMode;
  view3d: View3dStats | null;
  error: string | null;
  /** Whether the tiles carry traffic (null until known). */
  traffic: boolean | null;
  /** TASK-587: a day's traffic (day.ts): its slice length, the slices decoded in the worker and
   * their size, and the slice files read and their bytes; null for a run of a window. */
  day: {
    sliceS: number;
    loaded: number[];
    decodedMB: number;
    fetched: number;
    bytes: number;
    /** TASK-734: the parts of the time's slice read, and the parts' files read and their bytes. */
    parts: number;
    partFiles: number;
    partBytes: number;
  } | null;
}

export function createTiledView(
  canvas: HTMLCanvasElement,
  canvas3d: HTMLCanvasElement,
  base: string,
  atS: number,
  initialMode: ViewMode,
  options: {
    demo: boolean;
    dayS?: number;
    vehicleLabels?: HTMLElement;
    /** TASK-710: a click on the 3D view: the vehicle under it, or null. */
    onPick?: (target: FollowTarget | null) => void;
    /** TASK-712: a click on the 3D view with no vehicle under it: the building there and its
     * facts, or null (a click on the ground). */
    onBuilding?: (picked: BuildingPick | null) => void;
  } = { demo: true },
) {
  // TASK-711: the vehicle labels' chips over the 3D view, of the kinds the viewer shows.
  const vehicleChips = options.vehicleLabels && new VehicleLabelChips(options.vehicleLabels);
  let vehicleKinds: ReadonlySet<VehicleLabelKind> = new Set();
  const ctx = canvas.getContext('2d')!;
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const post = (message: ToWorker) => worker.postMessage(message);

  let manifest: Manifest | null = null;
  let grid: Grid | null = null;
  let exists = new Set<string>();
  let layout: CoreLayoutMessage | null = null;
  let hulls: Vec2[][] = [];
  let centres: Vec2[] = [];
  let colours: string[] = [];
  let demo: TiledDemoCamera | null = null;
  let snapshot: SnapshotMessage | null = null;
  let firstSnapshotS: number | null = null;
  let warmUpMs: number | null = null;
  let error: string | null = null;
  let marked = false;
  let opened = false;
  let puppetCount = 0;
  let dotsDrawn = 0;
  const hashes = new Map<number, (hash: number) => void>();
  /** TASK-587: the day's slice files being read, and those read and their bytes. */
  const slicesReading = new Set<number>();
  const sliceFiles = { fetched: 0, bytes: 0, partFiles: 0, partBytes: 0 };
  /** TASK-734: a day's parts by block: the blocks' size in map tiles (null: none), the map tiles
   * the view last wanted and the blocks of them last told the worker. */
  let blockTiles: number | null = null;
  let wantedTiles: string[] = [];
  let toldBlocks = '';
  const viewBlocks = () => [...new Set(wantedTiles.map((t) => blockOfTile(t, blockTiles!)))];
  function tellBlocks() {
    if (blockTiles === null || !layout) return;
    const blocks = viewBlocks();
    if (blocks.join() === toldBlocks) return;
    toldBlocks = blocks.join();
    post({ type: 'view', blocks });
  }
  /** A file of the traffic's read for the worker and handed over (moved, not copied). */
  const fileOf = (gz: Uint8Array) =>
    (gz.byteOffset === 0 && gz.byteLength === gz.buffer.byteLength
      ? gz.buffer
      : gz.slice().buffer) as ArrayBuffer;
  let nextHash = 1;
  const pauseWaits: { timeS: number; resolve: () => void }[] = [];
  let mode: ViewMode = '2d';
  let view3d: View3d | null = null;
  /** Without the demo camera: the cells the owner's 3D camera activates, and when each was last
   * in its near zone. */
  let ownerActivated: number[] = [];
  const ownerLastIn = new Map<number, number>();
  let visual: VisualSettings | null = null;
  let origin: LonLat | undefined;

  // TASK-577: the day clock (day-clock.ts). It starts at `dayS` (`&day`), else at the cars' start;
  // the run controls drive it, and it plays, pauses and moves the car run.
  const dayS = options.dayS ?? atS;
  const clock = createDayClock(dayS, performance.now());
  let snapshotMs = 0;
  /** What the worker was last told: playing (as it starts) or paused. */
  let carPlaying = true;
  let day: DayStep = { timeS: dayS, cars: false, carPlaying: true, seek: null };
  const carWindow = (): CarWindow | null => layout && { startS: layout.startS, endS: layout.endS };
  function syncDay(now: number) {
    const car = snapshot && {
      timeS: snapshot.timeS,
      playing: snapshot.playing,
      speed: snapshot.speed,
      ageMs: now - snapshotMs,
      seek: snapshot.seek,
    };
    day = clock.step(now, carWindow(), car, traffic);
    if (day.seek) post({ type: 'seek', ...day.seek });
    if (snapshot && day.carPlaying !== carPlaying) {
      carPlaying = day.carPlaying;
      post({ type: carPlaying ? 'play' : 'pause' });
    }
  }
  /** The run controls: play, pause and the speed move the day clock (which moves the car run);
   * Restart takes it back to its start. */
  function send(message: ToWorker) {
    const now = performance.now();
    if (message.type === 'play') clock.play(now);
    else if (message.type === 'pause') clock.pause(now, carWindow());
    else if (message.type === 'restart') clock.set(dayS, now);
    else {
      if (message.type === 'speed') clock.setSpeed(message.speed, now, carWindow());
      post(message);
    }
    syncDay(now);
  }

  /** The owner's view: the world point at the canvas's middle and the scale, px a metre. */
  const view = { cx: 0, cy: 0, scale: 0.35 };
  let viewChangedMs = 0;
  let glide: { fromX: number; fromY: number; fromZoom: number; startMs: number } | null = null;

  /** Where each road's line is: the loaded map tile holding it and its line there. */
  let roadTile: (MapTile | null)[] = [];
  const roadLine = new Map<number, number>();
  /** TASK-738: changes as map tiles come and go (the lines above change in place). */
  let roadsVersion = 0;
  let networkDirty = true;

  const mapLoader = createLoader<MapTile>({
    cap: MAP_CAP,
    maxInFlight: MAP_IN_FLIGHT,
    load: async (key) => {
      const bytes = await fetchBytes(`map/${key}.bin.gz`);
      return { value: mapTile(key, await readTiled(bytes)), bytes: bytes.byteLength };
    },
    onLoad: (_, tile) => {
      tile.road.forEach((r, l) => {
        roadTile[r] = tile;
        roadLine.set(r, l);
      });
      roadsVersion++;
      networkDirty = true;
    },
    onEvict: (_, tile) => {
      for (const r of tile.road) if (roadTile[r] === tile) roadTile[r] = null;
      roadsVersion++;
      paths.delete(tile);
      networkDirty = true;
    },
    onError: (key, e) => (error = `map/${key}: ${String(e)}`),
  });
  const cellLoader = createLoader<CellDetail>({
    cap: CELL_CAP,
    maxInFlight: CELL_IN_FLIGHT,
    load: async (key) => {
      const bytes = await fetchBytes(`cells/${key}.bin.gz`);
      return { value: cellDetail(await readTiled(bytes)), bytes: bytes.byteLength };
    },
    onEvict: (_, detail) => lanePaths.delete(detail),
    onError: (key, e) => (error = `cells/${key}: ${String(e)}`),
  });

  // The tiles' files: a place's folder or a release (release.ts), the same paths either way; the
  // traffic, trains and airport registered on it (extensions.ts).
  const sourceReady = openA2Source(base);
  // TASK-709: the page's one tile decoder (tile-decoder.ts: a pool of decode workers, made as
  // tiles come), shared by the 3D view's near, far, layer and coarse tiles.
  const decoder = createTileDecoder();
  const fetchBytes = async (path: string, priority?: () => number) =>
    (await sourceReady).bytes(path, priority);

  // A release without traffic (a preview, a region's geometry alone) opens with the view free:
  // no traffic worker, the 2D view over the frame's origin.
  let traffic: boolean | null = null;
  /** Where `&look=<lon>,<lat>` asks the view to open (a release's frame known), else null. */
  let lookAt: Vec2 | null = null;
  const lookThere = (at: Vec2) => {
    frame({ minX: at.x - 4000, minY: at.y - 4000, maxX: at.x + 4000, maxY: at.y + 4000 }, 1);
    // The 3D view was made at the start, before the release said where to look: there at the
    // free view's 0.6 px a metre (a hidden 2D canvas has no size to fit a box to).
    if (mode === '3d') view3d?.setView(at, 0.6, 55, 0);
  };
  void sourceReady
    .then((source) => {
      traffic = source.joined('traffic');
      const id = source.frame?.id;
      origin = id?.kind === 'local-mercator' ? id.origin : source.frame?.toLonLat({ x: 0, y: 0 });
      // `&look=<lon>,<lat>` opens a release's view there (a part of a region), with traffic too:
      // the demo camera then tours without the view following it.
      const look = new URLSearchParams(globalThis.location?.search ?? '').get('look')?.split(',');
      if (look?.length === 2 && source.frame && Number.isFinite(Number(look[0])))
        lookAt = source.frame.fromLonLat({ lon: Number(look[0]), lat: Number(look[1]) });
      if (!traffic) {
        lookThere(lookAt ?? { x: 0, y: 0 });
        return null;
      }
      return source.json<Manifest>('manifest.json');
    })
    .then((m) => {
      if (traffic === false) return;
      if (!m) throw new Error('manifest.json: none');
      manifest = m;
      // TASK-584: the core's file read here, from this source, and handed to the worker (which
      // opened a source of its own before: the release and its join's archives read twice).
      // TASK-734: a day with parts sends its head and the blocks the view wants.
      blockTiles = m.day?.parts?.blockTiles ?? null;
      const corePath = blockTiles === null ? 'core.bin.gz' : DAY_HEAD_PATH;
      const t0 = performance.now();
      void fetchBytes(corePath).then(
        (gz) => {
          const file = fileOf(gz);
          worker.postMessage(
            {
              type: 'init',
              core: file,
              fetchMs: performance.now() - t0,
              atS,
              ...(blockTiles !== null && { view: viewBlocks() }),
            } satisfies ToWorker,
            [file],
          );
          if (blockTiles !== null) toldBlocks = viewBlocks().join();
        },
        (e: unknown) => (error = `${corePath}: ${String(e)}`),
      );
      grid = { origin: m.origin, tileM: m.tileM, cols: m.grid.cols, rows: m.grid.rows };
      exists = new Set(
        Object.keys(m.files)
          .filter((f) => f.startsWith('map/'))
          .map((f) => f.slice(4, -'.bin.gz'.length)),
      );
      roadTile = new Array<MapTile | null>(m.counts.roads).fill(null);
      // Open where the demo camera's tour starts, framed as the following frames it (or where
      // `&look=` asks).
      const [minX, minY, maxX, maxY] = m.bbox;
      if (lookAt) lookThere(lookAt);
      else if (options.demo) frame(demoBounds(tourPose(0, tourFor({ minX, minY, maxX, maxY }))), 1);
    })
    .catch((e: unknown) => (error = String(e)));

  worker.onmessage = (event: MessageEvent<ToPage>) => {
    const message = event.data;
    switch (message.type) {
      case 'core': {
        layout = message;
        tellBlocks();
        const neighbours = Array.from({ length: message.cellCount }, (_, c) =>
          Array.from(
            message.neighbours.subarray(
              message.neighbourOffsets[c],
              message.neighbourOffsets[c + 1],
            ),
          ),
        );
        // Without the demo camera the roads are one grey (`CORRIDOR`), the cells' a little wider.
        if (options.demo)
          colours = Array.from(colourCells(neighbours), (k) => hex(cellMapColours[k]!));
        hulls = Array.from({ length: message.cellCount }, (_, c) => {
          const ring: Vec2[] = [];
          for (let k = message.hullOffsets[c]!; k < message.hullOffsets[c + 1]!; k++)
            ring.push({ x: message.hullXy[2 * k]!, y: message.hullXy[2 * k + 1]! });
          return ring;
        });
        centres = hulls.map((ring) => ({
          x: ring.reduce((s, p) => s + p.x, 0) / Math.max(1, ring.length),
          y: ring.reduce((s, p) => s + p.y, 0) / Math.max(1, ring.length),
        }));
        const box = manifest?.bbox ?? [
          Math.min(...hulls.flat().map((p) => p.x)),
          Math.min(...hulls.flat().map((p) => p.y)),
          Math.max(...hulls.flat().map((p) => p.x)),
          Math.max(...hulls.flat().map((p) => p.y)),
        ];
        if (options.demo) {
          demo = createTiledDemoCamera(canvas, hulls, {
            minX: box[0],
            minY: box[1],
            maxX: box[2],
            maxY: box[3],
          });
          if (lookAt) {
            demo.stopFollowing();
            lookThere(lookAt);
          }
        }
        paths.clear();
        networkDirty = true;
        break;
      }
      case 'ready':
        warmUpMs = message.warmUpMs;
        break;
      case 'snapshot':
        snapshot = message;
        snapshotMs = performance.now();
        firstSnapshotS ??= message.timeS;
        if (!opened && message.timeS > firstSnapshotS) {
          opened = true;
          performance.mark('cityflows:opened');
        }
        for (let i = pauseWaits.length - 1; i >= 0; i--) {
          const wait = pauseWaits[i]!;
          if (!message.playing && message.timeS + 1e-6 >= wait.timeS) {
            pauseWaits.splice(i, 1);
            wait.resolve();
          }
        }
        break;
      case 'hash':
        hashes.get(message.id)?.(message.hash);
        hashes.delete(message.id);
        break;
      case 'want':
        // TASK-734: the parts first (in the queue as the map tiles), the whole network after.
        for (const path of message.files ?? [])
          void fetchBytes(path, () => (path.startsWith('parts/') ? 0 : 1)).then(
            (gz) => {
              if (path.startsWith('parts/')) {
                sliceFiles.partFiles++;
                sliceFiles.partBytes += gz.byteLength;
              }
              const file = fileOf(gz);
              worker.postMessage({ type: 'file', path, file } satisfies ToWorker, [file]);
            },
            (e: unknown) => (error = `${path}: ${String(e)}`),
          );
        // TASK-587: the day's slices, read from the source and handed over as the core was.
        for (const k of message.slices) {
          if (slicesReading.has(k)) continue;
          slicesReading.add(k);
          void fetchBytes(`day/${k}.bin.gz`, () => (blockTiles === null ? 0 : 1))
            .then(
              (gz) => {
                sliceFiles.fetched++;
                sliceFiles.bytes += gz.byteLength;
                const whole = gz.byteOffset === 0 && gz.byteLength === gz.buffer.byteLength;
                const file = (whole ? gz.buffer : gz.slice().buffer) as ArrayBuffer;
                worker.postMessage({ type: 'slice', slice: k, file } satisfies ToWorker, [file]);
              },
              (e: unknown) => (error = `day/${k}.bin.gz: ${String(e)}`),
            )
            .finally(() => slicesReading.delete(k));
        }
        break;
      case 'error':
        error = message.message;
        break;
    }
  };

  // The owner's view: drag to pan, wheel to zoom about the pointer.
  const size = () => ({ w: canvas.clientWidth, h: canvas.clientHeight });
  const toScreen = (p: Vec2): Vec2 => {
    const { w, h } = size();
    return { x: (p.x - view.cx) * view.scale + w / 2, y: (p.y - view.cy) * view.scale + h / 2 };
  };
  const toWorld = (s: Vec2): Vec2 => {
    const { w, h } = size();
    return { x: (s.x - w / 2) / view.scale + view.cx, y: (s.y - h / 2) / view.scale + view.cy };
  };
  const setView = (cx: number, cy: number, scale: number) => {
    const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
    if (cx === view.cx && cy === view.cy && s === view.scale) return;
    view.cx = cx;
    view.cy = cy;
    view.scale = s;
    viewChangedMs = performance.now();
  };
  /** The view on `bounds`, `margin` times their size. */
  function frame(bounds: Bounds, margin: number) {
    const { w, h } = size();
    const scale = Math.min(
      w / Math.max(1, (bounds.maxX - bounds.minX) * margin),
      h / Math.max(1, (bounds.maxY - bounds.minY) * margin),
    );
    setView((bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2, scale);
  }
  let dragging: { x: number; y: number; cx: number; cy: number } | null = null;
  /** TASK-710: the car the 2D map follows (trains and aircraft are drawn in 3D only), and
   * whether a drag took the map from it. */
  let follow2d: number | null = null;
  let panned2d = false;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    glide = null;
    dragging = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    if (follow2d !== null && Math.hypot(e.clientX - dragging.x, e.clientY - dragging.y) > 3) {
      follow2d = null;
      panned2d = true;
    }
    setView(
      dragging.cx - (e.clientX - dragging.x) / view.scale,
      dragging.cy - (e.clientY - dragging.y) / view.scale,
      view.scale,
    );
  });
  const endDrag = () => (dragging = null);
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      glide = null;
      const box = canvas.getBoundingClientRect();
      const at = { x: e.clientX - box.left, y: e.clientY - box.top };
      const before = toWorld(at);
      const scale = Math.min(
        MAX_SCALE,
        Math.max(MIN_SCALE, view.scale * Math.exp(-e.deltaY * 0.0015)),
      );
      const { w, h } = size();
      setView(before.x - (at.x - w / 2) / scale, before.y - (at.y - h / 2) / scale, scale);
    },
    { passive: false },
  );

  /** The owner's view frames the touring camera's footprint (at least 800 m across, not out below
   * 0.35 px/m): still while the footprint's middle is in the middle half of the screen and the
   * zoom within 1.6 times of the one wanted, else a glide there in 0.6 s (as the cells map's
   * `followDemo`). */
  function followDemo(bounds: Bounds, now: number) {
    const { w, h } = size();
    if (!w || !h) return;
    const cx = (bounds.minX + bounds.maxX) / 2,
      cy = (bounds.minY + bounds.maxY) / 2;
    const target = Math.max(
      FOLLOW_MIN_SCALE,
      Math.min(
        w / 800,
        w / Math.max(1, (bounds.maxX - bounds.minX) * 1.3),
        h / Math.max(1, (bounds.maxY - bounds.minY) * 1.3),
      ),
    );
    if (!glide) {
      const on = toScreen({ x: cx, y: cy });
      const ratio = target / view.scale;
      const settled =
        on.x > w * 0.25 &&
        on.x < w * 0.75 &&
        on.y > h * 0.25 &&
        on.y < h * 0.75 &&
        ratio < 1.6 &&
        ratio > 1 / 1.6;
      if (settled) return;
      glide = { fromX: view.cx, fromY: view.cy, fromZoom: view.scale, startMs: now };
    }
    const t = Math.min(1, (now - glide.startMs) / 600);
    const k = t * t * (3 - 2 * t);
    const scale = glide.fromZoom * (target / glide.fromZoom) ** k;
    setView(glide.fromX + (cx - glide.fromX) * k, glide.fromY + (cy - glide.fromY) * k, scale);
    if (t >= 1) glide = null;
  }

  const viewBounds = (): Bounds => {
    const { w, h } = size();
    const a = toWorld({ x: 0, y: 0 }),
      b = toWorld({ x: w, y: h });
    return { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
  };

  // The network, cached: drawn into an offscreen canvas round the view (half a view's margin on
  // each side) when the view has stood still 150 ms, the tiles changed, or the view left the
  // cached area or its scale; a moving view draws the cache moved and scaled.
  const paths = new Map<MapTile, { colour: string; width: number; path: Path2D }[]>();
  const lanePaths = new Map<CellDetail, Path2D>();
  const cache = document.createElement('canvas');
  const cacheCtx = cache.getContext('2d')!;
  let cached: { cx: number; cy: number; scale: number; w: number; h: number } | null = null;

  function tilePaths(tile: MapTile) {
    let list = paths.get(tile);
    if (list) return list;
    const byColour = new Map<string, Path2D>();
    for (let l = 0; l < tile.road.length; l++) {
      const c = tile.cell[l]!;
      const colour = c >= 0 && colours.length ? colours[c]! : CORRIDOR;
      const key = `${colour}|${c >= 0 ? 2.5 : 1}`;
      let path = byColour.get(key);
      if (!path) byColour.set(key, (path = new Path2D()));
      const [a, b] = [tile.offsets[l]!, tile.offsets[l + 1]!];
      path.moveTo(tile.xy[2 * a]!, tile.xy[2 * a + 1]!);
      for (let k = a + 1; k < b; k++) path.lineTo(tile.xy[2 * k]!, tile.xy[2 * k + 1]!);
    }
    list = [...byColour].map(([key, path]) => {
      const [colour, width] = key.split('|');
      return { colour: colour!, width: Number(width), path };
    });
    // The corridor's thin grey first, beneath the cells' roads.
    list.sort((p, q) => p.width - q.width);
    paths.set(tile, list);
    return list;
  }

  function renderNetwork(dpr: number) {
    const { w, h } = size();
    const W = Math.ceil(w * 2 * dpr),
      H = Math.ceil(h * 2 * dpr);
    if (cache.width !== W || cache.height !== H) {
      cache.width = W;
      cache.height = H;
    }
    cacheCtx.setTransform(1, 0, 0, 1, 0, 0);
    cacheCtx.clearRect(0, 0, W, H);
    const s = view.scale * dpr;
    cacheCtx.setTransform(s, 0, 0, s, W / 2 - view.cx * s, H / 2 - view.cy * s);
    cacheCtx.lineCap = 'round';
    cacheCtx.lineJoin = 'round';
    const reach = { minX: view.cx - w / view.scale, maxX: view.cx + w / view.scale };
    const reachY = { minY: view.cy - h / view.scale, maxY: view.cy + h / view.scale };
    const tiles = [...mapLoader.entries()].map(([, t]) => t.value);
    for (const pass of [1, 2.5])
      for (const tile of tiles) {
        const [x0, y0, x1, y1] = tile.meta.bbox;
        if (x1 < reach.minX || x0 > reach.maxX || y1 < reachY.minY || y0 > reachY.maxY) continue;
        for (const { colour, width, path } of tilePaths(tile)) {
          if (width !== pass) continue;
          cacheCtx.strokeStyle = colour;
          cacheCtx.lineWidth = (width * dpr) / s;
          cacheCtx.stroke(path);
        }
      }
    cached = { cx: view.cx, cy: view.cy, scale: view.scale, w, h };
    networkDirty = false;
  }

  function drawNetwork(now: number, dpr: number) {
    const { w, h } = size();
    const stale =
      !cached ||
      cached.w !== w ||
      cached.h !== h ||
      Math.abs(view.cx - cached.cx) * view.scale > w / 2 ||
      Math.abs(view.cy - cached.cy) * view.scale > h / 2 ||
      view.scale / cached.scale > 1.5 ||
      view.scale / cached.scale < 1 / 1.5;
    const moved =
      cached && (cached.cx !== view.cx || cached.cy !== view.cy || cached.scale !== view.scale);
    if (stale || ((networkDirty || moved) && now - viewChangedMs > 150)) renderNetwork(dpr);
    const c = cached!;
    const k = view.scale / c.scale;
    // Cache pixel (i, j) is world c + ((i, j) / dpr - (w, h)) / c.scale.
    ctx.setTransform(
      k,
      0,
      0,
      k,
      (w / 2 + (c.cx - view.cx) * view.scale - w * k) * dpr,
      (h / 2 + (c.cy - view.cy) * view.scale - h * k) * dpr,
    );
    ctx.drawImage(cache, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  const worldPath = (points: readonly Vec2[], close: boolean) => {
    ctx.beginPath();
    points.forEach((p, i) => {
      const s = toScreen(p);
      if (i) ctx.lineTo(s.x, s.y);
      else ctx.moveTo(s.x, s.y);
    });
    if (close) ctx.closePath();
  };

  function drawDemo() {
    if (!demo) return;
    for (const c of demo.activated()) {
      const ring = hulls[c];
      if (!ring?.length) continue;
      worldPath(ring, true);
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = ACTIVATED;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = ACTIVATED;
      ctx.lineWidth = 3.5;
      ctx.stroke();
    }
    const { trapezoid, zone } = demo.footprint();
    if (zone.length) {
      worldPath(zone, true);
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = CAMERA;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = CAMERA;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    worldPath(trapezoid, true);
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = CAMERA;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.setLineDash([]);
    const pose = demo.pose();
    const rad = (pose.headingDeg * Math.PI) / 180;
    const reach = Math.max(60, pose.heightM * 0.4);
    const a = toScreen(pose),
      b = toScreen({ x: pose.x + Math.sin(rad) * reach, y: pose.y - Math.cos(rad) * reach });
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    const head = Math.atan2(b.y - a.y, b.x - a.x);
    for (const turn of [-2.6, 2.6]) {
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x + Math.cos(head + turn) * 8, b.y + Math.sin(head + turn) * 8);
    }
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function drawLanes(details: CellDetail[]) {
    ctx.save();
    ctx.setTransform(
      view.scale * dprNow,
      0,
      0,
      view.scale * dprNow,
      (size().w / 2 - view.cx * view.scale) * dprNow,
      (size().h / 2 - view.cy * view.scale) * dprNow,
    );
    ctx.strokeStyle = '#3a3a3c';
    ctx.lineWidth = 0.75 / view.scale;
    for (const detail of details) {
      let path = lanePaths.get(detail);
      if (!path) {
        path = new Path2D();
        const { laneOffsets: o, laneXy: xy } = detail;
        for (let l = 0; l + 1 < o.length; l++) {
          path.moveTo(xy[2 * o[l]!]!, xy[2 * o[l]! + 1]!);
          for (let k = o[l]! + 1; k < o[l + 1]!; k++) path.lineTo(xy[2 * k]!, xy[2 * k + 1]!);
        }
        lanePaths.set(detail, path);
      }
      ctx.stroke(path);
    }
    ctx.restore();
  }

  const point = { x: 0, y: 0, heading: 0 };
  /** TASK-710: the 2D map centred on car `id` where its record is (its road's line). */
  function centreOnCar(id: number) {
    const records = day.cars ? snapshot?.records : null;
    const i = records ? records.id.subarray(0, records.count).indexOf(id) : -1;
    if (i < 0) return;
    const road = records!.road[i]!;
    const tile = roadTile[road];
    if (!tile) return;
    const line = roadLine.get(road)!;
    const total = tile.cum[tile.offsets[line + 1]! - 1]! - tile.cum[tile.offsets[line]!]!;
    pointOnLine(tile.offsets, tile.xy, tile.cum, line, records!.along[i]! * total, point);
    setView(point.x, point.y, view.scale);
  }

  /** TASK-590: past this many dots the frame before, the dots are squares: a path of 11,000 arcs
   * (the region at 17:30 at a 15 % share) took some 30 ms a frame to fill. */
  const ROUND_DOTS = 4000;
  function drawTraffic(details: Map<number, CellDetail>) {
    // Outside the car run's window the roads are empty (TASK-577).
    const snap = day.cars ? snapshot : null;
    puppetCount = 0;
    const round = dotsDrawn <= ROUND_DOTS;
    dotsDrawn = 0;
    if (!snap) return;
    const { records } = snap;
    const puppets = details.size ? placePuppets(details, records, snap.timeS) : null;
    const asPuppet = new Uint8Array(records.count);
    if (puppets) for (const i of puppets.record) asPuppet[i] = 1;
    const { w, h } = size();
    // TASK-590: the screen's transform once, not `toScreen` (its size read from the layout) for
    // each car: 3.5 s of 6 at the region's 11,000 dots at 17:30 at a 15 % share.
    const [ox, oy, scale] = [
      w / 2 - view.cx * view.scale,
      h / 2 - view.cy * view.scale,
      view.scale,
    ];
    const bands = BANDS.map(() => ({ plain: new Path2D(), rimmed: new Path2D() }));
    const r = 2.5;
    for (let i = 0; i < records.count; i++) {
      if (asPuppet[i]) continue;
      const road = records.road[i]!;
      const tile = roadTile[road];
      if (!tile) continue;
      const line = roadLine.get(road)!;
      const total = tile.cum[tile.offsets[line + 1]! - 1]! - tile.cum[tile.offsets[line]!]!;
      pointOnLine(tile.offsets, tile.xy, tile.cum, line, records.along[i]! * total, point);
      const s = { x: point.x * scale + ox, y: point.y * scale + oy };
      if (s.x < -4 || s.y < -4 || s.x > w + 4 || s.y > h + 4) continue;
      const band = bands[punctualityBand(records.delayS[i]!)]!;
      const path = records.cell[i]! >= 0 ? band.rimmed : band.plain;
      if (round) {
        path.moveTo(s.x + r, s.y);
        path.arc(s.x, s.y, r, 0, Math.PI * 2);
      } else path.rect(s.x - r, s.y - r, 2 * r, 2 * r);
      dotsDrawn++;
    }
    ctx.strokeStyle = '#2b2b2b';
    ctx.lineWidth = 1;
    bands.forEach(({ plain, rimmed }, b) => {
      ctx.fillStyle = BANDS[b]!;
      ctx.fill(plain);
      ctx.fill(rimmed);
      ctx.stroke(rimmed);
    });
    if (!puppets) return;
    puppetCount = puppets.count;
    const oriented = view.scale >= 3;
    for (let k = 0; k < puppets.count; k++) {
      const i = puppets.record[k]!;
      const s = toScreen({ x: puppets.x[k]!, y: puppets.y[k]! });
      if (s.x < -10 || s.y < -10 || s.x > w + 10 || s.y > h + 10) continue;
      ctx.fillStyle = BANDS[punctualityBand(records.delayS[i]!)]!;
      ctx.beginPath();
      if (oriented) {
        const a = puppets.heading[k]!;
        const [l, half] = [4.5 * view.scale, 0.9 * view.scale];
        const [cx, cy] = [Math.cos(a), Math.sin(a)];
        // The puppet's place is its front; its body runs back along its heading.
        ctx.moveTo(s.x - cy * half, s.y + cx * half);
        ctx.lineTo(s.x + cy * half, s.y - cx * half);
        ctx.lineTo(s.x + cy * half - cx * l, s.y - cx * half - cy * l);
        ctx.lineTo(s.x - cy * half - cx * l, s.y + cx * half - cy * l);
      } else {
        ctx.moveTo(s.x, s.y - 3.5);
        ctx.lineTo(s.x + 3.5, s.y);
        ctx.lineTo(s.x, s.y + 3.5);
        ctx.lineTo(s.x - 3.5, s.y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = puppets.held[k] ? '#d7191c' : '#2b2b2b';
      ctx.lineWidth = puppets.held[k] ? 1.5 : 1;
      ctx.stroke();
    }
  }

  function drawLabels() {
    if (!options.demo || view.scale < 0.05 || view.scale > 2) return;
    ctx.font = '11px Arimo, Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(60,60,67,0.75)';
    centres.forEach((p, c) => {
      if (!hulls[c]!.length) return;
      const s = toScreen(p);
      ctx.fillText(`C${c}`, s.x, s.y);
    });
  }

  let dprNow = 1;
  let lastWanted = '';
  /** TASK-732: the map tiles the view last asked for. */
  let mapWanted: string[] = [];
  let lastCells = '';
  let animation = 0;
  function draw(now: number) {
    animation = requestAnimationFrame(draw);
    const dpr = (dprNow = window.devicePixelRatio || 1);
    syncDay(now);
    const in3d = mode === '3d' && view3d;
    const { w, h } = size();
    if (!in3d) {
      if (!w || !h) return;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        cached = null;
      }
    }
    if (demo) {
      demo.update(now, in3d ? view3d! : { toScreen, toWorld });
      const bounds = demo.followBounds();
      if (bounds && !in3d) followDemo(bounds, now);
      else glide = null;
    } else if (in3d && hulls.length) {
      const pose = ownerPose();
      ownerActivated = activateCells(
        ownerLastIn,
        cellsInNearZone(pose, hulls),
        now,
        pose.heightM >= DEMO_CUTOFF_M,
      );
    } else ownerActivated = [];
    if (grid) {
      const wanted = tilesInView(grid, in3d ? view3d!.groundBounds() : viewBounds(), exists, 400);
      const key = wanted.join();
      if (key !== lastWanted) {
        lastWanted = key;
        mapWanted = wanted;
        mapLoader.want(wanted);
        wantedTiles = wanted;
        tellBlocks();
      }
    }
    const activated = demo?.activated() ?? ownerActivated;
    const cellsKey = activated.join();
    if (cellsKey !== lastCells) {
      lastCells = cellsKey;
      cellLoader.want(activated.map(String));
    }
    const details = new Map<number, CellDetail>();
    for (const c of activated) {
      const detail = cellLoader.get(String(c));
      if (detail) details.set(c, detail);
    }
    if (in3d) {
      if (visual) view3d!.setVisual(visual, day.timeS, origin);
      view3d!.frame(now, {
        snapshot,
        cars: day.cars,
        dayTimeS: day.timeS,
        roadTile,
        roadLine,
        roadsVersion,
        details,
        demo,
        hulls,
      });
      vehicleChips?.update(view3d!.vehicleLabels(vehicleKinds, now));
      return;
    }
    if (vehicleChips) {
      vehicleChips.clear();
      view3d?.clearVehicleLabels();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!grid) return;
    if (follow2d !== null) centreOnCar(follow2d);
    drawNetwork(now, dpr);
    drawLanes([...details.values()]);
    drawDemo();
    drawTraffic(details);
    drawLabels();
    if (!marked && mapLoader.stats().loaded > 0) {
      marked = true;
      performance.mark('cityflows:first-frame');
    }
  }
  animation = requestAnimationFrame(draw);

  /** The owner's 3D camera as a demo camera's pose: over the ground at its height above the
   * target, looking where it looks (view3d.ts `getView`, `distanceFor`). */
  function ownerPose(): DemoCameraPose {
    const { centre, zoom, pitch, bearing } = view3d!.getView();
    const distance =
      Math.max(1, canvas3d.clientHeight) / (2 * Math.tan((FOV_3D_DEG * Math.PI) / 360) * zoom);
    const p = (pitch * Math.PI) / 180,
      b = (bearing * Math.PI) / 180;
    return {
      x: centre.x + distance * Math.cos(p) * Math.sin(b),
      y: centre.y + distance * Math.cos(p) * Math.cos(b),
      heightM: distance * Math.sin(p),
      headingDeg: -bearing,
      pitchDeg: pitch,
    };
  }

  // TASK-710: a click (no drag) on the 3D view picks the vehicle under it.
  let down3d: Vec2 | null = null;
  canvas3d.addEventListener('pointerdown', (e) => {
    down3d = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
  });
  canvas3d.addEventListener('pointerup', (e) => {
    const at = down3d;
    down3d = null;
    if (!at || !view3d || !options.onPick || Math.hypot(e.clientX - at.x, e.clientY - at.y) > 3)
      return;
    const box = canvas3d.getBoundingClientRect();
    const vehicle = view3d.pickVehicle(e.clientX - box.left, e.clientY - box.top);
    options.onPick(vehicle);
    // TASK-712: a vehicle first; else the building there (or none: the panel closes).
    if (vehicle) void showBuilding(null);
    else void pickBuilding(e.clientX - box.left, e.clientY - box.top).then(showBuilding);
  });

  // TASK-712: the latest pick wins (a slower one for an earlier click is dropped).
  let picks = 0;
  async function pickBuilding(x: number, y: number) {
    const mine = ++picks;
    const picked = await (view3d?.pickBuilding(x, y) ?? Promise.resolve(null)).catch(() => null);
    return mine === picks ? picked : undefined;
  }
  async function showBuilding(picked: BuildingPick | null | undefined) {
    if (picked === undefined) return;
    // A surface met with no building found for it shows nothing (the scripts still see it).
    const shown = picked?.ref ? picked : null;
    await view3d?.showBuilding(shown);
    options.onBuilding?.(shown);
  }

  /** 2D or 3D; the other view takes over the centre and the scale (px a metre). */
  function setMode(next: ViewMode) {
    // TASK-726: the 2D map has no 3D view to wait for: the traffic's files go at once.
    if (next === '2d') void sourceReady.then((s) => s.openExtras());
    if (next === mode) return;
    const following = !!demo?.followBounds();
    if (next === '3d') {
      view3d ??= createView3d(canvas3d, sourceReady, {
        onOwnerInput: () => demo?.stopFollowing(),
        decoder,
      });
      if (!following) view3d.setView({ x: view.cx, y: view.cy }, view.scale, 55, 0);
    } else if (view3d && !following) {
      const { centre, zoom } = view3d.getView();
      setView(centre.x, centre.y, zoom);
    }
    mode = next;
    canvas.style.display = next === '2d' ? 'block' : 'none';
    canvas3d.style.display = next === '3d' ? 'block' : 'none';
    networkDirty = true;
  }
  setMode(initialMode);

  /** The car run to `timeS`, paused there; the day clock pauses and follows it. */
  function pauseAt(timeS: number) {
    return new Promise<void>((resolve) => {
      clock.pause(performance.now(), carWindow());
      carPlaying = false;
      pauseWaits.push({ timeS, resolve });
      post({ type: 'pauseAt', timeS });
    });
  }

  return {
    send,
    /** The notices the tiles' data ask for, shown together in the page's corner. */
    credits: sourceReady.then((source) => source.credits()).catch(() => []),
    stats(): TiledStats {
      const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      const pose = demo?.pose() ?? null;
      const map = mapLoader.stats();
      const v3 = view3d?.stats() ?? null;
      return {
        timeS: snapshot?.timeS ?? null,
        startS: layout?.startS ?? null,
        endS: layout?.endS ?? null,
        dayTimeS: day.timeS,
        cars: day.cars,
        seeking: clock.seeking,
        playing: clock.playing,
        speed: clock.speed,
        trips: snapshot?.trips ?? layout?.trips ?? 0,
        departed: snapshot?.departed ?? 0,
        onRoad: snapshot?.onRoad ?? 0,
        done: snapshot?.done ?? 0,
        activated: demo?.activated() ?? ownerActivated,
        puppets: mode === '3d' && v3 ? v3.puppets : puppetCount,
        dotsDrawn: mode === '3d' && v3 ? v3.cars : dotsDrawn,
        camera: pose,
        aboveCutoff: !!pose && pose.heightM >= DEMO_CUTOFF_M,
        touring: !!demo?.touring(),
        following: !!demo?.followBounds(),
        core: layout && { bytes: layout.bytes, fetchMs: layout.fetchMs, decodeMs: layout.decodeMs },
        warmUpMs,
        map: {
          ...map,
          total: exists.size,
          wanted: mapWanted.length,
          wantedIn: mapWanted.filter((k) => mapLoader.has(k) || mapLoader.failed(k)).length,
        },
        cells: cellLoader.stats(),
        heapMB: memory ? Math.round(memory.usedJSHeapSize / 1e6) : null,
        view: { centre: { x: view.cx, y: view.cy }, zoom: view.scale },
        mode,
        view3d: v3,
        error: error ?? view3d?.error() ?? null,
        traffic,
        day: layout?.day
          ? {
              sliceS: layout.day.sliceS,
              loaded: snapshot?.slices?.loaded ?? [],
              decodedMB: snapshot?.slices?.decodedMB ?? 0,
              parts: snapshot?.slices?.parts ?? 0,
              ...sliceFiles,
            }
          : null,
      };
    },
    requestOrder: () => ({ map: mapLoader.requestOrder(), cells: cellLoader.requestOrder() }),
    hash: () =>
      new Promise<number>((resolve) => {
        const id = nextHash++;
        hashes.set(id, resolve);
        send({ type: 'hash', id });
      }),
    pauseAt,
    /** TASK-710: the 3D view follows `target` (null: stops); `chase`: from behind it. */
    follow(target: FollowTarget | null, follow: boolean, chase: boolean) {
      follow2d = follow && target?.kind === 'vehicle' ? target.id : null;
      if (follow) panned2d = false;
      view3d?.follow(target, follow, chase);
    },
    followState() {
      const state = view3d?.followState() ?? { ridden: null, ended: null };
      if (panned2d) {
        panned2d = false;
        return { ...state, ended: 'panned' as const };
      }
      return state;
    },
    /** The same without taking the follow's end (for the scripts). */
    peekFollow: () => view3d?.peekFollow() ?? null,
    pickVehicle: (x: number, y: number) => view3d?.pickVehicle(x, y) ?? null,
    /** TASK-712: the building under a 3D view point (CSS px) and its facts, or null; shown. */
    async pickBuilding(x: number, y: number) {
      const picked = await pickBuilding(x, y);
      await showBuilding(picked ?? null);
      return picked ?? null;
    },
    /** TASK-712: closes the building panel and its highlight. */
    closeBuilding: () => {
      picks++;
      void showBuilding(null);
    },
    /** Step: the car run by `stepS` while the cars show, else the day clock; paused after. */
    step(stepS: number) {
      const now = performance.now();
      if (day.cars && snapshot) return pauseAt(snapshot.timeS + stepS);
      clock.pause(now, carWindow());
      clock.set(day.timeS + stepS, now);
      syncDay(now);
      return Promise.resolve();
    },
    /** TASK-577: the day clock, seconds since midnight (wrapped); inside the car run's window the
     * car run is moved there. */
    setDayTime(s: number) {
      const now = performance.now();
      clock.set(s, now);
      syncDay(now);
    },
    getDayTime() {
      syncDay(performance.now());
      return day.timeS;
    },
    setDemoCamera: (pose: DemoCameraPose | null) => demo?.set(pose),
    /** TASK-711: the kinds of vehicle labelled in the 3D view. */
    setVehicleLabels(kinds: ReadonlySet<VehicleLabelKind>) {
      vehicleKinds = kinds;
    },
    /** The viewer's Look settings for the 3D view (look.ts `setVisual`), at the traffic's time. */
    setVisual(next: VisualSettings) {
      visual = next;
    },
    /** The view on the whole region (the traffic's box), as the app's Fit city. */
    fit() {
      if (!manifest) return;
      const [minX, minY, maxX, maxY] = manifest.bbox;
      const box = { minX, minY, maxX, maxY };
      if (mode === '2d') return frame(box, 1.05);
      const scale = Math.min(
        canvas3d.clientWidth / Math.max(1, (maxX - minX) * 1.05),
        canvas3d.clientHeight / Math.max(1, (maxY - minY) * 1.05),
      );
      view3d!.setView({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, scale, 55, 0);
    },
    setMode,
    /** The 3D view on `centre` at `zoom` px a metre (scene.ts setView); it stops following the
     * demo camera. */
    setView3D(centre: Vec2, zoom: number, pitch = 55, bearing = 0) {
      setMode('3d');
      demo?.stopFollowing();
      view3d!.setView(centre, zoom, pitch, bearing);
    },
    resetFrameTimes: () => view3d?.resetFrameTimes(),
    /** The owner's view on `centre` at `zoom` px a metre; it stops following the demo camera. */
    setView(centre: Vec2, zoom: number) {
      demo?.stopFollowing();
      glide = null;
      setView(centre.x, centre.y, zoom);
    },
    destroy() {
      cancelAnimationFrame(animation);
      worker.terminate();
      demo?.destroy();
      view3d?.destroy();
    },
  };
}
export type TiledView = ReturnType<typeof createTiledView>;

declare global {
  interface Window {
    cityflowsTiled?: {
      hash: () => Promise<number>;
      timeS: () => number | null;
      pauseAt: (timeS: number) => Promise<void>;
      setDemoCamera: (pose: DemoCameraPose | null) => void;
      setView: (centre: Vec2, zoom: number) => void;
      setView3D: (centre: Vec2, zoom: number, pitch?: number, bearing?: number) => void;
      setMode: (mode: ViewMode) => void;
      resetFrameTimes: () => void;
      /** TASK-577: the day clock, seconds since midnight. */
      setDayTime: (s: number) => void;
      getDayTime: () => number;
      /** TASK-583: the run's speed, as the speed menu sets it (the scripts may go past its x20). */
      setSpeed: (speed: number) => void;
      stats: () => TiledStats & { requestOrder: { map: string[]; cells: string[] } };
      /** TASK-710: the vehicle the 3D view draws nearest a canvas point (CSS px), or null; where
       * the selected one is drawn and what it is. */
      pickVehicle: (x: number, y: number) => FollowTarget | null;
      /** TASK-712: the building the 3D view draws at a canvas point (CSS px), its tile, values
       * and their sources, or null where no building surface is there (`ref` empty where one
       * is but no building was found for it); shown in the panel as a click would. */
      pickBuilding: (
        x: number,
        y: number,
      ) => Promise<Pick<
        BuildingPick,
        'ref' | 'tile' | 'values' | 'sources' | 'surface' | 'missing' | 'point'
      > | null>;
      followState: () => ReturnType<TiledView['peekFollow']>;
    };
  }
}

/** `window.cityflowsTiled`, the scripts' handle on the view (the benches, the tests), on the tiled
 * page and in the app's interface alike; `setMode` as the page's own switch. Returns the cleanup. */
export function exposeTiled(view: TiledView, setMode: (mode: ViewMode) => void) {
  window.cityflowsTiled = {
    hash: view.hash,
    timeS: () => view.stats().timeS,
    pauseAt: view.pauseAt,
    setDemoCamera: view.setDemoCamera,
    setView: view.setView,
    setView3D: view.setView3D,
    setMode,
    resetFrameTimes: view.resetFrameTimes,
    setDayTime: view.setDayTime,
    getDayTime: view.getDayTime,
    setSpeed: (speed) => view.send({ type: 'speed', speed }),
    stats: () => ({ ...view.stats(), requestOrder: view.requestOrder() }),
    pickVehicle: (x, y) => view.pickVehicle(x, y),
    pickBuilding: view.pickBuilding,
    followState: view.peekFollow,
  };
  return () => delete window.cityflowsTiled;
}
