// Prototype (not for main): the tiles on the page (dev/globe/tiles.ts), with a worker that answers
// at once: what a click finds, and where everything is after the scene's anchor moved.
import {
  BoxGeometry,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  Vector3,
  Vector4,
  type DataTexture,
  type Material,
  type ShaderMaterial,
  type WebGLRenderer,
} from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHARE_PX, missingAt } from '../../dev/globe/coarse';
import { detailLayers, type DetailLayer } from '../../dev/globe/detail';
import { restoreWires } from '../../dev/globe/detail-layer';
import { Fetcher } from '../../dev/globe/fetcher';
import { groundMesh } from '../../dev/globe/ground';
import { lightGround } from '../../dev/globe/layout';
import {
  WORLD,
  lonLatToUnit,
  tileFrame,
  tileKey,
  tileOfUnit,
  unitToLonLat,
} from '../../dev/globe/overture';
import { Packer } from '../../dev/globe/pack';
import { nearLine } from '../../dev/globe/panel';
import {
  ANCHOR_RANGE_M,
  SceneFrame,
  geoOf,
  metresPerUnit,
  shiftPoint,
} from '../../dev/globe/scene-frame';
import { paintingOf, repaint } from '../../dev/globe/palette';
import { patchSet, type PatchFile } from '../../dev/globe/patches';
import { paintKey, sheetsAt, worldSheet, type Sheets } from '../../dev/globe/sheets';
import { nearKeys, viewKey, type Basis } from '../../dev/globe/stored';
import { KNOWN_MOST, keepNearest, sourcesOf, Tiles, type Settings } from '../../dev/globe/tiles';
import { TileLayers } from '../../dev/globe/tile-layer';
import { buildWires } from '../../src/render3d/power-wires';
import { MemoryDb } from './globe-memory-db';

type Tile = { z: number; x: number; y: number };

const REF = 'way/42';
/** Metres of the ground of the tiles made here, and their one building's half width. */
const GROUND_M = 100;
const HALF_M = 10;

/** Answers a `build` job with flat ground and a square roof in the middle of the tile. */
class FakeWorker {
  /** Set: jobs are taken and not answered: all, or those of one kind. */
  static hangs: boolean | 'detail' | 'build' = false;
  /** The kinds of the jobs that were sent. */
  static jobs: string[] = [];
  /** The jobs of near detail among them. */
  static near: { tile: Tile; quarters?: number[] }[] = [];
  /** What went wrong in the stages of a near detail that is done. */
  static lacks: string[] = [];
  /** Set: a tile's own view comes without its roads, but for one that is to be whole. */
  static short: boolean | string[] = false;
  /** The jobs of own views that are to be whole. */
  static whole: Tile[] = [];
  /** How high its building is, metres. */
  static topM = 12;
  /** How many buildings a tile has colours for. */
  static buildings = 1;
  /** Set: how long a tile takes, milliseconds. */
  static takes?: (tile: Tile) => number;
  /** Set: what is made is kept here, to be sent later. */
  static late?: (() => void)[];
  /** How much each says that it keeps. */
  static keptBytes = 5;
  /** Those that were made and not ended. */
  static all: FakeWorker[] = [];
  /** The jobs that this one was given, and the tiles that it was told to forget. */
  had: string[] = [];
  /** The tile whose city it keeps, as a worker does (kept.ts). */
  private keeps?: string;
  onmessage?: (event: { data: unknown }) => void;
  onerror?: (event: { message: string }) => void;
  onmessageerror?: () => void;
  constructor() {
    FakeWorker.all.push(this);
  }
  terminate() {
    FakeWorker.all = FakeWorker.all.filter((worker) => worker !== this);
  }
  postMessage(job: {
    type: string;
    id: number;
    tile: { z: number; x: number; y: number };
    sheets: Sheets;
    whole?: boolean;
  }) {
    if (job.tile) this.had.push(`${job.type} ${tileKey(job.tile)}`);
    if (job.type === 'forget') return void (this.keeps = undefined);
    FakeWorker.jobs.push(job.type);
    if (job.type === 'detail') FakeWorker.near.push(job);
    if (job.whole) FakeWorker.whole.push(job.tile);
    if (FakeWorker.hangs === true || FakeWorker.hangs === job.type) return;
    if (job.type === 'detail') return this.detail(job);
    if (job.type !== 'build' && job.type !== 'coarse') return;
    const frame = tileFrame(job.tile);
    const { positions, normals, uvs, indices } = lightGround(groundMesh(frame, () => GROUND_M));
    if (job.type === 'coarse') {
      const ground = { positions, normals, uvs, indices };
      const stats = { bytes: 1000, errorM: 5 };
      const data = {
        type: 'coarse',
        id: job.id,
        ground,
        picks: [],
        stats,
        built: {
          tile: job.tile,
          shares: new Uint8Array(2 * SHARE_PX ** 2),
          urban: new Array<number>(16).fill(0.8),
          own: new Array<number>(16).fill(0.1),
          missing: missingAt(job.tile, job.sheets),
          town: { painting: painting(job.sheets, job.tile), weights: [1], sides: [1] },
        },
      };
      return this.answer(job, data);
    }
    const h = HALF_M,
      y = GROUND_M + 12;
    // Six vertices of the roof, after three of another building.
    const roof = [0, 0, 0, 1, 0, 0, 0, 0, 1, -h, y, -h, -h, y, h, h, y, -h, h, y, -h, -h, y, h, h];
    const position = new Float32Array([...roof, y, h]);
    const send = (data: unknown) => this.answer(job, data);
    const stats = {
      bytes: 1000,
      buildings: 2,
      cache: 'miss',
      builtOnUrban: 0.1 + ((job.tile.x * 7 + job.tile.y * 3) % 10) / 25,
    };
    send({
      type: 'first',
      id: job.id,
      ground: { positions, normals, uvs, indices },
      buildings: {
        attributes: {
          position: { array: position, itemSize: 3, normalized: false },
          normal: { array: new Float32Array(27).fill(0.5), itemSize: 3, normalized: false },
        },
        ids: { unit: 'vertex', refs: ['way/1', REF], ranges: new Uint32Array([0, 0, 3, 1, 3, 6]) },
        painting: painting(sheetsAt(job.sheets, 'L1'), job.tile),
      },
      picks: [
        {
          ref: REF,
          box: [-h, -h, h, h],
          ring: [-h, -h, h, -h, h, h, -h, h],
          topM: FakeWorker.topM,
          drawn: '12||flat',
          facts: { heightM: 12 },
          why: {},
          parts: 3,
          areaM2: 400,
          ownHeight: 2,
        },
      ],
      stats,
    });
    const short = !job.whole && FakeWorker.short;
    send({ type: 'complete', id: job.id, trees: new Float32Array(0), stats, short });
  }

  private answer({ tile }: { tile: Tile }, data: unknown) {
    const deliver = () => this.onmessage?.({ data });
    if (FakeWorker.late) FakeWorker.late.push(deliver);
    else if (FakeWorker.takes) setTimeout(deliver, FakeWorker.takes(tile));
    else queueMicrotask(deliver);
  }

  /** The building once more, as walls and roofs, and a power line. */
  private detail({ id, tile }: { id: number; tile: Tile }) {
    const used = this.keeps === tileKey(tile);
    this.keeps = tileKey(tile);
    const send = (data: unknown) => queueMicrotask(() => this.onmessage?.({ data }));
    const sendPart = (name: DetailLayer, packer: Packer) => {
      const { layer, transfer } = packer.done();
      send({
        type: 'part',
        ...{ id, name, block: 0, blocks: 1, bytes: 1000, atMs: 1 },
        layer: structuredClone(layer, { transfer: transfer as ArrayBuffer[] }),
        place: { x: 0, y: 0, scale: 1 },
      });
    };
    const packer = new Packer();
    const part = (name: string, ref: string, start: number) => {
      const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
      mesh.name = name;
      mesh.userData.sources = [{ ref, start, count: 6 }];
      packer.add('buildings', mesh);
    };
    part('walls', REF, 0);
    part('roofs', REF, 12);
    part('others', 'way/1', 0);
    sendPart('buildings', packer);
    sendPart('decor', new Packer().add('decor', wires()));
    const bytes = FakeWorker.keptBytes;
    const stats = { ok: true, errors: FakeWorker.lacks, sizes: {} };
    send({ type: 'detail', id, stats, ...(bytes && { kept: { bytes, used } }) });
  }
}

/** The colours of the one building, which the map leaves open. */
function painting(sheets: Sheets, tile: { z: number; x: number; y: number }) {
  const made = paintingOf(
    '',
    'tile',
    Array.from({ length: FakeWorker.buildings }, (_, i) => ({
      ref: i ? `way/${100 + i}` : REF,
      first: 2 + 2 * i,
      facts: {},
      at: [...FREIBURG],
      paint: {},
      seed: 4711,
      kind: 0,
      outline: {
        sub: 'house',
        heightM: 12,
        areaM2: 400,
        pitched: false,
        commercialLand: false,
        built: 0.2,
        seed: 18,
      },
      pieces: [{ sub: 'house', roof: { shape: 'flat' }, shape: 'flat', areaM2: 400, axis: 0 }],
    })),
  );
  repaint(made, [], sheets, paintKey(sheets, tile));
  return made;
}

const wires = () =>
  buildWires([
    {
      a: [0, 0, 30],
      b: [200, 0, 30],
      catenary: 1500,
      widthM: 0.03,
      kind: 'phase',
      offset: [0, 0],
      high: true,
    },
  ]).mesh;

const FREIBURG = [7.8522, 47.9959] as const;
/** A camera over a place or to the south of it, that looks at it. */
const seen = (lon: number, lat: number, heightM: number, southM = 0) => {
  const [ux, uy] = lonLatToUnit(lon, lat);
  return {
    camera: { ux, uy: uy + southM / metresPerUnit(lat), heightM },
    target: { ux, uy, heightM: 0 },
    fovDeg: 42,
    aspect: 1.4,
    heightPx: 900,
    farM: 90_000,
    clearM: 24_000,
  };
};
async function settle(tiles: Tiles) {
  for (let i = 0; i < 400; i++) {
    await vi.advanceTimersByTimeAsync(300);
    tiles.tick(performance.now());
    if (!tiles.pending().complete && !tiles.report().detailPending && !tiles.running()) break;
  }
  expect(tiles.pending()).toEqual({ first: 0, complete: 0 });
}
/** Puts archives of small tiles under a reader, in place of the network's. */
function serve(fetcher: Fetcher, note: (theme: string, tile: Tile) => void) {
  const { archives } = fetcher as unknown as { archives: Map<string, unknown> };
  for (const theme of ['buildings', 'base', 'transportation'])
    archives.set(theme, {
      file: { take: () => new ArrayBuffer(8) },
      tiles: {
        getZxy: (z: number, x: number, y: number) => {
          note(theme, { z, x, y });
          return Promise.resolve({ data: new ArrayBuffer(8) });
        },
      },
    });
}
async function tilesAt(
  lon: number,
  lat: number,
  more: Partial<Settings> = {},
  southM = 0,
  asked: string[] = [],
  kept = false,
  before: (tiles: Tiles) => void = () => {},
) {
  const tiles = new Tiles(
    { world: structuredClone(worldSheet) },
    {
      select: 'rings',
      near: 1,
      far: 1,
      detail: 0,
      release: 'test',
      useCache: false,
      workers: 2,
      layers: [...detailLayers],
      cells: 160,
      landCover: false,
      crowns: 'kit',
      ...more,
    },
    () => new FakeWorker() as unknown as Worker,
  );
  const note = (theme: string, { z, x, y }: Tile) => asked.push(`${theme} ${z}/${x}/${y}`);
  if (kept) serve(tiles.fetcher, note);
  else
    tiles.fetcher.fetch = ({ theme, tile }) => {
      note(theme, tile);
      return Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 });
    };
  before(tiles);
  tiles.enter(lon, lat);
  tiles.see(seen(lon, lat, 500, southM));
  await settle(tiles);
  return tiles;
}
/** Straight down on the middle of the tile a place is in. */
function clickMiddle(tiles: Tiles, lon: number, lat: number) {
  const frame = tileFrame(tileOfUnit(...lonLatToUnit(lon, lat)));
  const { x, z } = tiles.toScene(frame.cx, frame.cy);
  return tiles.pick({ x, y: GROUND_M + 300, z }, { x: 0, y: -1, z: 0 });
}

/** The browser's store: the module opens it once. */
const memory = new MemoryDb();
function emptyStore() {
  vi.stubGlobal('indexedDB', memory);
  for (const { rows } of memory.stores.values()) rows.clear();
  memory.writes = 0;
}

beforeEach(() => {
  FakeWorker.hangs = false;
  FakeWorker.jobs = [];
  FakeWorker.near = [];
  FakeWorker.late = undefined;
  FakeWorker.short = false;
  FakeWorker.whole = [];
  FakeWorker.all = [];
  FakeWorker.topM = 12;
  FakeWorker.takes = undefined;
  FakeWorker.keptBytes = 5;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('rules that are changed on the globe', () => {
  const sheets = { world: { ...worldSheet, 'height.default': 14 } };

  it('hold before the first place is entered', async () => {
    const tiles = await tilesAt(...FREIBURG, {}, 0, [], false, (tiles) => tiles.setSheets(sheets));
    expect(tiles.inForce().sheets).toEqual(sheets);
    // Nothing is left that was made by others.
    const { length } = FakeWorker.jobs;
    tiles.setSheets(structuredClone(sheets));
    await settle(tiles);
    expect(FakeWorker.jobs).toHaveLength(length);
  });
});

describe('a click on a building', () => {
  it('gives its ref, and where it is in the mesh that draws it', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const found = clickMiddle(tiles, ...FREIBURG)!;
    expect(found.ref).toBe(REF);
    expect(found.meshes).toHaveLength(1);
    expect(found.meshes[0]!.unit).toBe('vertex');
    expect(found.meshes[0]!.ranges).toEqual([{ ref: REF, start: 3, count: 6 }]);
    expect(tiles.running()).toBe(0);
  });

  it('finds nothing on the ground beside it', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const frame = tileFrame(tileOfUnit(...lonLatToUnit(...FREIBURG)));
    const { x, z } = tiles.toScene(frame.cx, frame.cy);
    const down = { x: 0, y: -1, z: 0 };
    expect(tiles.pick({ x: x + 3 * HALF_M, y: 400, z }, down)).toBeUndefined();
    expect(tiles.pick({ x: x + HALF_M / 2, y: 400, z }, down)?.ref).toBe(REF);
  });

  it('gives every mesh of it that shows, and none that is hidden', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    const names = () =>
      clickMiddle(tiles, ...FREIBURG)!.meshes.map(({ mesh, ranges }) => [mesh.name, ranges]);
    expect(names()).toEqual([
      ['walls', [{ ref: REF, start: 0, count: 6 }]],
      ['roofs', [{ ref: REF, start: 12, count: 6 }]],
    ]);
    // Without the near detail's buildings the tile's first ones show again.
    tiles.show('buildings', false);
    expect(names()).toEqual([['', [{ ref: REF, start: 3, count: 6 }]]]);
  });

  it('is found however far the camera is', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const frame = tileFrame(tileOfUnit(...lonLatToUnit(...FREIBURG)));
    const { x, z } = tiles.toScene(frame.cx, frame.cy);
    for (const pitch of [10, 38, 80])
      for (const far of [900, 3000, 5800, 6200, 12_000, 60_000]) {
        const [up, back] = [Math.sin((pitch * Math.PI) / 180), Math.cos((pitch * Math.PI) / 180)];
        const roof = GROUND_M + 11;
        const origin = { x, y: roof + up * far, z: z + back * far };
        const found = tiles.pick(origin, { x: 0, y: -up, z: -back });
        expect([pitch, far, found?.ref]).toEqual([pitch, far, REF]);
      }
    // Into the sky.
    expect(tiles.pick({ x, y: 400, z }, { x: 0, y: 0.6, z: 0.8 })).toBeUndefined();
  });

  // The rules and a patch allow of 1,200 m, and of 250 floors of 20 m.
  it.each([12, 390, 1200, 5000])('is found at the top of one of %i m', async (topM) => {
    FakeWorker.topM = topM;
    const tiles = await tilesAt(...FREIBURG);
    const frame = tileFrame(tileOfUnit(...lonLatToUnit(...FREIBURG)));
    const { x, z } = tiles.toScene(frame.cx, frame.cy);
    const level = { x: 0, y: 0, z: -1 };
    const y = GROUND_M + topM;
    expect(tiles.pick({ x, y: y - 5, z: z + 900 }, level)?.ref).toBe(REF);
    expect(tiles.pick({ x, y: y + 5, z: z + 900 }, level)).toBeUndefined();
  });
});

describe('a tile that the browser has stored', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is asked of a worker at once, and of the network not at all', async () => {
    emptyStore();
    const settings = { select: 'levels', detail: 1, useCache: true } as const;
    const send = vi.spyOn(FakeWorker.prototype, 'postMessage');
    const asked: string[] = [];
    const first = await tilesAt(...FREIBURG, settings, 0, asked);
    expect(asked.length).toBeGreaterThan(5);
    const jobs = send.mock.calls.map(
      ([job]) =>
        job as unknown as Parameters<typeof nearKeys>[2] &
          Parameters<typeof viewKey>[2] & {
            type: string;
            tile: Tile;
            level: 'L2';
            detail: string;
            texturePx?: number;
            useCache: boolean;
          },
    );
    send.mockRestore();
    expect(new Set(jobs.map(({ type }) => type))).toEqual(new Set(['build', 'coarse', 'detail']));
    // The keys that the jobs would store by, from what the page tells them.
    for (const job of jobs) {
      expect(job.useCache).toBe(true);
      const { type, tile, texturePx = 256 } = job;
      const level = type === 'coarse' ? job.level : job.detail === 'near' ? 'L1' : 'L1-plain';
      const keys =
        type === 'detail'
          ? await nearKeys(tile, job, job)
          : [await viewKey(level, tile, job, texturePx)];
      for (const key of keys!) memory.stores.get('index')!.rows.set(key!, { key });
    }
    const again: string[] = [];
    const second = await tilesAt(...FREIBURG, settings, 0, again);
    expect(again).toEqual([]);
    const names = (tiles: Tiles) =>
      tiles.report().tiles.map(({ tile, level }) => `${level} ${tile}`);
    expect(names(second)).toEqual(names(first));
  });
});

describe('the zoom-14 tiles that the boxes of a coarse tile are made of', () => {
  afterEach(() => vi.unstubAllGlobals());
  interface Job extends Basis {
    type: string;
    tile: Tile;
    level: 'L2';
    detail: string;
    texturePx?: number;
    children?: Tile[];
    beside?: Tile[];
  }
  /** Opens the page at a place: its jobs, what it fetched, and what each `L2` tile was made of last. */
  const visit = async (more: Partial<Settings> = {}, southM = 1500) => {
    const send = vi.spyOn(FakeWorker.prototype, 'postMessage');
    const asked: string[] = [];
    const settings = { select: 'levels', useCache: true, ...more } as const;
    const tiles = await tilesAt(...FREIBURG, settings, southM, asked, true);
    // Once all is there, what would come out better is made again, one tile after the other.
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(300);
      tiles.tick(performance.now());
    }
    await settle(tiles);
    const jobs = send.mock.calls.map(([job]) => job as unknown as Job);
    send.mockRestore();
    const made = new Map<string, unknown>();
    for (const { type, level, tile, children, beside } of jobs)
      if (type === 'coarse' && level === 'L2') made.set(tileKey(tile), { children, beside });
    return { tiles, jobs, asked, made };
  };

  it('are those of the first visit on a second, and nothing is fetched', async () => {
    emptyStore();
    const first = await visit();
    const all = [...first.made.values()] as { children: Tile[]; beside: Tile[] }[];
    expect(all.some(({ children }) => children.length > 0)).toBe(true);
    expect(all.some(({ beside }) => beside.length > 0)).toBe(true);
    // Every one that was fetched, whenever it came.
    const fetched = new Set(first.asked.filter((name) => name.startsWith('buildings 14/')));
    const used = new Set(
      all.flatMap(({ children }) => children.map((tile) => `buildings ${tileKey(tile)}`)),
    );
    expect(used).toEqual(fetched);
    // The jobs' tiles are stored.
    for (const job of first.jobs) {
      const { type, detail, tile, texturePx = 256 } = job;
      const level = type === 'coarse' ? job.level : detail === 'near' ? 'L1' : 'L1-plain';
      const key = (await viewKey(level, tile, job, texturePx))!;
      memory.stores.get('index')!.rows.set(key, { key });
    }
    const second = await visit();
    expect(second.asked).toEqual([]);
    expect(second.made).toEqual(first.made);
    // At once: no tile is made a second time for them.
    const names = second.jobs.map(({ type, tile }) => `${type} ${tileKey(tile)}`);
    expect(new Set(names).size).toBe(names.length);
    expect(first.tiles.report().store.facts).toMatchObject({ stored: fetched.size, refused: 0 });
  });

  it('are those at hand alone where nothing is stored', async () => {
    emptyStore();
    // Straight down: few enough tiles for the reader to hold them all.
    const { asked, made } = await visit({ useCache: false }, 0);
    expect(asked.length).toBeGreaterThan(0);
    expect([...made.values()].some((of) => (of as { children: Tile[] }).children.length)).toBe(
      true,
    );
    expect(memory.writes).toBe(0);
  });
});

describe('what goes wrong with the browser’s store', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is said once for each cause, and counted', async () => {
    emptyStore();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const tiles = await tilesAt(...FREIBURG, { useCache: true });
    const hear = (causes: string[]) =>
      (tiles as unknown as { received(worker: unknown, message: unknown): void }).received(
        undefined,
        {
          type: 'store',
          id: 1,
          news: { stored: 0, read: 1, missed: 2, refused: 1, skipped: 1, causes },
        },
      );
    const { store } = tiles.report();
    for (const cause of ['the disk is full', 'the disk is full', 'too slow', 'the disk is full'])
      hear([cause]);
    expect(warned.mock.calls.map(([text]) => String(text))).toEqual([
      expect.stringContaining('the disk is full'),
      expect.stringContaining('too slow'),
    ]);
    expect(tiles.report().store.tiles).toEqual({
      stored: store.tiles.stored,
      ...{ read: 4, missed: 8, refused: 4, skipped: 4, causes: ['the disk is full', 'too slow'] },
    });
    warned.mockRestore();
  });
});

describe('Clear', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('has the page forget the kept buildings once the store is empty, and not before', async () => {
    emptyStore();
    const tiles = await tilesAt(...FREIBURG, { useCache: true }, 0, [], true);
    const { facts } = tiles as unknown as { facts: { has(tile: Tile): boolean } };
    const home = tileOfUnit(...lonLatToUnit(...FREIBURG));
    await tiles.fetcher.get('buildings', home);
    await settle(tiles);
    expect(facts.has(home)).toBe(true);
    const send = vi.spyOn(FakeWorker.prototype, 'postMessage');
    const cleared = tiles.cache('clear');
    const [{ id }] = send.mock.calls.at(-1) as unknown as [{ id: number }];
    send.mockRestore();
    expect(facts.has(home)).toBe(true);
    (tiles as unknown as { received(worker: unknown, message: unknown): void }).received(
      undefined,
      { type: 'cache', id, stats: { tiles: 0, bytes: 0 } },
    );
    expect(await cleared).toEqual({ tiles: 0, bytes: 0 });
    expect(facts.has(home)).toBe(false);
  });
});

describe('a change of the rules', () => {
  const sheets = { world: { ...structuredClone(worldSheet), 'height.default': 14 } };

  it('keeps what was drawn, and moves it with the anchor', async () => {
    const tiles = await tilesAt(...FREIBURG);
    tiles.setSheets(sheets);
    await settle(tiles);
    expect(tiles.lastChange).toMatchObject({ tiles: 9, kept: 0 });
    expect(tiles.lastChange!.ms).toBeGreaterThan(0);
    expect(tiles.beforeRoot.children).toHaveLength(9);
    tiles.follow(3000, -ANCHOR_RANGE_M);
    const of = (root: Object3D) =>
      root.children.map(({ position, scale }) => [...position, ...scale].join()).sort();
    expect(of(tiles.beforeRoot)).toEqual(of(tiles.root));
  });

  it('is over once the tiles it waits for are let go', async () => {
    const tiles = await tilesAt(...FREIBURG);
    FakeWorker.hangs = true;
    tiles.setSheets(sheets);
    expect(tiles.lastChange!.ms).toBeUndefined();
    tiles.see(seen(FREIBURG[0] + 1, FREIBURG[1], 500));
    await vi.advanceTimersByTimeAsync(300);
    tiles.tick(performance.now());
    expect(tiles.lastChange!.ms).toBeGreaterThan(0);
  });

  it('puts new near detail in the place of the old', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    const count = () => {
      let meshes = 0;
      tiles.root.traverse((object) => (meshes += Number(object instanceof Mesh)));
      return [meshes, tiles.parts.size];
    };
    const polygon: [number, number][] = [
      [7, 47],
      [9, 47],
      [9, 49],
      [7, 49],
    ];
    const levels = { 'height.default': { from: 'N', to: 'N' } } as const;
    const nearOnly = (height: number): Sheets => ({
      world: worldSheet,
      region: { name: 'near only', polygon, sheet: { 'height.default': height }, levels },
    });
    tiles.setSheets(nearOnly(10));
    await settle(tiles);
    tiles.clearBefore();
    const before = count();
    tiles.setSheets(nearOnly(14));
    await settle(tiles);
    expect(tiles.lastChange).toMatchObject({ tiles: 0, kept: 9 });
    expect(count()).toEqual(before);
  });
});

describe('the ground of a coarse tile', () => {
  /** The missing shares that each coarse tile's shader has, by the tile's name. */
  const sharesIn = (tiles: Tiles) => {
    const found: Record<string, number[]> = {};
    tiles.root.traverse((object) => {
      const material = (object as Mesh).material as Material | undefined;
      if (!material || !tiles.parts.has(object)) return;
      const shader = { vertexShader: '', fragmentShader: '', uniforms: {} };
      material.onBeforeCompile(shader as never, undefined as never);
      const { globeMissing } = shader.uniforms as { globeMissing?: { value: number[] } };
      if (globeMissing) found[object.parent!.position.toArray().join()] = globeMissing.value;
    });
    return found;
  };
  const SHEETS = worldSheet['urban.built-missing'];
  /** The tiles round a place, in the order of the times they take. */
  const arrived = async (takes: (tile: Tile) => number) => {
    FakeWorker.takes = takes;
    const tiles = await tilesAt(...FREIBURG, { select: 'levels' }, 1500);
    FakeWorker.takes = undefined;
    return tiles;
  };

  it('is told of the zoom-14 tiles in it that are at hand, for its boxes', async () => {
    const asked: { level: string; tile: Tile; children: Tile[] }[] = [];
    const send = vi.spyOn(FakeWorker.prototype, 'postMessage');
    const here = vi.spyOn(Fetcher.prototype, 'has').mockReturnValue(true);
    await tilesAt(...FREIBURG, { select: 'levels' }, 1500);
    for (const [job] of send.mock.calls)
      if (job.type === 'coarse') asked.push(job as unknown as (typeof asked)[number]);
    send.mockRestore();
    here.mockRestore();
    const finest = asked.filter(({ level }) => level === 'L2');
    expect(finest.length).toBeGreaterThan(0);
    for (const { tile, children } of finest) {
      expect(children).toHaveLength(16);
      expect(children.every(({ x, y }) => x >> 2 === tile.x && y >> 2 === tile.y)).toBe(true);
    }
  });

  it('is refined to the same numbers in any order of arrival, and by no job', async () => {
    const send = vi.spyOn(FakeWorker.prototype, 'postMessage');
    /** The coarse tiles asked for since the last time: refining asks for none a second time. */
    const asked = () => {
      const jobs = send.mock.calls.map(([job]) => job as unknown as { type: string; tile: Tile });
      send.mockClear();
      return jobs
        .filter(({ type }) => type === 'coarse')
        .map(({ tile: { z, x, y } }) => `${z}/${x}/${y}`);
    };
    // The coarse tiles first, then the zoom-14 tiles one after the other.
    const one = await arrived(({ z, x, y }) => (z < 14 ? 1 : 100 + ((x * 3 + y) % 7) * 40));
    const first = asked();
    expect(new Set(first).size).toBe(first.length);
    const shares = sharesIn(one);
    const all = Object.values(shares).flat();
    expect(all.some((share) => share > 0 && share !== SHEETS)).toBe(true);
    expect(all.filter((share) => share === SHEETS).length).toBeGreaterThan(100);
    // The other way round.
    const other = await arrived(({ z, x, y }) => (z < 14 ? 900 : 400 - ((x * 3 + y) % 7) * 40));
    expect(sharesIn(other)).toEqual(shares);
    const second = asked();
    expect(second.length).toBeGreaterThan(0);
    expect(new Set(second).size).toBe(second.length);
    send.mockRestore();
  });

  it('takes a new rule for what is missing without a job, and keeps what is measured', async () => {
    const tiles = await arrived(() => 1);
    const before = Object.values(sharesIn(tiles)).flat();
    FakeWorker.jobs = [];
    tiles.setSheets({ world: { ...worldSheet, 'urban.built-missing': 0.9 } });
    await settle(tiles);
    expect(FakeWorker.jobs).toEqual([]);
    const after = Object.values(sharesIn(tiles)).flat();
    before.forEach((share, i) => {
      if (share !== SHEETS && share > 0) expect(after[i]).toBe(share);
    });
    expect(after.filter((share) => share === 0.9).length).toBeGreaterThan(100);
  });

  it('is of no matter to the near detail, which is not built again for that rule', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    expect(tiles.report().tiles.some(({ level }) => level === 'N')).toBe(true);
    FakeWorker.jobs = [];
    tiles.setSheets({ world: { ...worldSheet, 'urban.built-missing': 0.9 } });
    await settle(tiles);
    expect(FakeWorker.jobs).toEqual([]);
  });

  it('knows no more tiles than it is to, and forgets the farthest', async () => {
    const known = new Map(
      [1, 50, 2, 16383, 9].map((x) => [`14/${x}/5`, { tile: { z: 14, x, y: 5 } }]),
    );
    const span = WORLD / 2 ** 14;
    // Round the world from the last tile to the first is a step.
    keepNearest(known, { ux: 0.5 * span, uy: 5.5 * span }, 3);
    expect([...known.keys()]).toEqual(['14/1/5', '14/2/5', '14/16383/5']);

    const tiles = await arrived(() => 1);
    const { known: own } = tiles as unknown as {
      known: Map<string, { tile: Tile; built: number }>;
    };
    const here = [...own.keys()];
    expect(here.length).toBeGreaterThan(0);
    for (let i = 0; i < KNOWN_MOST; i++)
      own.set(`14/${i}/0`, { tile: { z: 14, x: i, y: 0 }, built: 0 });
    // A new height: the tiles are built again and join again.
    tiles.setSheets({ world: { ...worldSheet, 'height.default': 14 } });
    await settle(tiles);
    expect(own.size).toBe(KNOWN_MOST);
    for (const key of here) expect(own.has(key)).toBe(true);
  });
});

describe('a patch that changes a shape', () => {
  const tall = (height: number): PatchFile => ({
    header: { id: 'a', date: '2026-12-01' } as unknown as PatchFile['header'],
    patches: [{ ref: REF, anchor: [...FREIBURG], set: { height } }],
    rejected: [],
  });
  const home = tileOfUnit(...lonLatToUnit(...FREIBURG));
  /** The jobs that are sent for a change, by kind, with their tiles. */
  const jobsOf = async (tiles: Tiles, change: () => void) => {
    const send = vi.spyOn(FakeWorker.prototype, 'postMessage');
    change();
    await settle(tiles);
    const jobs = send.mock.calls.map(
      ([job]) => job as unknown as { type: string; tile: Tile; patches?: { hash: string } },
    );
    send.mockRestore();
    return jobs;
  };

  it('has its tile and the eight round it built again, and no other', async () => {
    const tiles = await tilesAt(...FREIBURG, { far: 2, detail: 1 });
    const { sheets } = tiles;
    const jobs = await jobsOf(tiles, () => tiles.setSheets(sheets, patchSet([tall(30)])));
    const built = jobs.filter(({ type }) => type === 'build');
    expect(tiles.lastChange).toMatchObject({ tiles: 9, kept: 16 });
    expect(built).toHaveLength(9);
    for (const { tile } of built)
      expect(Math.max(Math.abs(tile.x - home.x), Math.abs(tile.y - home.y))).toBeLessThanOrEqual(1);
    expect(new Set(jobs.map(({ patches }) => patches?.hash)).size).toBe(1);
    expect(jobs[0]!.patches!.hash).toMatch(/^[0-9a-f]{8}$/);
    // The near detail too, once.
    expect(jobs.filter(({ type }) => type === 'detail')).toHaveLength(1);
    // The same patches once more reach nothing.
    expect(await jobsOf(tiles, () => tiles.setSheets(sheets, patchSet([tall(30)])))).toEqual([]);
    // Taken away, they are built as they were.
    const back = await jobsOf(tiles, () => tiles.setSheets(sheets, patchSet([])));
    expect(back.filter(({ type }) => type === 'build')).toHaveLength(9);
    expect(back.every(({ patches }) => patches === undefined)).toBe(true);
    expect(tiles.report().patches).toBeUndefined();
  });

  it('has the near detail of a tile two off built again, whose margin it may be in', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    const patched = (x: number, set: PatchFile['patches'][number]['set']) => {
      const file = tall(30);
      const anchor: [number, number] = [FREIBURG[0] + (x * 360) / 2 ** 14, FREIBURG[1]];
      return patchSet([{ ...file, patches: [{ ref: REF, anchor, set }] }]);
    };
    const { sheets } = tiles;
    const made = async (patches: ReturnType<typeof patchSet>) =>
      (await jobsOf(tiles, () => tiles.setSheets(sheets, patches)))
        .filter(({ type }) => type === 'detail')
        .map(({ patches }) => patches?.hash);
    expect(await made(patched(3, { height: 30 }))).toEqual([]);
    expect(await made(patched(2, { wallColour: '#112233' }))).toEqual([]);
    const [hash, ...more] = await made(patched(2, { height: 30 }));
    expect(more).toEqual([]);
    expect(hash).toMatch(/^[0-9a-f]{8}$/);
    expect(await made(patchSet([]))).toEqual([undefined]);
  });

  it('reaches the coarse tiles that have boxes, and none of those farther out', async () => {
    const tiles = await tilesAt(...FREIBURG, { select: 'levels' }, 1500);
    const jobs = await jobsOf(tiles, () => tiles.setSheets(tiles.sheets, patchSet([tall(30)])));
    const coarse = jobs.filter(({ type }) => type === 'coarse');
    expect(coarse.length).toBeGreaterThan(0);
    for (const { tile } of coarse) expect(tile.z).toBe(12);
    const near = ({ x, y }: Tile) =>
      Math.max(Math.abs(x - (home.x >> 2)), Math.abs(y - (home.y >> 2))) <= 1;
    expect(coarse.every(({ tile }) => near(tile))).toBe(true);
  });
});

describe('what goes wrong with an answer', () => {
  const home = tileKey(tileOfUnit(...lonLatToUnit(...FREIBURG)));
  const errorsOf = (tiles: Tiles) =>
    tiles.report().tiles.flatMap(({ tile, error }) => (error ? [`${tile} ${error}`] : []));
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => void vi.restoreAllMocks());

  it('fails that tile, and its worker goes on with the next', async () => {
    vi.spyOn(TileLayers.prototype, 'make').mockImplementationOnce(() => {
      throw new TypeError('no such attribute');
    });
    const tiles = await tilesAt(...FREIBURG);
    expect(errorsOf(tiles)).toEqual([`${home} TypeError: no such attribute`]);
    expect(tiles.report().tiles.filter(({ drawn }) => drawn)).toHaveLength(8);
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(300);
      tiles.tick(performance.now());
    }
    expect(errorsOf(tiles)).toEqual([]);
    expect(tiles.report().tiles.filter(({ drawn }) => drawn)).toHaveLength(9);
  });

  it('ends a job at once where its worker breaks, or its answer cannot be read', async () => {
    const tiles = await tilesAt(...FREIBURG);
    FakeWorker.hangs = true;
    tiles.enter(8.6821, 50.1109);
    tiles.see(seen(8.6821, 50.1109, 500));
    await vi.advanceTimersByTimeAsync(300);
    tiles.tick(performance.now());
    await vi.advanceTimersByTimeAsync(300);
    tiles.tick(performance.now());
    const [one, two] = FakeWorker.all;
    one!.onerror!({ message: 'out of memory' });
    two!.onmessageerror!();
    expect(errorsOf(tiles).map((line) => line.slice(line.indexOf(' ') + 1))).toEqual([
      'its worker broke: out of memory',
      'its worker broke: an answer that cannot be read',
    ]);
    expect(FakeWorker.all).toHaveLength(2);
    expect(FakeWorker.all).not.toContain(one);
    FakeWorker.hangs = false;
    for (let i = 0; i < 40; i++) {
      await vi.advanceTimersByTimeAsync(300);
      tiles.tick(performance.now());
    }
    expect(errorsOf(tiles)).toEqual([]);
  });

  it('is said where the workers’ code does not load, and does not go round in circles', async () => {
    let made = 0;
    const tiles = new Tiles(
      { world: structuredClone(worldSheet) },
      {
        ...{
          select: 'rings',
          near: 1,
          far: 1,
          detail: 0,
          release: 'test',
          useCache: false,
          workers: 2,
        },
        ...{ layers: [...detailLayers], cells: 160, landCover: false, crowns: 'kit' },
      },
      () => {
        made++;
        const worker = new FakeWorker();
        worker.postMessage = () => {};
        queueMicrotask(() => worker.onerror?.({ message: '' }));
        return worker as unknown as Worker;
      },
    );
    tiles.fetcher.fetch = () => Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(made).toBe(2);
    tiles.enter(...FREIBURG);
    tiles.see(seen(...FREIBURG, 500));
    await settle(tiles);
    expect(errorsOf(tiles)).toHaveLength(9);
    expect(errorsOf(tiles)[0]).toContain('its worker broke: its code did not load');
    expect(made).toBeLessThanOrEqual(2 + 9 * 4);
  });
});

describe('the worker that keeps the city of the near detail', () => {
  const home = tileKey(tileOfUnit(...lonLatToUnit(...FREIBURG)));
  /** Those that were given a job, or told to forget. */
  const who = (what: string) => FakeWorker.all.filter(({ had }) => had.includes(what));
  const wait = async (tiles: Tiles, times = 10) => {
    for (let i = 0; i < times; i++) {
      await vi.advanceTimersByTimeAsync(300);
      tiles.tick(performance.now());
    }
  };
  /** The place so many tiles to the east. */
  const east = (n: number): [number, number] => {
    const [ux, uy] = lonLatToUnit(...FREIBURG);
    const { lon, lat } = unitToLonLat(ux + n * (WORLD / 2 ** 14), uy);
    return [lon, lat];
  };

  it('is told of, and is the last to get other work', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1, workers: 3 });
    expect(tiles.report().kept).toEqual({ tile: home, bytes: 5, used: false });
    const [keeper] = who(`detail ${home}`);
    for (const worker of FakeWorker.all) worker.had = [];
    // Two tiles to build beside it, and three workers: it stays free for an edit.
    FakeWorker.hangs = 'build';
    const { tile } = tiles.report().tiles.find(({ tile }) => tile !== home)!;
    const { plan } = tiles as unknown as {
      plan: { drop(name: string): void; reconsider(): void };
    };
    const other = tiles.report().tiles.findLast(({ tile }) => tile !== home)!.tile;
    for (const key of [tile, other]) plan.drop(`L1 ${key}`);
    plan.reconsider();
    await wait(tiles);
    expect(FakeWorker.all.flatMap(({ had }) => had).sort()).toEqual(
      [`build ${tile}`, `build ${other}`].sort(),
    );
    expect(keeper!.had).toEqual([]);
  });

  it.each([
    [3, 'first'],
    [3, 'last'],
    [2, 'first'],
    [2, 'last'],
  ] as const)(
    'builds the near detail of a rule that reaches all tiles: of %i workers, its tile %s',
    async (workers, order) => {
      const tiles = await tilesAt(...FREIBURG, { detail: 1, workers });
      const [keeper] = who(`detail ${home}`);
      for (const worker of FakeWorker.all) worker.had = [];
      // The tiles take unlike times, so that each worker is once the first to be free.
      const takes = (tile: Tile) => 400 + 370 * ((tile.x * 5 + tile.y * 3) % 7);
      FakeWorker.takes = (tile) =>
        tileKey(tile) === home ? (order === 'first' ? 10 : 6000) : takes(tile);
      const at = tiles.report().tiles.length;
      expect(at).toBeGreaterThan(workers + 1);
      const [west, south] = [unitToLonLat(0, WORLD), unitToLonLat(WORLD, 0)];
      const polygon: [number, number][] = [
        [west.lon, -80],
        [south.lon, -80],
        [south.lon, 80],
        [west.lon, 80],
      ];
      tiles.setSheets({
        ...tiles.sheets,
        region: { name: 'r', polygon, sheet: { 'height.default': 30 } },
      });
      await settle(tiles);
      expect(FakeWorker.all.flatMap(({ had }) => had).length).toBeGreaterThan(at);
      expect(who(`detail ${home}`)).toEqual([keeper]);
      expect(who(`forget ${home}`)).toEqual([]);
      expect(tiles.report().kept?.used).toBe(true);
    },
  );

  it('builds it too where two jobs come before it, for two workers', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1, workers: 2 });
    const [keeper] = who(`detail ${home}`);
    const { plan } = tiles as unknown as {
      plan: { drop(name: string): void; reconsider(): void; redo(slot: unknown): void } & {
        slots: Map<string, unknown>;
      };
    };
    for (const worker of FakeWorker.all) worker.had = [];
    const others = tiles.report().tiles.filter(({ tile }) => tile !== home);
    const [one, two] = others.map(({ tile }) => tile);
    // The other worker is the first to be free again.
    FakeWorker.takes = (tile) => (tileKey(tile) === one ? 300 : 3000);
    for (const key of [one, two]) plan.drop(`L1 ${key}`);
    plan.reconsider();
    tiles.tick(performance.now());
    plan.redo(plan.slots.get(`N ${home}`));
    await settle(tiles);
    expect(FakeWorker.all.every(({ had }) => had.some((what) => what.startsWith('build ')))).toBe(
      true,
    );
    expect(who(`detail ${home}`)).toEqual([keeper]);
    expect(tiles.report().kept?.used).toBe(true);
  });

  it('is not told of where it keeps nothing', async () => {
    FakeWorker.keptBytes = 0;
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    expect(tiles.report().near).toMatchObject([{ state: 'done' }]);
    expect(tiles.report().kept).toBeUndefined();
  });

  it('is told once the near detail is gone', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    const [keeper] = who(`detail ${home}`);
    expect(who(`forget ${home}`)).toEqual([]);
    const { plan } = tiles as unknown as { plan: { drop(name: string): void } };
    plan.drop(`N ${home}`);
    expect(who(`forget ${home}`)).toEqual([keeper]);
    expect(tiles.report().kept).toBeUndefined();
  });

  it('is told once another tile is the near one, though the near detail is still drawn', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1, far: 2 });
    const next = tileKey(tileOfUnit(...lonLatToUnit(...east(1))));
    const [keeper] = who(`detail ${home}`);
    // The other one's cannot start: its tile does not come.
    FakeWorker.hangs = true;
    tiles.see(seen(...east(1), 500));
    await wait(tiles);
    expect(who(`forget ${home}`)).toEqual([keeper]);
    FakeWorker.hangs = false;
    // One that is seen from above alone stays: the camera may come down again.
    const again = await tilesAt(...FREIBURG, { select: 'levels', detail: 1 });
    expect(again.report().kept).toBeDefined();
    again.see(seen(...FREIBURG, 9000));
    await settle(again);
    expect(again.report().near).toEqual([]);
    expect(again.report().kept?.tile).toBe(home);
    expect(next).not.toBe(home);
  });

  it('is told when another worker builds the next one, which is right all the same', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    const [keeper] = who(`detail ${home}`);
    const { plan } = tiles as unknown as {
      plan: { host: { start(...args: unknown[]): void }; slots: Map<string, unknown> };
    };
    const other = FakeWorker.all.find((worker) => worker !== keeper)!;
    plan.host.start(other, 999, plan.slots.get(`N ${home}`));
    expect(keeper!.had.at(-1)).toBe(`forget ${home}`);
    expect(other.had.at(-1)).toBe(`detail ${home}`);
  });

  it('is not told when it is gone itself', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    const [keeper] = who(`detail ${home}`);
    keeper!.had = [];
    (tiles as unknown as { renewWorker(worker: unknown): void }).renewWorker(keeper);
    expect(tiles.report().kept).toBeUndefined();
    tiles.enter(...FREIBURG);
    expect(keeper!.had).toEqual([]);
  });
});

describe('a server that does not answer', () => {
  it('is in the report, by the clock of the day, and the panel hears of it', async () => {
    vi.setSystemTime(new Date(2026, 11, 29, 14, 3, 5));
    let isAway = true;
    const tiles = new Tiles(
      { world: structuredClone(worldSheet) },
      {
        ...{ select: 'rings', near: 1, far: 1, detail: 0, release: 'test', useCache: false },
        ...{ workers: 2, layers: [...detailLayers], cells: 160, landCover: false, crowns: 'kit' },
      },
      () => new FakeWorker() as unknown as Worker,
    );
    tiles.fetcher.fetch = ({ theme }) =>
      isAway && theme === 'buildings'
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 });
    tiles.enter(...FREIBURG);
    tiles.see(seen(...FREIBURG, 500));
    tiles.tick(performance.now());
    const began = Date.now();
    const heard = vi.fn();
    tiles.onChange = heard;
    await vi.advanceTimersByTimeAsync(10);
    expect(heard).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    const [away, ...others] = tiles.report().away;
    expect(others).toEqual([]);
    expect(away).toMatchObject({ theme: 'buildings', reason: 'Failed to fetch' });
    expect(Math.abs(away!.since - began)).toBeLessThan(20);
    isAway = false;
    await settle(tiles);
    expect(tiles.report().away).toEqual([]);
  });
});

describe('an archive that was called gone', () => {
  it('has the view made whole once it is back, and the panel hears of it', async () => {
    const heard = vi.spyOn(Fetcher.prototype, 'whenBack');
    const tiles = new Tiles(
      { world: structuredClone(worldSheet) },
      {
        ...{ select: 'rings', near: 1, far: 1, detail: 0, release: 'test', useCache: false },
        ...{ workers: 2, layers: [...detailLayers], cells: 160, landCover: false, crowns: 'kit' },
      },
      () => new FakeWorker() as unknown as Worker,
    );
    const errorsOf = (of: Tiles) => of.report().tiles.flatMap(({ error }) => error ?? []);
    let isGone = true;
    tiles.fetcher.fetch = () =>
      isGone
        ? Promise.reject(Object.assign(new Error('it is gone'), { permanent: true }))
        : Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 });
    tiles.enter(...FREIBURG);
    tiles.see(seen(...FREIBURG, 500));
    await settle(tiles);
    expect(errorsOf(tiles)).toHaveLength(9);
    isGone = false;
    const change = vi.fn();
    tiles.onChange = change;
    for (const theme of ['buildings', 'base']) heard.mock.calls[0]![0](theme);
    expect(change).toHaveBeenCalled();
    await settle(tiles);
    expect(errorsOf(tiles)).toEqual([]);
    expect(tiles.report().tiles.filter(({ drawn }) => drawn)).toHaveLength(9);
    heard.mockRestore();
  });
});

describe('a tile whose roads did not come', () => {
  it('is drawn, and asked for again until it is whole', async () => {
    FakeWorker.short = true;
    const tiles = await tilesAt(...FREIBURG);
    const shorts = () => tiles.report().tiles.filter(({ short }) => short);
    expect(shorts()).toHaveLength(9);
    expect(FakeWorker.whole).toEqual([]);
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(300);
      tiles.tick(performance.now());
      expect(tiles.report().tiles.filter(({ drawn }) => drawn)).toHaveLength(9);
    }
    await settle(tiles);
    expect(shorts()).toEqual([]);
    expect(FakeWorker.whole).toHaveLength(9);
  });
});

describe('a tile that lacks what is of an archive that was called gone', () => {
  // Two of them were, and `base` still is: the other came back while the tile's job was under way.
  const lacking = async (theme: string) => {
    FakeWorker.short = [theme];
    const gone = vi.spyOn(Fetcher.prototype, 'gone', 'get').mockReturnValue('"base" is gone');
    const isGone = vi.spyOn(Fetcher.prototype, 'isGone').mockImplementation((of) => of === 'base');
    const tiles = await tilesAt(...FREIBURG);
    await vi.advanceTimersByTimeAsync(10_000);
    await settle(tiles);
    gone.mockRestore();
    isGone.mockRestore();
    return tiles.report().tiles;
  };

  it('is asked for again where that one is back, though another is not', async () => {
    const tiles = await lacking('transportation');
    expect(tiles.filter(({ short }) => short)).toEqual([]);
    expect(FakeWorker.whole).toHaveLength(9);
  });

  it('waits where it is not', async () => {
    const tiles = await lacking('base');
    expect(tiles.filter(({ stays }) => stays)).toHaveLength(9);
    expect(FakeWorker.whole).toEqual([]);
  });
});

describe('the explanation of a building', () => {
  const header = { id: 'a', date: '2026-12-01', credit: 'A. Mapper', licence: 'CC0-1.0' };
  const file = (set: PatchFile['patches'][number]['set']): PatchFile => ({
    header: { ...header, source: 'Seen' } as unknown as PatchFile['header'],
    patches: [{ ref: REF, anchor: [...FREIBURG], set }],
    rejected: [],
  });

  it('names the patch file, the map and the parts', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const plain = tiles.explain(clickMiddle(tiles, ...FREIBURG)!.ref)!;
    expect(plain.explanation).toMatchObject({
      ref: REF,
      areaM2: 400,
      scope: 'world',
      parts: { total: 3, ownHeight: 2 },
      properties: { height: { value: 12, from: 'map' } },
    });
    tiles.setSheets(tiles.sheets, patchSet([file({ height: 30 })]));
    await settle(tiles);
    const { explanation, tile } = tiles.explain(REF)!;
    expect(explanation.properties.height).toMatchObject({ value: 30, from: 'patch' });
    expect(explanation.properties.height.candidates.find(({ won }) => won)).toMatchObject({
      kind: 'patch',
      origin: { id: 'a', credit: 'A. Mapper' },
    });
    expect(tile).toBe(tileKey(tileOfUnit(...lonLatToUnit(...FREIBURG))));
    expect(JSON.parse(JSON.stringify(explanation))).toEqual(explanation);
    expect(tiles.explain('way/none')).toBeUndefined();
  });

  it('is that of what is drawn, until the tile is built again', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const height = () => tiles.explain(REF)!.explanation.properties.height.value;
    FakeWorker.late = [];
    tiles.setSheets(tiles.sheets, patchSet([file({ height: 30 })]));
    expect(height()).toBe(12);
    // A second change before the first has shown.
    tiles.setSheets(tiles.sheets, patchSet([file({ height: 40 })]));
    expect(height()).toBe(12);
    const held = FakeWorker.late;
    FakeWorker.late = undefined;
    held.forEach((deliver) => deliver());
    await settle(tiles);
    expect(height()).toBe(40);
  });

  it('is that of the near detail, which is painted later than the tile under it', async () => {
    const tiles = await tilesAt(...FREIBURG, { far: 2, detail: 1 });
    const colour = () => {
      const { explanation, rebuilding } = tiles.explain(REF)!;
      return [explanation.properties.roofColour.from, rebuilding];
    };
    const [before] = colour();
    expect(before).not.toBe('patch');
    expect(colour()).toEqual([before, undefined]);
    // No worker answers: the tile is painted on the page, its near detail waits to be built.
    FakeWorker.hangs = true;
    tiles.setSheets(tiles.sheets, patchSet([file({ roofColour: '#112233' })]));
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(100);
      tiles.tick(performance.now());
    }
    expect(colour()).toEqual([before, true]);
    // Without the near detail's buildings, those of the tile are seen.
    tiles.show('buildings', false);
    expect(colour()).toEqual(['patch', undefined]);
    tiles.show('buildings', true);
    expect(colour()).toEqual([before, true]);
  });

  it('is that of the rules a tile was made by, where it joins after the next change', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const roof = () => {
      const { explanation, rebuilding } = tiles.explain(REF)!;
      const { height, roofColour } = explanation.properties;
      return [height.value, roofColour.from === 'patch' ? roofColour.value : '', rebuilding];
    };
    const late: (() => void)[] = (FakeWorker.late = []);
    const wait = async (ticks: number) => {
      for (let i = 0; i < ticks; i++) {
        await vi.advanceTimersByTimeAsync(20);
        tiles.tick(performance.now());
      }
    };
    const change = (height: number, roofColour: string) =>
      tiles.setSheets(tiles.sheets, patchSet([file({ height, roofColour })]));
    change(30, '#112233');
    await wait(5);
    expect(late.length).toBeGreaterThan(0);
    // They came and wait to join, one a frame, when the next change is made.
    late.splice(0).forEach((deliver) => deliver());
    change(40, '#445566');
    await wait(40);
    // What it was made by, colours included.
    expect(roof()).toEqual([30, '#112233', true]);
    FakeWorker.late = undefined;
    late.splice(0).forEach((deliver) => deliver());
    await settle(tiles);
    expect(roof()).toEqual([40, '#445566', undefined]);
  });

  it('follows a change of colours once it is painted', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const colour = () => tiles.explain(REF)!.explanation.properties.roofColour.from;
    const before = colour();
    tiles.setSheets(tiles.sheets, patchSet([file({ roofColour: '#112233' })]));
    expect(colour()).toBe(before);
    await settle(tiles);
    expect(colour()).toBe('patch');
  });
});

describe('a change of colours alone', () => {
  const blue: Sheets = { world: { ...worldSheet, 'roof.colour': { '#2255cc': 1 } } };
  /** What draws each tile's buildings: its geometry, and its rows. */
  const drawn = (tiles: Tiles) =>
    tiles.root.children.map((group) => {
      const mesh = group.children.find(
        (child) =>
          (child as Mesh).geometry.getAttribute('position').itemSize === 3 && child.userData.ids,
      ) as Mesh;
      const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' };
      (mesh.material as MeshBasicMaterial).onBeforeCompile(shader as never, undefined as never);
      const { paintRows } = shader.uniforms as { paintRows: { value: DataTexture } };
      return { geometry: mesh.geometry, rows: [...(paintRows.value.image.data as Float32Array)] };
    });

  it('paints the tiles anew and sends no job', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const before = drawn(tiles),
      jobs = FakeWorker.jobs.length;
    tiles.setSheets(blue);
    expect(tiles.lastChange).toMatchObject({ tiles: 0, kept: 9, painted: 9 });
    expect(tiles.lastChange!.ms).toBeUndefined();
    for (let i = 0; i < 9; i++) tiles.tick(performance.now() + i);
    expect(tiles.lastChange).toMatchObject({ buildings: 9 });
    expect(tiles.lastChange!.ms).toBeDefined();
    expect(FakeWorker.jobs).toHaveLength(jobs);
    const after = drawn(tiles);
    after.forEach(({ geometry, rows }, i) => {
      expect(geometry).toBe(before[i]!.geometry);
      expect(rows).not.toEqual(before[i]!.rows);
    });
    // The click tells the rule.
    const { pick } = clickMiddle(tiles, ...FREIBURG)!;
    expect(pick.why.roofColour).toMatchObject({ value: '#2255cc', rule: 'roof.colour' });
    expect(tiles.hasBefore).toBe(false);
  });

  it('takes a few milliseconds of a frame', async () => {
    const tiles = await tilesAt(...FREIBURG);
    // Each look at the clock is a millisecond later.
    let now = 1e6;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => ++now);
    tiles.setSheets(blue);
    let frames = 0;
    for (; tiles.lastChange!.ms === undefined; frames++) {
      const start = now;
      tiles.tick(0);
      expect(now - start).toBeLessThan(12);
    }
    clock.mockRestore();
    expect(frames).toBeGreaterThan(3);
    expect(tiles.lastChange).toMatchObject({ buildings: 9 });
  });

  it('reaches every tile though edits come faster than the painting', async () => {
    // Too many for a step: a tile takes a few frames.
    FakeWorker.buildings = 100;
    const tiles = await tilesAt(...FREIBURG);
    const before = drawn(tiles).map(({ rows }) => String(rows));
    let now = 1e6;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 2));
    const colour = (i: number) => `#${(0x2255c0 + i).toString(16)}`;
    for (let i = 0; i < 40; i++) {
      tiles.setSheets({ world: { ...worldSheet, 'roof.colour': { [colour(i)]: 1 } } });
      tiles.tick(0);
    }
    drawn(tiles).forEach(({ rows }, i) => expect(String(rows)).not.toBe(before[i]));
    clock.mockRestore();
    FakeWorker.buildings = 1;
    // The last edit holds in the end, for a tile that was half painted when it came too.
    for (let i = 0; i < 40; i++) tiles.tick(0);
    expect(tiles.lastChange!.ms).toBeDefined();
    const last = drawn(tiles).map(({ rows }) => String(rows));
    expect(new Set(last).size).toBe(1);
    const { pick } = clickMiddle(tiles, ...FREIBURG)!;
    expect(pick.why.roofColour!.value).toBe(colour(39));
  });

  it('takes back an edit that is undone while a tile is half painted', async () => {
    FakeWorker.buildings = 100;
    const tiles = await tilesAt(...FREIBURG);
    FakeWorker.buildings = 1;
    const before = drawn(tiles).map(({ rows }) => String(rows));
    let now = 1e6;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 2));
    tiles.setSheets(blue);
    tiles.tick(0);
    tiles.setSheets({ world: structuredClone(worldSheet) });
    for (let i = 0; i < 40; i++) tiles.tick(0);
    clock.mockRestore();
    expect(tiles.lastChange!.ms).toBeDefined();
    expect(drawn(tiles).map(({ rows }) => String(rows))).toEqual(before);
  });

  it('paints a tile that joins after a patch with the patch', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const file: PatchFile = {
      header: {
        format: 'cityflows-patches',
        id: 'a',
        date: '2026-12-01',
      } as unknown as PatchFile['header'],
      patches: [{ ref: REF, anchor: [...FREIBURG], set: { roofColour: '#112233' } }],
      rejected: [],
    };
    FakeWorker.late = [];
    FakeWorker.jobs = [];
    // Tiles that are asked for before the patch, and join after it.
    const taller: Sheets = { world: { ...worldSheet, 'height.default': 14 } };
    tiles.setSheets(taller);
    await vi.advanceTimersByTimeAsync(300);
    tiles.tick(performance.now());
    tiles.setSheets(taller, patchSet([file]));
    const answers = FakeWorker.late;
    FakeWorker.late = undefined;
    for (const answer of answers) answer();
    await settle(tiles);
    expect(FakeWorker.jobs).toHaveLength(9);
    const { pick } = clickMiddle(tiles, ...FREIBURG)!;
    expect(pick.why.roofColour).toMatchObject({ value: '#112233', source: 'patch' });
    const told = () => tiles.report().patches;
    expect(told()).toMatchObject({ applied: [{ file: 'a', ref: REF }], unmatched: [], waiting: 0 });
    // And a tile that is held when a patch comes, without a job.
    const other = structuredClone(file);
    other.patches[0]!.set.roofColour = '#332211';
    tiles.setSheets(taller, patchSet([other]));
    await settle(tiles);
    expect(FakeWorker.jobs).toHaveLength(9);
    expect(clickMiddle(tiles, ...FREIBURG)!.pick.why.roofColour).toMatchObject({
      value: '#332211',
      source: 'patch',
    });
    other.patches[0]!.ref = 'way/77';
    tiles.setSheets(taller, patchSet([other]));
    expect(told()).toMatchObject({
      applied: [],
      unmatched: [{ ref: 'way/77', provisional: false }],
    });
  });

  it('sends one for the near detail, whose colours are in its vertices', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    FakeWorker.jobs = [];
    tiles.setSheets(blue);
    await settle(tiles);
    expect(FakeWorker.jobs).toEqual(['detail']);
  });

  it('reaches a tile that was asked for before it', async () => {
    const tiles = await tilesAt(...FREIBURG);
    const painted = drawn(tiles)[0]!.rows;
    FakeWorker.late = [];
    FakeWorker.jobs = [];
    tiles.setSheets({ world: { ...worldSheet, 'height.default': 14 } });
    await vi.advanceTimersByTimeAsync(300);
    tiles.tick(performance.now());
    expect(FakeWorker.jobs).toEqual(['build', 'build']);
    tiles.setSheets({ world: { ...blue.world, 'height.default': 14 } });
    const answers = FakeWorker.late;
    FakeWorker.late = undefined;
    for (const answer of answers) answer();
    await settle(tiles);
    // None was asked for twice.
    expect(FakeWorker.jobs).toHaveLength(9);
    for (const { rows } of drawn(tiles)) expect(rows).not.toEqual(painted);
  });
});

describe('the anchor', () => {
  it('takes every tile with it when it moves', async () => {
    const tiles = await tilesAt(...FREIBURG, { select: 'levels', detail: 1 }, 1500);
    const levels = tiles.report().tiles.filter(({ drawn }) => drawn);
    expect(levels.some(({ level }) => level === 'N')).toBe(true);
    expect(levels.some(({ tile }) => !tile.startsWith('14/'))).toBe(true);
    expect(tiles.follow(ANCHOR_RANGE_M - 1, 0)).toBeUndefined();
    const groups = [...tiles.root.children];
    const corner = new Vector3(500, 7, -300);
    const places = () =>
      groups.map((group) => {
        const found: Vector3[] = [];
        // Of the tile itself and of all in it, its near detail included.
        group.updateMatrixWorld(true);
        group.traverse(
          (object) => void found.push(corner.clone().applyMatrix4(object.matrixWorld)),
        );
        return found;
      });
    const before = places(),
      scales = groups.map(({ scale }) => scale.x);
    const shift = tiles.follow(3000, -ANCHOR_RANGE_M)!;
    expect(shift.scale).not.toBeCloseTo(1, 4);
    expect(tiles.root.children).toEqual(groups);
    groups.forEach(({ scale }, i) => {
      expect(scale.x / scales[i]!).toBeCloseTo(shift.scale, 9);
      expect(scale.z).toBe(scale.x);
      expect(scale.y).toBe(1);
    });
    places().forEach((found, i) =>
      found.forEach((now, k) => {
        const at = shiftPoint(shift, before[i]![k]!);
        expect(Math.hypot(now.x - at.x, now.z - at.z)).toBeLessThan(0.01);
        expect(now.y).toBe(before[i]![k]!.y);
      }),
    );
    expect(clickMiddle(tiles, ...FREIBURG)?.ref).toBe(REF);
  });

  it('holds the tiles of both sides of the antimeridian together', async () => {
    const lon = 179.995,
      lat = -16.5;
    const tiles = await tilesAt(lon, lat);
    const xs = tiles.root.children.map((group) => group.position.x);
    expect(xs).toHaveLength(9);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(6000);
    expect(clickMiddle(tiles, lon, lat)?.ref).toBe(REF);
    expect(clickMiddle(tiles, -179.99, lat)?.ref).toBe(REF);
  });

  it('goes over the antimeridian and stays on the Earth', () => {
    const scene = new SceneFrame();
    scene.anchor(179.9, 0);
    const [ux] = scene.toUnit(30_000, 0);
    expect(ux).toBeGreaterThan(WORLD);
    expect(geoOf(scene, 30_000, 0, 900).lon).toBeCloseTo(-179.83, 1);
    const shift = scene.follow(30_000, 0)!;
    expect(shift.x).toBe(30_000);
    const [now, uy] = scene.toUnit(0, 0);
    expect(now).toBeLessThan(WORLD / 100);
    expect(unitToLonLat(now, uy).lon).toBeCloseTo(-179.83, 1);
  });
});

describe('the wires of a power line', () => {
  it('know the size of the picture again after the worker', async () => {
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    const found = tiles.root.getObjectByName('power wires') as Mesh;
    const renderer = {
      getCurrentViewport: (target: Vector4) => target.set(0, 0, 1260, 900),
    } as unknown as WebGLRenderer;
    found.onBeforeRender(renderer, ...([] as unknown as [never, never, never, never, never]));
    const { viewport } = (found.material as ShaderMaterial).uniforms;
    expect((viewport!.value as Vector4).toArray()).toEqual([0, 0, 1260, 900]);
    // Nothing else is touched.
    const other = new Object3D();
    restoreWires(other);
    expect(other.onBeforeRender).toBe(Object3D.prototype.onBeforeRender);
  });
});

describe('the near detail of two tiles', () => {
  const run = async (tiles: Tiles, seconds: number) => {
    for (let i = 0; i < seconds * 4; i++) {
      await vi.advanceTimersByTimeAsync(250);
      tiles.tick(performance.now());
    }
  };

  // One job builds a tile, with all four of its quarters one after the other (detail.ts): so the unit
  // of which there is one at a time is the tile in both modes.
  it.each([['tile' as const], ['quarter' as const]])('is one job at a time (%s)', async (block) => {
    const tiles = await tilesAt(...FREIBURG, { block, workers: 4 });
    FakeWorker.hangs = 'detail';
    tiles.setDetail(2);
    await run(tiles, 10);
    expect(FakeWorker.near).toHaveLength(1);
    expect(FakeWorker.near[0]!.quarters?.toSorted()).toEqual(
      block === 'quarter' ? [0, 1, 2, 3] : undefined,
    );
    expect(tiles.report().near.map(({ state }) => state)).toEqual(['building', 'queued']);
  });

  it('is said to have failed, with the reason, where its worker fell silent twice', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tiles = await tilesAt(...FREIBURG);
    FakeWorker.hangs = 'detail';
    tiles.setDetail(1);
    await run(tiles, 130);
    const home = tileKey(tileOfUnit(...lonLatToUnit(...FREIBURG)));
    const report = tiles.report();
    const reason = 'stopped: no answer for 60 s';
    expect(FakeWorker.near).toHaveLength(2);
    expect(report.near).toEqual([{ tile: home, state: 'failed', reason }]);
    expect(report.tiles.find(({ tile }) => tile === home)).toMatchObject({
      detailState: 'failed',
      detailError: reason,
    });
    // The page is at rest, and says what is missing.
    expect(report.detailPending).toBe(0);
    expect(nearLine(report)).toBe(`No near detail on ${home}: ${reason}.`);
    vi.restoreAllMocks();
  });

  it('is done, and says what it lacks, where a layer could not be made', async () => {
    FakeWorker.lacks = ['rail: Array buffer allocation failed', 'decor: no such ring'];
    const tiles = await tilesAt(...FREIBURG, { detail: 1 });
    FakeWorker.lacks = [];
    const report = tiles.report();
    const { tile } = report.near[0]!;
    const reason = 'rail: Array buffer allocation failed; decor: no such ring';
    expect(report.near).toEqual([{ tile, state: 'done', reason }]);
    expect(nearLine(report)).toBe(`The near detail of ${tile} lacks ${reason}.`);
    const near = [...report.near, { tile: '14/1/1', state: 'no room' as const }];
    expect(nearLine({ near })).toBe(
      `No near detail on 14/1/1: no room in the memory set aside. The near detail of ${tile} lacks ${reason}.`,
    );
  });

  it('is said to have no room, also in the row of its tile', async () => {
    const tiles = await tilesAt(...FREIBURG, {
      select: 'levels',
      detail: 2,
      budget: { N: 1e3, L1: 300e6, coarse: 120e6 },
    });
    const report = tiles.report();
    expect(report.near.map(({ state }) => state)).toEqual(['done', 'no room']);
    const { tile } = report.near[1]!;
    expect(report.tiles.find((row) => row.tile === tile)?.detailState).toBe('no room');
    expect(nearLine(report)).toBe(`No near detail on ${tile}: no room in the memory set aside.`);
  });
});

describe('what the near detail of a tile reads', () => {
  it('is its own first, and what lies beside it ahead of the job only', () => {
    // A tile whose neighbours lie in four tiles of the base.
    const tile = { z: 14, x: 8549, y: 5695 };
    const near = sourcesOf(tile, 'N');
    expect(near.slice(0, 3)).toEqual(sourcesOf(tile, 'L1'));
    expect(near.slice(0, 3).some(({ ahead }) => ahead)).toBe(false);
    expect(near.slice(3).every(({ ahead }) => ahead)).toBe(true);
    const count = (name: string) => near.filter(({ theme }) => theme === name).length;
    expect([count('buildings'), count('base'), count('transportation')]).toEqual([9, 4, 9]);
    expect(new Set(near.map((s) => `${s.theme} ${s.tile.z}/${s.tile.x}/${s.tile.y}`)).size).toBe(
      22,
    );
  });
});
