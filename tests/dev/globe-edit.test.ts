// Prototype (not for main): edits of the rules and of the patches on the page (dev/globe/tiles.ts), with
// the workers' own jobs run in this thread on a small town: what is built again, what stays the very
// object it was, and that what is drawn then is what a page would draw that began with those rules.
import { Mesh, type BufferAttribute, type BufferGeometry } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './globe-town';
import type { DetailLayer } from '../../dev/globe/detail';
import { idsOf } from '../../dev/globe/ids';
import type { BuildJob } from '../../dev/globe/job-build';
import type { DetailJob, DetailMessage } from '../../dev/globe/job-detail';
import type { RebuildJob } from '../../dev/globe/job-rebuild';
import type { ForgetMessage } from '../../dev/globe/kept';
import { EXTENT, tileKey, unitToLonLat, type TileId, type Unit } from '../../dev/globe/overture';
import { patchSet, readPatchFile, type PatchValues } from '../../dev/globe/patches';
import {
  worldSheet,
  type Property,
  type Region,
  type Sheet,
  type Sheets,
} from '../../dev/globe/sheets';
import type { Layer } from '../../dev/globe/tile-layer';
import type { Slot } from '../../dev/globe/tile-plan';

const home = { z: 14, x: 8549, y: 5695 };
const page = vi.hoisted(() => ({
  /** What the worker that is at work posts to. */
  post: (() => undefined) as (message: unknown) => void,
  /** Set: a job of this type fails once. */
  fails: '',
  /** Set: a job of this type is never heard of again, once. */
  hangs: '',
  /** Set: not once, but each time. */
  always: false,
  /** Set: a job that fails lacked what the network did not bring. */
  late: false,
  /** Set: the type of the job that does not get the tile in the west. */
  lacks: '',
  /** Set: the flats have a floor more on the map than they had. */
  grown: false,
  /** Set: the next near detail says that this layer of it failed. */
  spoils: '',
  /** Set: each near detail says that the importer always leaves out its car parks. */
  parks: false,
  /** Set: the app's importer throws where a street has this tag for its lanes. */
  stopsAt: '',
  /** The type of the job at work. */
  at: '',
  /** Set: the tile in the east has a town too, with one street, from north to south through its middle. */
  twin: false,
  /** Set: a building stands across the west edge. With `west` the tile there has a second outline of
   * it; with `theirs` most of it, so that it is drawn there. */
  across: undefined as 'west' | 'theirs' | undefined,
}));
vi.mock('../../src/importers/osm/index', async (original) => {
  const real = await original<typeof import('../../src/importers/osm/index')>();
  return {
    ...real,
    importOsmData: (...args: Parameters<typeof real.importOsmData>) => {
      if (page.stopsAt && args[0].way.some(({ tag }) => tag.lanes === page.stopsAt))
        throw new TypeError("Cannot read properties of undefined (reading 'y')");
      return real.importOsmData(...args);
    },
  };
});
vi.mock('../../dev/globe/worker-data', async (original) => {
  const { town } = await import('./globe-town');
  const { EXTENT } = await import('../../dev/globe/overture');
  const home = { z: 14, x: 8549, y: 5695 };
  const isHome = ({ x, y }: TileId) => x === home.x && y === home.y;
  const isTwin = ({ x, y }: TileId) => page.twin && x === home.x + 1 && y === home.y;
  /** The town in the east: its objects are others, and its street is of another class. */
  const twin = () => {
    const { own, facts } = town({ ...home, x: home.x + 1 });
    const renamed = <T>(of: T): T =>
      JSON.parse(
        JSON.stringify(of)
          .replace(/gers-([nwr])(\d)/g, 'gers-$19$2')
          .replace(/([nwr])(\d+)@1/g, '$19$2@1'),
      ) as T;
    const { segments, ...rest } = renamed(facts);
    const street = segments.filter(({ id }) => id === 'gers-w92');
    for (const { props } of street) props.class = 'tertiary';
    return { own: renamed(own), facts: { ...rest, segments: street } };
  };
  const made = () => {
    const { own, facts, heightAt } = town(home);
    // The flats in the east say nothing of their height.
    for (const { id, props } of own.buildings)
      if (/^gers-w2/.test(id)) {
        delete props.height;
        delete props.num_floors;
      }
    return { own, facts, heightAt };
  };
  /** The building across the west edge, as the tile has it or the one in the west. */
  const across = (isWest: boolean) => {
    const box = (x0: number, x1: number, y = 3000) =>
      [
        [x0, y],
        [x1, y],
        [x1, y + 40],
        [x0, y + 40],
      ].map(([x, y]) => [home.x * EXTENT + x!, home.y * EXTENT + y!] as [number, number]);
    const theirs = page.across === 'theirs';
    const west = theirs ? [box(-300, 8)] : [box(-60, 8), box(-60, -30, 3060)];
    return {
      ...{ id: 'gers-w900', type: 3, crosses: true },
      geometry: isWest ? west : [box(-8, theirs ? 30 : 200)],
      props: {
        ...{ class: 'house', roof_height: 3 },
        sources: JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: 'w900@1' }]),
      },
    };
  };
  const none = { landCover: [], water: [], land: [], landUse: [], infrastructure: [] };
  const over = ({ x, y }: TileId, dx = 0) => x === (home.x + dx) >> 1 && y === home.y >> 1;
  return {
    ...(await original<object>()),
    loadBuildings: (_: number, tile: TileId) => {
      const isWest = tile.x === home.x - 1 && tile.y === home.y;
      if (isWest && page.at === page.lacks) return Promise.reject(new Error('refused'));
      const own = isHome(tile)
        ? made().own
        : isTwin(tile)
          ? twin().own
          : { buildings: [], parts: [] };
      if (page.grown && isHome(tile))
        own.buildings.find(({ id }) => id === 'gers-w200')!.props.num_floors = 9;
      if (page.across && isHome(tile)) own.buildings.unshift(across(false));
      if (page.across && isWest) own.buildings.push(across(true));
      return Promise.resolve(own);
    },
    loadBase: (_: number, tile: TileId) =>
      Promise.resolve(over(tile) ? made().facts : page.twin && over(tile, 1) ? twin().facts : none),
    loadStreets: (_: number, tile: TileId) =>
      Promise.resolve(
        isHome(tile)
          ? made().facts
          : isTwin(tile)
            ? twin().facts
            : { segments: [], connectors: [] },
      ),
    request: () => Promise.resolve(undefined),
    baseFor: (base: object) => base,
    loadHeights: () => Promise.resolve(undefined),
    heightAt: made().heightAt,
    post: (message: { type: string }, transfer: Transferable[] = []) =>
      page.post(
        structuredClone(message, { transfer: transfer.filter((t) => t instanceof ArrayBuffer) }),
      ),
  };
});
const { jobs } = await import('../../dev/globe/jobs');
const { kept } = await import('../../dev/globe/kept');
const { Tiles } = await import('../../dev/globe/tiles');
const { agentTools } = await import('../../dev/globe/tools');

type Job = BuildJob | DetailJob | RebuildJob;
/** The jobs that were sent, with whether they were done. */
let sent: Job[] = [];
let opened = 0;
class Worker {
  onmessage?: (event: { data: unknown }) => void;
  constructor() {
    opened++;
    // All of them are this thread: a new one keeps nothing, and one page's are not to help another's.
    kept.letGo();
  }
  terminate() {}
  private line = Promise.resolve();
  postMessage(job: Job | ForgetMessage | { type: 'cancel' }) {
    if (job.type === 'cancel') return;
    if (job.type === 'forget') return void kept.letGo(job.tile);
    const copy = structuredClone(job);
    sent.push(copy);
    this.line = this.line.then(async () => {
      page.post = (data) => {
        const { stats } = data as Partial<DetailMessage>;
        if (page.spoils && (data as DetailMessage).type === 'detail') {
          stats!.errors.push(`${page.spoils}: made to fail`);
          page.spoils = '';
        }
        if (page.parks && (data as DetailMessage).type === 'detail') {
          stats!.errors.push('import: car parks left out after no ring');
          stats!.lasting = 1;
        }
        this.onmessage?.({ data });
      };
      const { id, type } = copy;
      page.at = type;
      if (page.hangs === type) {
        if (!page.always) page.hangs = '';
        await new Promise(() => undefined);
      }
      try {
        if ((type as string) === 'coarse') throw new Error('no coarse tiles in this test');
        if (page.fails === type) {
          if (!page.always) page.fails = '';
          throw new Error('made to fail');
        }
        await jobs[type]!(copy as never);
      } catch (error) {
        page.post({ type: 'error', id, message: String((error as Error).stack), late: page.late });
      }
    });
  }
}

const pen = new Proxy(
  {},
  {
    get: (_, name) => (_x: number, _y: number, w: number, h: number) =>
      name === 'getImageData' ? { data: new Uint8ClampedArray(w * h * 4).fill(200) } : undefined,
    set: () => true,
  },
);
beforeEach(() => {
  sent = [];
  Object.assign(page, {
    ...{ fails: '', hangs: '', lacks: '', across: undefined },
    ...{
      grown: false,
      spoils: '',
      parks: false,
      stopsAt: '',
      always: false,
      late: false,
      twin: false,
    },
  });
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext = () => pen;
      transferToImageBitmap = () => ({ width: this.width, height: this.height });
    },
  );
  vi.stubGlobal('createImageBitmap', () => Promise.resolve({}));
});
afterEach(() => vi.unstubAllGlobals());

const world: Sheets = { world: worldSheet };
const withRule = <K extends Property>(rule: K, value: Sheet[K]): Sheets => ({
  world: { ...worldSheet, [rule]: value },
});
const at = (x: number, y: number): Unit => [home.x * EXTENT + x, home.y * EXTENT + y];
/** A patch of a building of the town, by a place in it. */
const patch = (record: number, x: number, y: number, set: PatchValues) => {
  const { lon, lat } = unitToLonLat(...at(x, y));
  const header = { id: 'a', licence: 'CC0-1.0', credit: 'a', source: 'a', date: '2026-12-01' };
  const patches = [{ ref: `osm:way/${record}`, anchor: [lon, lat], set }];
  return patchSet([readPatchFile(JSON.stringify({ header, patches }))]);
};
const flat = (set: PatchValues) => patch(200, 2250, 1716, set);
const house = (set: PatchValues) => patch(100, 316, 1712, set);
/** The one across the west edge, which has a roof height. */
const across = (set: PatchValues) => patch(900, 50, 3010, set);

type Page = InstanceType<typeof Tiles>;
async function settle(tiles: Page) {
  const end = performance.now() + 30_000;
  for (let calm = 0; calm < 3;) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    tiles.tick(performance.now());
    const { pending, detailPending } = tiles.report();
    const busy = pending.complete || pending.first || detailPending || tiles.running();
    calm = busy ? 0 : calm + 1;
    if (performance.now() > end) throw new Error('not done');
  }
  sent = sent.filter(({ tile }) => tile);
}
/** Lets a second go by a frame for the plan, until it has another worker in the place of its one. */
async function wait(tiles: Page) {
  const start = performance.now(),
    had = opened;
  for (let s = 0; opened === had; s++) {
    expect(s).toBeLessThan(90);
    tiles.tick(start + s * 1000);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}
/** The camera stands over the middle of the tile so many to the east. */
function look(tiles: Page, tilesEast: number) {
  const [ux, uy] = at(2048 + tilesEast * EXTENT, 2048);
  tiles.see({
    ...{ camera: { ux, uy, heightM: 500 }, target: { ux, uy, heightM: 0 } },
    ...{ fovDeg: 42, aspect: 1.4, heightPx: 900, farM: 90_000, clearM: 24_000 },
  });
}
const allLayers: DetailLayer[] = ['streets', 'ground', 'buildings', 'trees', 'bridges', 'decor'];
async function open(
  sheets = world,
  block: 'tile' | 'quarter' = 'quarter',
  patches = patchSet([]),
  layers = allLayers,
  more: Partial<Page['settings']> = {},
) {
  const tiles = new Tiles(
    structuredClone(sheets),
    {
      ...{ select: 'rings' as const, near: 0, far: 1, detail: 1, release: 'test' },
      ...{ useCache: false, workers: 1, cells: 80, landCover: false, crowns: 'kit' as const },
      ...{ layers, block, ...more },
    },
    () => new Worker() as never,
  );
  tiles.fetcher.fetch = () => Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 });
  if (patches.files.length) tiles.setSheets(tiles.sheets, patches);
  const { lon, lat } = unitToLonLat(...at(2048, 2048));
  tiles.enter(lon, lat);
  look(tiles, 0);
  await settle(tiles);
  sent = [];
  return tiles;
}
const slotOf = (tiles: Page, level: string, tile: TileId = home) =>
  (tiles as unknown as { plan: { slots: Map<string, Slot<Layer>> } }).plan.slots.get(
    `${level} ${tileKey(tile)}`,
  )!;
/** The jobs since, by type, those of the near detail with what they were to make. */
const done = () =>
  sent.map((job) => {
    const only = job.type === 'detail' && job.only;
    const what = only ? ` ${only.layers.join('+')} ${[...only.blocks].sort().join()}` : '';
    return `${job.type}${what} ${tileKey(job.tile)}`;
  });
const key = tileKey(home);

/** The buffers of a geometry, and of the tile's tables beside it. */
const buffersOf = (geometry: BufferGeometry) => ({
  ...Object.fromEntries(
    Object.entries(geometry.attributes).map(([name, { array }]) => [name, array]),
  ),
  index: geometry.index?.array,
});
/** All that a tile draws of its buildings, its near detail with them. */
function drawn(tiles: Page, tile = home) {
  const layer = slotOf(tiles, 'L1', tile).made!;
  const { buildings, painting, surfaces, picks, uses, detail } = layer;
  return {
    own: buffersOf(buildings!.geometry),
    ids: idsOf(buildings!),
    painting,
    surfaces: (surfaces!.image as { data: Float32Array }).data,
    picks,
    uses,
    near: [...detail!.parts.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, { group }]) => {
        const meshes: object[] = [];
        group.traverse((object) => {
          if (object instanceof Mesh) meshes.push(buffersOf(object.geometry as BufferGeometry));
        });
        return { name, meshes };
      }),
  };
}
/** What is on the page, to see what stays. */
const objects = (tiles: Page) => {
  const { made } = slotOf(tiles, 'L1');
  return {
    layer: made!,
    ground: made!.ground,
    buildings: made!.buildings,
    parts: new Map([...made!.detail!.parts].map(([name, part]) => [name, part])),
  };
};
const isBuildings = (name: string, blocks?: number[]) =>
  name.startsWith('buildings' satisfies DetailLayer) &&
  (!blocks || blocks.some((block) => name === `buildings ${block}/4`));
function staysBut(tiles: Page, was: ReturnType<typeof objects>, blocks: number[]) {
  const now = objects(tiles);
  expect(now.layer).toBe(was.layer);
  expect(now.ground).toBe(was.ground);
  expect([...now.parts.keys()].sort()).toEqual([...was.parts.keys()].sort());
  for (const [name, part] of now.parts)
    expect(part === was.parts.get(name), name).toBe(!isBuildings(name, blocks));
}

/** What the last edit did, without what is 0, the times, and the tiles beside that stay as they are. */
function did(tiles: Page) {
  const { startedAt, ms, looked, kept, ...counts } = tiles.lastChange!;
  expect(looked).toBe(9);
  expect(kept).toBe(looked - counts.tiles);
  expect(startedAt).toBeGreaterThan(0);
  expect(ms).toBeDefined();
  const some = (of: object): object =>
    Object.fromEntries(
      Object.entries(of).flatMap(([name, n]: [string, number | object]) => {
        const value = typeof n === 'object' ? some(n) : n;
        return value === 0 || (typeof value === 'object' && !Object.keys(value).length)
          ? []
          : [[name, value]];
      }),
    );
  return some(counts);
}

describe('an edit on the page', () => {
  it('that changes no resolved style starts no job', async () => {
    const tiles = await open();
    const was = objects(tiles);
    // The one garage has a height; and the patch says what the rule says.
    tiles.setSheets(withRule('height.outbuilding', 2.2));
    await settle(tiles);
    expect(done()).toEqual([]);
    expect(did(tiles)).toEqual({});
    tiles.setSheets(tiles.sheets, flat({ height: worldSheet['height.default'] }));
    await settle(tiles);
    expect(done()).toEqual([]);
    staysBut(tiles, was, []);
    expect(tiles.hasBefore).toBe(false);
  });

  it('that changes one building puts it in place, and builds one part of the near detail', async () => {
    const tiles = await open();
    const was = objects(tiles);
    const patches = flat({ height: 17 });
    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `detail buildings 1 ${key}`]);
    expect((sent[0] as RebuildJob).changed).toHaveLength(1);
    staysBut(tiles, was, [1]);
    expect(objects(tiles).buildings).toBe(was.buildings);
    const own = { tiles: 1, inPlace: 1, buildings: 1 };
    expect(did(tiles)).toEqual({ ...own, near: 1, nearParts: 1 });
    expect(tiles.lastChange!.ms).toBeGreaterThan(0);
    expect(drawn(tiles)).toEqual(drawn(await open(world, 'quarter', patches)));
    expect(tiles.explain('osm:way/200')).toMatchObject({
      explanation: { properties: { height: { value: 17, from: 'patch' } } },
    });
    expect(tiles.explain('osm:way/200')!.rebuilding).toBeUndefined();
    // The near part that was there is what it was before.
    expect(tiles.beforeRoot.children).toHaveLength(1);
    expect(tiles.replacing()).toEqual([objects(tiles).parts.get('buildings 1/4')!.group]);
    tiles.clearBefore();
    expect(tiles.beforeRoot.children).toHaveLength(0);
    expect(tiles.replacing()).toEqual([]);
  });

  it('that makes a flat roof flat takes from it what the map says of a pitched one', async () => {
    Object.assign(page, { across: 'west' });
    const sheets = withRule('roof.shape', { flat: 1 });
    const tiles = await open(sheets);
    const patches = across({ roofShape: 'flat' });
    tiles.setSheets(sheets, patches);
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `detail buildings 2 ${key}`]);
    expect(drawn(tiles)).toEqual(drawn(await open(sheets, 'quarter', patches)));
  });

  it('of a rule that many ask makes the layer of buildings, and nothing else of the tile', async () => {
    const tiles = await open();
    const was = objects(tiles);
    const sheets = withRule('roof.shape', { hipped: 1 });
    tiles.setSheets(sheets);
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `detail buildings 0,1 ${key}`]);
    staysBut(tiles, was, [0, 1]);
    expect(objects(tiles).buildings).not.toBe(was.buildings);
    expect(did(tiles)).toMatchObject({ layers: 1, layersFor: { many: 1 }, near: 1, nearParts: 2 });
    expect(did(tiles)).not.toHaveProperty('whole');
    expect(drawn(tiles)).toEqual(drawn(await open(sheets)));
    // What it was is there for the comparison, hidden where the near detail is drawn over it.
    const [before] = tiles.beforeRoot.children;
    expect(before!.children).toContain(was.buildings);
    expect(was.buildings!.visible).toBe(false);
    tiles.show('buildings', false);
    tiles.tick(performance.now());
    expect(was.buildings!.visible).toBe(true);
    expect(tiles.replacing()).toEqual([objects(tiles).buildings]);
    tiles.show('buildings', true);
    tiles.clearBefore();
    expect(tiles.parts.has(was.buildings!)).toBe(false);
  });

  it('is over only once all that it paints is painted', async () => {
    const tiles = await open();
    expect(tiles.painting).toBe(false);
    tiles.setSheets(withRule('wall.colour', { '#2255cc': 1 }));
    expect(tiles.painting).toBe(true);
    await settle(tiles);
    expect(tiles.painting).toBe(false);
  });

  it('that only paints builds the near detail’s buildings, by blocks', async () => {
    const tiles = await open();
    const was = objects(tiles);
    const patches = house({ wallColour: '#2255cc' });
    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    expect(done()).toEqual([`detail buildings 0 ${key}`]);
    expect(did(tiles)).toEqual({
      ...{ painted: 1, buildings: 1 },
      ...{ near: 1, nearParts: 1 },
    });
    staysBut(tiles, was, [0]);
    const now = drawn(await open(world, 'quarter', patches));
    // Its record says what it was built by, before the paint.
    expect({ ...drawn(tiles), uses: 0 }).toEqual({ ...now, uses: 0 });
  });

  it('of the near detail as one block is of its buildings too', async () => {
    const tiles = await open(world, 'tile');
    const patches = flat({ height: 17 });
    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `detail buildings 0 ${key}`]);
    expect(drawn(tiles)).toEqual(drawn(await open(world, 'tile', patches)));
  });

  it('that a region’s outline comes with builds the tiles that it is drawn on', async () => {
    const tiles = await open();
    const [west, south] = [unitToLonLat(...at(100, 100)), unitToLonLat(...at(900, 900))];
    const polygon: [number, number][] = [
      [west.lon, west.lat],
      [south.lon, west.lat],
      [south.lon, south.lat],
      [west.lon, south.lat],
    ];
    tiles.setSheets({ ...world, region: { name: 'r', polygon, sheet: {} } });
    await settle(tiles);
    expect(done()).toEqual([`build ${key}`, `detail ${key}`]);
    expect(did(tiles)).toEqual({
      ...{ tiles: 1, whole: { outline: 1 }, nearWhole: { under: 1 } },
    });
  });

  it('of the lanes of its streets builds its near detail whole, and nothing of its own view', async () => {
    const tiles = await open();
    const was = objects(tiles);
    const sheets = withRule('lanes.minor.two-way', 2);
    tiles.setSheets(sheets);
    await settle(tiles);
    expect(done()).toEqual([`detail ${key}`]);
    expect(did(tiles)).toEqual({ nearWhole: { streets: 1 } });
    const now = objects(tiles);
    expect([now.layer, now.ground, now.buildings]).toEqual([was.layer, was.ground, was.buildings]);
    expect(now.buildings).toBe(was.buildings);
    for (const [name, part] of now.parts) expect(part, name).not.toBe(was.parts.get(name));
    expect(drawn(tiles)).toEqual(drawn(await open(sheets)));
    // It says what it is built by now: the same again is nothing, and back is an edit.
    sent = [];
    tiles.setSheets(structuredClone(sheets));
    await settle(tiles);
    expect(done()).toEqual([]);
    tiles.setSheets(world);
    await settle(tiles);
    expect(done()).toEqual([`detail ${key}`]);
    expect(drawn(tiles)).toEqual(drawn(await open(world)));
  });

  it('of lanes that no street of it asks for, or that they have already, starts no job', async () => {
    const tiles = await open();
    const was = objects(tiles);
    for (const [rule, count] of [
      ['lanes.primary.one-way', 3],
      ['lanes.minor.two-way', 1],
    ] as const) {
      tiles.setSheets(withRule(rule, count));
      await settle(tiles);
      expect(done()).toEqual([]);
      expect(did(tiles)).toEqual({});
    }
    staysBut(tiles, was, []);
  });

  it('of the lanes and of a building does both', async () => {
    const tiles = await open();
    const was = objects(tiles);
    const patches = flat({ height: 17 }),
      sheets = withRule('lanes.minor.two-way', 2);
    tiles.setSheets(sheets, patches);
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `detail ${key}`]);
    expect(did(tiles)).toMatchObject({ inPlace: 1, nearWhole: { streets: 1 } });
    expect(objects(tiles).buildings).toBe(was.buildings);
    expect(drawn(tiles)).toEqual(drawn(await open(sheets, 'quarter', patches)));
    // An edit of a building alone leaves the streets, and what is known of their lanes.
    sent = [];
    tiles.setSheets(sheets, flat({ height: 18 }));
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `detail buildings 1 ${key}`]);
    sent = [];
    tiles.setSheets(world, flat({ height: 18 }));
    await settle(tiles);
    expect(done()).toEqual([`detail ${key}`]);
  });

  it('of a region’s lanes holds where the region does, and at its levels', async () => {
    const [from, to] = [unitToLonLat(...at(-300, -300)), unitToLonLat(...at(4400, 4400))];
    const polygon: [number, number][] = [
      [from.lon, from.lat],
      [to.lon, from.lat],
      [to.lon, to.lat],
      [from.lon, to.lat],
    ];
    const region = (more: Partial<Region>): Sheets => ({
      ...world,
      region: { name: 'r', polygon, sheet: {}, ...more },
    });
    const sheet = { 'lanes.minor.two-way': 2 };
    const tiles = await open(region({}));
    const coarse = { 'lanes.minor.two-way': { from: 'L1', to: 'L5' } } as const;
    tiles.setSheets(region({ sheet, levels: coarse }));
    await settle(tiles);
    expect(done()).toEqual([]);
    tiles.setSheets(region({ sheet }));
    await settle(tiles);
    expect(done()).toEqual([`detail ${key}`]);
    expect(drawn(tiles).near).toEqual(drawn(await open(withRule('lanes.minor.two-way', 2))).near);
  });

  it('that comes before a tile is there has it built whole', async () => {
    const tiles = await open();
    tiles.setSheets(withRule('height.default', 15));
    const { plan } = tiles as unknown as {
      plan: { drop(name: string): void; reconsider(): void };
    };
    plan.drop(`L1 ${key}`);
    plan.reconsider();
    tiles.tick(performance.now());
    tiles.setSheets(withRule('height.default', 16));
    await settle(tiles);
    expect(did(tiles)).toMatchObject({ tiles: 1, whole: { unmade: 1 }, nearWhole: { unmade: 1 } });
  });

  it('taken back before it is there leaves the tile as it is', async () => {
    const tiles = await open();
    const was = objects(tiles);
    const before = drawn(tiles);
    tiles.setSheets(withRule('height.default', 15));
    tiles.setSheets(world);
    await settle(tiles);
    staysBut(tiles, was, []);
    expect(drawn(tiles)).toEqual(before);
    expect(tiles.lastChange!.ms).toBeDefined();
  });

  it('after another that is not there yet is made from what is drawn', async () => {
    const tiles = await open();
    tiles.setSheets(tiles.sheets, flat({ height: 17 }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const patches = house({ height: 12 });
    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    expect(drawn(tiles)).toEqual(drawn(await open(world, 'quarter', patches)));
  });

  it('whose job fails has the tile built whole', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tiles = await open();
    page.fails = 'rebuild';
    const patches = flat({ height: 17 });
    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `build ${key}`, `detail ${key}`]);
    expect(drawn(tiles)).toEqual(drawn(await open(world, 'quarter', patches)));
    error.mockRestore();
  });
});

describe('an answer that is behind what the page wants', () => {
  /** Waits until a job of a type is sent, and does not take its answer. */
  async function sends(type: string) {
    for (let i = 0; i < 3000 && !sent.some((job) => job.type === type); i++)
      await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent.some((job) => job.type === type)).toBe(true);
  }
  /** As a page that began with these rules has it; what its records say of its paint may be older. */
  async function expectAsNew(tiles: Page, sheets: Sheets, patches = patchSet([])) {
    const strip = (page: Page) => {
      const { uses, ...rest } = drawn(page);
      return { ...rest, read: uses!.read };
    };
    expect(strip(tiles)).toEqual(strip(await open(sheets, 'quarter', patches)));
    const { made, madeWith, rules, state } = slotOf(tiles, 'L1');
    expect({ madeWith, state }).toEqual({ madeWith: rules, state: 'complete' });
    expect(made!.painting!.buildings.map(({ ref }) => ref)).toEqual(made!.picks.map((p) => p.ref));
  }

  it('in its colour: it is painted as it joins', async () => {
    const tiles = await open();
    tiles.setSheets(tiles.sheets, flat({ height: 17, wallColour: '#2255cc' }));
    await sends('rebuild');
    const after = flat({ height: 17 });
    tiles.setSheets(tiles.sheets, after);
    await settle(tiles);
    expect(done()[0]).toBe(`rebuild ${key}`);
    expect(sent.filter(({ type }) => type === 'rebuild')).toHaveLength(1);
    await expectAsNew(tiles, world, after);
  });

  it('in its colour, of the whole layer', async () => {
    const tiles = await open();
    const taller = withRule('roof.shape', { hipped: 1 });
    tiles.setSheets(taller, flat({ wallColour: '#2255cc' }));
    await sends('rebuild');
    tiles.setSheets(taller, patchSet([]));
    await settle(tiles);
    expect(sent.filter(({ type }) => type === 'rebuild')).toHaveLength(1);
    await expectAsNew(tiles, taller);
  });

  it('in its shape: it is dropped, and what is wanted now is asked', async () => {
    const tiles = await open();
    tiles.setSheets(tiles.sheets, flat({ height: 17 }));
    await sends('rebuild');
    const after = flat({ height: 21 });
    tiles.setSheets(tiles.sheets, after);
    await settle(tiles);
    expect(sent.filter(({ type }) => type === 'rebuild')).toHaveLength(2);
    await expectAsNew(tiles, world, after);
  });

  it('in its shape, there and back, and there again', async () => {
    const tiles = await open();
    const after = flat({ height: 17 });
    tiles.setSheets(tiles.sheets, after);
    await sends('rebuild');
    tiles.setSheets(tiles.sheets, house({ height: 12 }));
    tiles.setSheets(tiles.sheets, after);
    await settle(tiles);
    await expectAsNew(tiles, world, after);
  });

  it('since the tile was let go and is wanted again: it is built whole', async () => {
    const tiles = await open();
    const after = flat({ height: 17 });
    tiles.setSheets(tiles.sheets, after);
    await sends('rebuild');
    const { plan } = tiles as unknown as {
      plan: { drop(name: string): void; reconsider(): void };
    };
    plan.drop(`L1 ${key}`);
    plan.reconsider();
    tiles.tick(performance.now());
    await settle(tiles);
    expect(done()).toContain(`build ${key}`);
    expect(did(tiles)).toMatchObject({ whole: { behind: 1 } });
    await expectAsNew(tiles, world, after);
  });

  it('in its shape, there and back, and there again, once it has come', async () => {
    const tiles = await open();
    const after = flat({ height: 17 });
    tiles.setSheets(tiles.sheets, after);
    const slot = slotOf(tiles, 'L1');
    while (!slot.arrived) await new Promise((resolve) => setTimeout(resolve, 5));
    tiles.setSheets(tiles.sheets, house({ height: 12 }));
    tiles.setSheets(tiles.sheets, after);
    await settle(tiles);
    expect(did(tiles)).toMatchObject({ tiles: 1, inPlace: 1 });
    expect(did(tiles)).not.toHaveProperty('whole');
    await expectAsNew(tiles, world, after);
  });

  it('since the tile was built whole meanwhile', async () => {
    const tiles = await open();
    // All of it is made for a region, and has not joined when a patch comes.
    const corner = [unitToLonLat(...at(100, 100)), unitToLonLat(...at(900, 900))];
    const polygon: [number, number][] = [
      [corner[0]!.lon, corner[0]!.lat],
      [corner[1]!.lon, corner[0]!.lat],
      [corner[1]!.lon, corner[1]!.lat],
      [corner[0]!.lon, corner[1]!.lat],
    ];
    const sheets = { ...world, region: { name: 'r', polygon, sheet: {} } };
    tiles.setSheets(sheets);
    await sends('build');
    const slot = slotOf(tiles, 'L1');
    while (!slot.arrived) await new Promise((resolve) => setTimeout(resolve, 5));
    const old = slot.made;
    const after = flat({ height: 17 });
    tiles.setSheets(sheets, after);
    await settle(tiles);
    expect(slot.made).not.toBe(old);
    expect(did(tiles)).toMatchObject({ tiles: 1, whole: { outline: 1 } });
    await expectAsNew(tiles, sheets, after);
  });

  it('of the near detail: a second edit while its last part joins', async () => {
    const tiles = await open();
    tiles.setSheets(tiles.sheets, flat({ wallColour: '#2255cc' }));
    await sends('detail');
    const slot = slotOf(tiles, 'N');
    while (!slot.arrived) await new Promise((resolve) => setTimeout(resolve, 5));
    // It has come and has not joined; two more edits, of another block, come before the next is made.
    tiles.setSheets(tiles.sheets, house({ wallColour: '#22cc55' }));
    for (let i = 0; i < 5; i++) tiles.tick(performance.now());
    const after = house({ wallColour: '#22cc55', wallMaterial: 'brick' });
    tiles.setSheets(tiles.sheets, after);
    await settle(tiles);
    await expectAsNew(tiles, world, after);
  });

  it('of the near detail: what has come of the edit before does not join', async () => {
    const tiles = await open();
    tiles.setSheets(tiles.sheets, flat({ wallColour: '#2255cc' }));
    await sends('detail');
    const slot = slotOf(tiles, 'N');
    while (!slot.arrived) await new Promise((resolve) => setTimeout(resolve, 5));
    const after = house({ wallColour: '#22cc55' });
    tiles.setSheets(tiles.sheets, after);
    await settle(tiles);
    await expectAsNew(tiles, world, after);
  });

  it('of the near detail, there and back, and there again', async () => {
    const tiles = await open();
    const after = flat({ wallColour: '#2255cc' });
    tiles.setSheets(tiles.sheets, after);
    await sends('detail');
    tiles.setSheets(tiles.sheets, house({ wallColour: '#22cc55' }));
    tiles.setSheets(tiles.sheets, after);
    await settle(tiles);
    await expectAsNew(tiles, world, after);
  });

  it('of the near detail that went meanwhile: a part of it is not taken for all', async () => {
    const tiles = await open();
    const patches = flat({ wallColour: '#2255cc' });
    tiles.setSheets(tiles.sheets, patches);
    await sends('detail');
    // As when the view of the tile that it is drawn over is replaced (`TilePlan.uncover`).
    const slot = slotOf(tiles, 'N');
    const { details } = tiles as unknown as { details: { drop(layer: Layer): void } };
    details.drop(slot.made!);
    Object.assign(slot, { made: undefined, partly: false });
    await settle(tiles);
    expect(done()).toEqual([`detail buildings 1 ${key}`, `detail ${key}`]);
    expect(did(tiles)).toMatchObject({ nearWhole: { behind: 1 } });
    await expectAsNew(tiles, world, patches);
  });
});

describe('a tile whose facts are others now', () => {
  it('is built whole at its next edit, and says why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const tiles = await open();
    page.grown = true;
    const patches = house({ height: 12 });
    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `build ${key}`, `detail ${key}`]);
    expect(did(tiles)).toMatchObject({ tiles: 1, whole: { read: 1 }, nearWhole: { under: 1 } });
    expect(did(tiles)).not.toHaveProperty('inPlace');
    expect(drawn(tiles)).toEqual(drawn(await open(world, 'quarter', patches)));
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('has its near detail built whole where that alone read them', async () => {
    const tiles = await open();
    page.grown = true;
    tiles.setSheets(tiles.sheets, house({ wallColour: '#2255cc' }));
    await settle(tiles);
    expect(done()).toEqual([`detail buildings 0 ${key}`, `detail ${key}`]);
    expect(did(tiles)).toMatchObject({ nearWhole: { read: 1 } });
  });
});

describe('a tile that was built without the one beside it', () => {
  it.each(['west', 'theirs'] as const)('is built whole at its next edit: %s', async (across) => {
    Object.assign(page, { across, lacks: 'build' });
    const tiles = await open();
    const had = slotOf(tiles, 'L1').made!.picks.length;
    page.lacks = '';
    const sheets = withRule('roof.shape', { hipped: 1 });
    tiles.setSheets(sheets);
    await settle(tiles);
    const own = done().filter((job) => job.endsWith(key));
    expect(own).toEqual([`rebuild ${key}`, `build ${key}`, `detail ${key}`]);
    expect(did(tiles)).toMatchObject({ whole: { count: 1 }, nearWhole: { read: 1 } });
    const { picks, painting } = slotOf(tiles, 'L1').made!;
    expect(picks).toHaveLength(had + (across === 'west' ? 1 : -1));
    expect(painting!.buildings.map(({ ref }) => ref)).toEqual(picks.map(({ ref }) => ref));
    expect(drawn(tiles)).toEqual(drawn(await open(sheets)));
    // From then on both are made of the same, and are edited in part.
    sent = [];
    tiles.setSheets(sheets, flat({ height: 17 }));
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `detail buildings 1 ${key}`]);
  });
});

describe('a part that fails', () => {
  it.each(['rebuild', 'detail'])('has the tile built whole, and is told: %s', async (type) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const tiles = await open();
    page.fails = type;
    const patches = flat({ height: 17 });
    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    const near = type === 'detail';
    expect(did(tiles)).toMatchObject({ [near ? 'nearWhole' : 'whole']: { failed: 1 } });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(
      new RegExp(`^${near ? 'N' : 'L1'} ${key}: .*failed.*made to fail`, 's'),
    );
    expect(drawn(tiles)).toEqual(drawn(await open(world, 'quarter', patches)));
    warn.mockRestore();
  });

  it('of the tile’s own view takes a near detail with it that was to stay, and counts it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // Without its buildings an edit of one is nothing to the near detail.
    const tiles = await open(world, 'quarter', patchSet([]), ['streets', 'ground', 'trees']);
    page.fails = 'rebuild';
    tiles.setSheets(tiles.sheets, flat({ height: 17 }));
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `build ${key}`, `detail ${key}`]);
    expect(did(tiles)).toMatchObject({ whole: { failed: 1 }, nearWhole: { under: 1 } });
    warn.mockRestore();
  });

  it('in one of its layers has the near detail built whole too', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const tiles = await open();
    page.spoils = 'trees';
    tiles.setSheets(tiles.sheets, house({ wallColour: '#2255cc' }));
    await settle(tiles);
    expect(done()).toEqual([`detail buildings 0 ${key}`, `detail ${key}`]);
    expect(did(tiles)).toMatchObject({ nearWhole: { failed: 1 } });
    expect(warn.mock.calls.join()).toMatch(/^N .*trees: made to fail$/);
    warn.mockRestore();
  });
});

describe('a near detail that fails for good after an edit', () => {
  it.each(['fails', 'hangs'] as const)('goes, and the edit is seen without it: %s', async (how) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tiles = await open();
    Object.assign(page, { [how]: 'detail', always: true });
    tiles.setSheets(tiles.sheets, flat({ height: 17 }));
    // The part, and the two tries of all of it.
    if (how === 'hangs') for (let i = 0; i < 3; i++) await wait(tiles);
    await settle(tiles);
    expect(tiles.report().near).toMatchObject([{ tile: key, state: 'failed' }]);
    const own = slotOf(tiles, 'L1');
    expect(own.madeWith).toBe(own.rules);
    // Its old parts have the building as it was, and hid the tile's own.
    expect(slotOf(tiles, 'N').made).toBeUndefined();
    expect([...(own.made!.detail?.parts.keys() ?? [])]).toEqual([]);
    expect(own.made!.buildings!.visible).toBe(true);

    Object.assign(page, { [how]: '', always: false });
    const patches = flat({ height: 18 });
    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    expect(tiles.report().near).toEqual([{ tile: key, state: 'done' }]);
    expect(drawn(tiles)).toEqual(drawn(await open(world, 'quarter', patches)));
    error.mockRestore();
    warn.mockRestore();
  });
});

describe('a near detail that lacks a layer', () => {
  const saysOf = (tiles: Page) => tiles.report().near;
  it('still says so after an edit of the others, until that layer is made anew', async () => {
    page.spoils = 'trees';
    const tiles = await open(world, 'tile');
    const reason = 'trees: made to fail';
    expect(saysOf(tiles)).toEqual([{ tile: key, state: 'done', reason }]);
    sent = [];
    tiles.setSheets(tiles.sheets, house({ wallColour: '#2255cc' }));
    await settle(tiles);
    expect(done()).toEqual([`detail buildings 0 ${key}`]);
    expect(saysOf(tiles)).toEqual([{ tile: key, state: 'done', reason }]);
    // An edit that leaves it as it is does too.
    tiles.setSheets(withRule('urban.built-missing', 0.2));
    await settle(tiles);
    expect(saysOf(tiles)).toEqual([{ tile: key, state: 'done', reason }]);
  });

  it('is told apart where that is no more than car parks, each time', async () => {
    page.parks = true;
    const tiles = await open(world, 'tile');
    const reason = 'import: car parks left out after no ring';
    const told = [{ tile: key, state: 'done', reason, lasting: true }];
    expect(saysOf(tiles)).toEqual(told);
    tiles.setSheets(tiles.sheets, house({ wallColour: '#2255cc' }));
    await settle(tiles);
    expect(saysOf(tiles)).toEqual(told);
    // Something else is missing as well.
    page.spoils = 'trees';
    const other = saysOf(await open(world, 'tile'));
    expect(other[0]!.reason).toMatch(/car parks/);
    expect(other[0]).not.toHaveProperty('lasting');
  });

  it('is whole once the edit has made that layer', async () => {
    page.spoils = 'buildings: rooftop props';
    const tiles = await open(world, 'tile');
    expect(saysOf(tiles)[0]!.reason).toMatch(/^buildings: /);
    sent = [];
    tiles.setSheets(tiles.sheets, house({ wallColour: '#2255cc' }));
    await settle(tiles);
    expect(done()).toEqual([`detail buildings 0 ${key}`]);
    expect(saysOf(tiles)).toEqual([{ tile: key, state: 'done' }]);
  });
});

describe('a part that hangs its worker', () => {
  it.each(['rebuild', 'detail'])('has the tile built whole: %s', async (type) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const tiles = await open();
    page.hangs = type;
    const patches = flat({ height: 17 });
    tiles.setSheets(tiles.sheets, patches);
    await wait(tiles);
    await settle(tiles);
    expect(done()).toEqual(
      type === 'rebuild'
        ? [`rebuild ${key}`, `build ${key}`, `detail ${key}`]
        : [`rebuild ${key}`, `detail buildings 1 ${key}`, `detail ${key}`],
    );
    const which = type === 'detail' ? 'nearWhole' : 'whole';
    expect(did(tiles)).toMatchObject({ [which]: { stuck: 1 } });
    expect(warn.mock.calls.join()).toMatch(/^(N|L1) 14\S+: .*stuck.*no answer for 60 s$/);
    warn.mockRestore();
    expect(drawn(tiles)).toEqual(drawn(await open(world, 'quarter', patches)));
  });

  it('is given up if the whole hangs it too', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const tiles = await open();
    page.fails = 'rebuild';
    page.hangs = 'build';
    tiles.setSheets(tiles.sheets, flat({ height: 17 }));
    await wait(tiles);
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `build ${key}`]);
    expect(slotOf(tiles, 'L1').state).toBe('failed');
    expect(did(tiles)).toMatchObject({ whole: { failed: 1 } });
    error.mockRestore();
    warn.mockRestore();
  });
});

type Inner = { inPaint?: unknown; paintNext(): void };
/** The painting of a frame whose time is used up at once: one step of it. */
function step(tiles: Page) {
  let t = performance.now();
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (t += 10));
  (tiles as unknown as Inner).paintNext();
  clock.mockRestore();
}
const isInPaint = (tiles: Page) => (tiles as unknown as Inner).inPaint !== undefined;
/** A page on which a colour is painted by half. */
async function halfPainted() {
  const tiles = await open();
  tiles.setSheets({ world: blue });
  step(tiles);
  step(tiles);
  expect(isInPaint(tiles)).toBe(true);
  return tiles;
}
const blue: Sheet = { ...worldSheet, 'wall.colour': { '#2255cc': 1 } };
const shapes = (tiles: Page) => slotOf(tiles, 'L1').made!.picks.map(({ drawn }) => drawn);

describe('a height while a colour is being painted', () => {
  const higher: Sheet = { ...blue, 'height.default': 17 };

  it('is built when it comes again after it was taken back', async () => {
    const tiles = await halfPainted();
    tiles.setSheets({ world: higher });
    while (isInPaint(tiles)) step(tiles);
    tiles.setSheets({ world: blue });
    await settle(tiles);
    tiles.setSheets({ world: higher });
    await settle(tiles);
    expect(shapes(tiles)).toEqual(shapes(await open({ world: higher })));
  });

  it('is built when a rule that nothing here asks comes before it is', async () => {
    const tiles = await halfPainted();
    tiles.setSheets({ world: higher });
    while (isInPaint(tiles)) step(tiles);
    const both = { world: { ...higher, 'height.outbuilding': 4 } };
    tiles.setSheets(both);
    await settle(tiles);
    expect(shapes(tiles)).toEqual(shapes(await open(both)));
  });
});

describe('a mesh that the GPU has', () => {
  /** As three.js does once it has sent a buffer: it tells, whatever the array is then. */
  const upload = (geometry: BufferGeometry) => {
    const all = new Set([
      ...Object.values(geometry.attributes),
      geometry.index,
    ]) as Set<BufferAttribute>;
    for (const attribute of all) {
      attribute.clearUpdateRanges();
      attribute.onUploadCallback();
    }
  };

  it('is sent what changes and no more, in arrays as long as they were', async () => {
    const patches = flat({ height: 17 });
    const [tiles, whole] = [await open(), await open(world, 'quarter', patches)];
    const { buildings, surfaces } = objects(tiles).layer;
    const { geometry } = buildings!;
    const was = buffersOf(geometry);
    const sizes = Object.fromEntries(
      Object.entries(was).map(([name, array]) => [name, [array!.constructor, array!.length]]),
    );
    const table = (surfaces!.image as { data: Float32Array }).data;
    const texels = table.slice();
    upload(geometry);
    surfaces!.onUpdate!(surfaces!);
    expect(geometry.attributes.position!.array).toHaveLength(0);
    expect(buildings!.frustumCulled).toBe(true);

    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    // It is drawn once, whatever the camera sees, so that the arrays go again.
    expect(buildings!.frustumCulled).toBe(false);
    const target = buffersOf(objects(whole).buildings!.geometry);
    for (const [name, array] of Object.entries(buffersOf(geometry))) {
      expect([array!.constructor, array!.length], name).toEqual(sizes[name]);
      const attribute = name === 'index' ? geometry.index! : geometry.getAttribute(name);
      const { updateRanges } = attribute as BufferAttribute;
      const patched = (was[name as 'index'] as Float32Array).slice();
      for (const { start, count } of updateRanges)
        patched.set((array as Float32Array).subarray(start, start + count), start);
      expect(updateRanges.length, name).toBeGreaterThan(0);
      expect(updateRanges.reduce((sum, { count }) => sum + count, 0)).toBeLessThan(
        array!.length / 4,
      );
      expect(patched, name).toEqual(target[name as 'index']);
    }
    const data = (surfaces!.image as { data: Float32Array }).data;
    for (const { start, count } of surfaces!.updateRanges) {
      expect(Math.floor(start / 2048)).toBe(Math.floor((start + count - 1) / 2048));
      texels.set(data.subarray(start, start + count), start);
    }
    expect(texels).toEqual((objects(whole).layer.surfaces!.image as { data: Float32Array }).data);
    upload(geometry);
    expect(buildings!.frustumCulled).toBe(true);
    expect(geometry.attributes.position!.array).toHaveLength(0);
  });
});

/** The triangles that a tile's buildings are drawn by, wherever they are in the buffers: a building that
 * needs less room than the one before it leaves some of it empty (replace.ts). */
function trianglesOf({ own }: ReturnType<typeof drawn>) {
  const { index, position } = own as Record<string, Float32Array | undefined>;
  const at = (i: number) => position!.slice(i * 3, i * 3 + 3).join();
  const all: string[] = [];
  for (let i = 0; i < index!.length; i += 3) {
    const [a, b, c] = [index![i]!, index![i + 1]!, index![i + 2]!];
    if (a !== b && b !== c && a !== c) all.push([at(a), at(b), at(c)].join(' '));
  }
  return all.sort();
}

/** What is drawn, without what says why: that may be of the rules before an edit that only painted. */
const seenOf = (tiles: Page) => {
  const { own, ids, painting, surfaces, picks, near } = drawn(tiles);
  const shapes = picks.map(({ ref, drawn }) => ({ ref, drawn }));
  return { own, ids, painting, surfaces, shapes, near };
};

const toolsOf = (tiles: Page) =>
  agentTools({
    inForce: () => tiles.inForce(),
    held: () => tiles.held(),
    put(sheets, patches) {
      tiles.clearBefore();
      tiles.setSheets(sheets, patches);
    },
  });

describe('a preview of a proposal', () => {
  const proposed = (tools: ReturnType<typeof toolsOf>, edit: unknown) =>
    tools.propose(edit, tools.read().readVersion);
  const rules = (rule: Property, value: unknown) => ({ rules: [{ rule, value }] });
  const file = (record: number, x: number, y: number, set: PatchValues) => {
    const { header, patches } = patch(record, x, y, set).files[0]!;
    return { header: { ...header, id: 'agent' }, patches };
  };

  it.each([
    ['a height by a rule', rules('height.default', 17)],
    ['a colour', rules('wall.colour', { '#2255cc': 1 })],
    ['a patched height', file(200, 2250, 1716, { height: 17 })],
    ['a patched colour', file(100, 316, 1712, { wallColour: '#2255cc' })],
  ])('is drawn as an edit is, and leaves nothing behind: %s', async (_, edit) => {
    // Rules and a patch that came before it, of which some were only painted.
    const earlier = withRule('roof.colour', { '#884422': 1 });
    const tiles = await open();
    tiles.setSheets(earlier, patch(201, 2400, 1716, { height: 12 }));
    await settle(tiles);
    const tools = toolsOf(tiles);
    const before = structuredClone(seenOf(tiles)),
      where = tools.where('height.default');
    const preview = tools.preview(proposed(tools, edit));
    if (preview.status !== 'previewed') throw new Error(JSON.stringify(preview));
    expect(preview.objects).toBeGreaterThan(0);
    await settle(tiles);
    expect(tiles.lastChange!.buildings).toBe(preview.objects);
    const { sheets, patches } = tiles.inForce();
    const fresh = await open(sheets, 'quarter', patches);
    expect(seenOf(tiles)).toEqual(seenOf(fresh));
    expect(seenOf(tiles)).not.toEqual(before);
    for (const rule of ['height.default', 'roof.colour', 'wall.colour'])
      expect(tools.where(rule).tiles).toEqual(toolsOf(fresh).where(rule).tiles);
    tools.drop();
    await settle(tiles);
    expect(seenOf(tiles)).toEqual(before);
    expect(tools.where('height.default')).toEqual(where);
  });

  it('and its drop begin with the city that the worker keeps, but for lanes', async () => {
    const tiles = await open();
    const tools = toolsOf(tiles);
    const used = () => tiles.report().kept?.used;
    expect(tiles.report().kept).toMatchObject({ tile: key, used: false });
    tools.preview(proposed(tools, file(200, 2250, 1716, { height: 17 })));
    await settle(tiles);
    expect(used()).toBe(true);
    tools.drop();
    await settle(tiles);
    expect(used()).toBe(true);
    tiles.setSheets(withRule('lanes.minor.two-way', 2));
    await settle(tiles);
    expect(used()).toBe(false);
    tiles.setSheets(withRule('lanes.minor.two-way', 2), flat({ height: 17 }));
    await settle(tiles);
    expect(used()).toBe(true);
    // The near detail of older rules goes once it is not asked for (`staysOld`), and its city with it.
    tiles.setDetail(0);
    tiles.setSheets(withRule('lanes.minor.two-way', 2), flat({ height: 18 }));
    await settle(tiles);
    expect(tiles.report().kept).toBeUndefined();
    expect(kept.bytes).toBe(0);
  });

  it('of a roof that needs other room draws the very same triangles once it is dropped', async () => {
    const tiles = await open();
    const tools = toolsOf(tiles);
    const before = structuredClone(drawn(tiles));
    tools.preview(proposed(tools, file(200, 2250, 1716, { height: 17, roofShape: 'pyramidal' })));
    await settle(tiles);
    expect(trianglesOf(drawn(tiles))).not.toEqual(trianglesOf(before));
    tools.drop();
    await settle(tiles);
    const now = drawn(tiles);
    expect(trianglesOf(now)).toEqual(trianglesOf(before));
    for (const what of ['picks', 'uses', 'near'] as const) expect(now[what]).toEqual(before[what]);
  });

  it('tells which tiles are still drawn by the rules before', async () => {
    const tiles = await open();
    const tools = toolsOf(tiles);
    expect(tools.where('height.default')).toMatchObject({ won: 10, rebuilding: 0 });
    tools.preview(proposed(tools, rules('height.default', 17)));
    // The answer is by the rules in force at once.
    const now = tools.where('height.default');
    expect(now).toMatchObject({ won: 10, rebuilding: 1, tiles: [{ rebuilding: true }] });
    expect(now.tiles[0]!.sample[0]).toMatchObject({ value: '17 m' });
    await settle(tiles);
    expect(tools.where('height.default')).toMatchObject({
      ...{ rebuilding: 0, tiles: [{ rebuilding: false, sample: now.tiles[0]!.sample }] },
    });
  });

  it('is drawn once more after it was dropped, over a colour that is being painted', async () => {
    const tiles = await halfPainted();
    const tools = toolsOf(tiles);
    const proposal = proposed(tools, rules('height.default', 17));
    tools.preview(proposal);
    while (isInPaint(tiles)) step(tiles);
    tools.drop();
    await settle(tiles);
    expect(tools.preview(proposal)).toMatchObject({ status: 'previewed', objects: 10 });
    await settle(tiles);
    expect(tiles.lastChange!.buildings).toBe(10);
    const { sheets } = tiles.inForce();
    expect(shapes(tiles)).toEqual(shapes(await open(sheets)));
  });

  it('leaves `where` to tell of a patch that repeats what a rule gives, also while a colour is painted', async () => {
    const tiles = await halfPainted();
    const tools = toolsOf(tiles);
    expect(tools.where('height.default').won).toBe(10);
    // The patch says what the rule says: nothing is built, and the rule does not win there any more.
    const patches = flat({ height: worldSheet['height.default'] });
    tiles.setSheets({ world: blue }, patches);
    expect(tools.where('height.default')).toMatchObject({ won: 9, read: 10 });
    await settle(tiles);
    const fresh = toolsOf(await open({ world: blue }, 'quarter', patches));
    for (const rule of ['height.default', 'wall.colour'])
      expect(tools.where(rule)).toEqual(fresh.where(rule));
  });

  it('of lanes is drawn as an edit is, and leaves nothing behind', async () => {
    const tiles = await open();
    const tools = toolsOf(tiles);
    const before = structuredClone(seenOf(tiles)),
      where = tools.where('lanes.minor.two-way');
    expect(where.won).toBeGreaterThan(0);
    const { ref } = where.tiles[0]!.sample[0]!;
    const examples = { match: [ref], noMatch: ['osm:way/200'] };
    const proposal = proposed(tools, {
      rules: [{ rule: 'lanes.minor.two-way', value: 2, examples }],
    });
    expect(tools.compare(proposal)).toMatchObject({ ok: true, inside: { objects: where.won } });
    expect(tools.preview(proposal)).toMatchObject({
      ...{ objects: where.won, byProperty: { lanes: { objects: where.won } } },
    });
    expect(tools.where('lanes.minor.two-way')).toMatchObject({ won: where.won, rebuilding: 1 });
    await settle(tiles);
    expect(did(tiles)).toEqual({ nearWhole: { streets: 1 } });
    expect(tools.where('lanes.minor.two-way')).toMatchObject({ won: where.won, rebuilding: 0 });
    expect(seenOf(tiles)).toEqual(seenOf(await open(withRule('lanes.minor.two-way', 2))));
    tools.drop();
    await settle(tiles);
    expect(seenOf(tiles)).toEqual(before);
    expect(tools.where('lanes.minor.two-way')).toEqual(where);
  });

  it('is not all drawn while a near detail is of the rules before', async () => {
    const tiles = await open();
    const tools = toolsOf(tiles);
    tools.preview(proposed(tools, rules('wall.colour', { '#2255cc': 1 })));
    const { ref } = tools.where('wall.colour').tiles[0]!.sample[0]!;
    const seen = new Set<string>();
    // The tile is painted at once, and its near detail waits for a job.
    for (let i = 0; i < 3000 && tools.where('wall.colour').rebuilding; i++) {
      if (slotOf(tiles, 'L1').state === 'complete' && !isInPaint(tiles)) seen.add('near alone');
      if (tiles.explain(ref)?.rebuilding) seen.add('explained');
      tiles.tick(performance.now());
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect([...seen].sort()).toEqual(['explained', 'near alone']);
    expect(tools.where('wall.colour')).toMatchObject({ rebuilding: 0, failed: 0 });
    // So that a picture may be taken now.
    expect(tiles.explain(ref)?.rebuilding).toBeFalsy();
    expect(seenOf(tiles)).toEqual(seenOf(await open(tiles.sheets)));
  });

  it('says of a tile that failed that it did, and not that it is to come', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tiles = await open();
    const tools = toolsOf(tiles);
    Object.assign(page, { fails: 'build', always: true });
    // All of the tile is built for it: the outline is on its ground.
    const [from, to] = [unitToLonLat(...at(1000, 1000)), unitToLonLat(...at(3000, 3000))];
    const polygon: Region['polygon'] = [
      [from.lon, from.lat],
      [to.lon, from.lat],
      [to.lon, to.lat],
      [from.lon, to.lat],
    ];
    tiles.setSheets({ ...world, region: { name: 'r', polygon, sheet: { 'height.default': 5 } } });
    expect(tools.where('height.default')).toMatchObject({ rebuilding: 1, failed: 0 });
    for (let i = 0; i < 3000 && slotOf(tiles, 'L1').state !== 'failed'; i++) {
      tiles.tick(performance.now());
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(tools.where('height.default')).toMatchObject({
      ...{ rebuilding: 0, failed: 1, tiles: [{ rebuilding: false, failed: true }] },
    });
    error.mockRestore();
  });

  it('says so too of a tile whose near detail failed for good, which is drawn without it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tiles = await open();
    const tools = toolsOf(tiles);
    Object.assign(page, { fails: 'detail', always: true });
    tools.preview(proposed(tools, rules('lanes.minor.two-way', 2)));
    expect(tools.where('lanes.minor.two-way')).toMatchObject({ rebuilding: 1, failed: 0 });
    await settle(tiles);
    expect(slotOf(tiles, 'N')).toMatchObject({ state: 'failed', made: undefined });
    expect(tools.where('lanes.minor.two-way')).toMatchObject({ won: 0, rebuilding: 0, failed: 1 });
    expect(tools.where('height.default')).toMatchObject({ rebuilding: 0, failed: 1 });
    // The rules before are another chance.
    page.fails = '';
    tools.drop();
    await settle(tiles);
    expect(tools.where('lanes.minor.two-way')).toMatchObject({ won: 2, rebuilding: 0, failed: 0 });
    error.mockRestore();
  });
});

describe('a preview that costs a near detail its streets', () => {
  // Of a street for both directions, four lanes each.
  const edit = { rules: [{ rule: 'lanes.minor.two-way', value: 4 }] };
  const lack = {
    ...{ tile: key, layers: ['streets', 'rail'] },
    error:
      "import: streets and rails left out after import_failed: TypeError: Cannot read properties of undefined (reading 'y')",
  };
  const whole = { built: 1, awaited: 0, lacking: [] };

  it('is told by the preview, by `where`, and by the comparison, which is not well then', async () => {
    const tiles = await open(world, 'tile');
    const tools = toolsOf(tiles);
    page.stopsAt = '8';
    const proposal = tools.propose(edit, tools.read().readVersion);
    expect(tools.where('lanes.minor.two-way').nearDetail).toEqual(whole);
    // Before it is drawn nobody knows, and all three say that.
    const unknown = { built: 0, awaited: 1, lacking: [] };
    expect(tools.compare(proposal)).toMatchObject({
      ...{ ok: true, canFail: false },
      nearDetail: { ...unknown, lost: [], note: expect.stringMatching(/preview it/) as string },
    });
    const note = expect.stringMatching(/ask again once they are drawn/) as string;
    expect(tools.preview(proposal)).toMatchObject({ nearDetail: { ...unknown, note } });
    expect(tools.where('height.default').nearDetail).toEqual({ ...unknown, note });
    expect(tools.compare(proposal)).toMatchObject({
      ...{ ok: true, canFail: false, nearDetail: { ...unknown, lost: [], note } },
    });
    await settle(tiles);
    // The importer leaves them out each time, and still it is no near detail to be content with.
    const [near] = tiles.report().near;
    expect(near!.reason).toMatch(/^import: streets and rails left out/);
    expect(near).not.toHaveProperty('lasting');

    const known = { built: 1, awaited: 0, lacking: [lack] };
    expect(tools.where('lanes.minor.two-way')).toMatchObject({ rebuilding: 0, failed: 0 });
    expect(tools.where('lanes.minor.two-way').nearDetail).toEqual(known);
    const compared = tools.compare(proposal);
    expect(compared).toMatchObject({ ok: false, canFail: true, outside: { objects: 0 } });
    expect(compared).toMatchObject({ nearDetail: { ...known, lost: [lack] } });
    // The same again leaves the tile as it is drawn, so that its answer is of that.
    expect(tools.preview(proposal)).toMatchObject({ status: 'previewed', nearDetail: known });
    await settle(tiles);
    expect(tools.compare(proposal)).toMatchObject({ ok: false, nearDetail: { lost: [lack] } });

    tools.drop();
    await settle(tiles);
    expect(tools.where('lanes.minor.two-way').nearDetail).toEqual(whole);
  });

  it('is well where it lacks no more than before', async () => {
    page.spoils = 'trees';
    const tiles = await open(world, 'tile');
    const tools = toolsOf(tiles);
    const lacking = [{ tile: key, layers: ['trees'], error: 'trees: made to fail' }];
    expect(tools.where('height.default').nearDetail).toEqual({ ...whole, lacking });
    const colour = { rules: [{ rule: 'wall.colour', value: { '#2255cc': 1 } }] };
    const proposal = tools.propose(colour, tools.read().readVersion);
    tools.preview(proposal);
    await settle(tiles);
    expect(tools.compare(proposal)).toMatchObject({
      ...{ ok: true, canFail: true, nearDetail: { ...whole, lacking, lost: [] } },
    });
  });

  it('is not well where the near detail fails altogether', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tiles = await open(world, 'tile');
    const tools = toolsOf(tiles);
    Object.assign(page, { fails: 'detail', always: true });
    const proposal = tools.propose(edit, tools.read().readVersion);
    tools.preview(proposal);
    await settle(tiles);
    const lost = [
      { tile: key, layers: ['all'], error: expect.stringMatching(/made to fail$/) as string },
    ];
    expect(tools.compare(proposal)).toMatchObject({
      ...{ ok: false, nearDetail: { built: 0, awaited: 0, lacking: lost, lost } },
    });
    error.mockRestore();
  });
});

describe('a near detail that is not there yet, or not any more', () => {
  const blue = { rules: [{ rule: 'wall.colour', value: { '#2255cc': 1 } }] };
  /** Goes on past the pause before the next try of what failed, so many times. */
  const tries = async (tiles: Page, n: number) => {
    const now = performance.now.bind(performance);
    let past = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + past);
    for (let i = 0; i < n; i++) {
      // Longer than any pause.
      past += 200_000;
      await settle(tiles);
    }
    clock.mockRestore();
  };

  it('is awaited while another try is to come, and not told as lost', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tiles = await open(world, 'tile');
    const tools = toolsOf(tiles);
    Object.assign(page, { fails: 'detail', always: true, late: true });
    const proposal = tools.propose(blue, tools.read().readVersion);
    tools.preview(proposal);
    await settle(tiles);
    expect(slotOf(tiles, 'N').state).toBe('failed');
    expect(tools.where('wall.colour').nearDetail).toMatchObject({ built: 0, awaited: 1 });
    expect(tools.compare(proposal)).toMatchObject({
      ok: true,
      nearDetail: { awaited: 1, lacking: [], lost: [] },
    });
    // The last try ends the waiting: it is given up.
    await tries(tiles, 3);
    expect(tools.compare(proposal)).toMatchObject({
      ok: false,
      nearDetail: { awaited: 0, lost: [{ tile: key, layers: ['all'] }] },
    });
    // It is asked for on and on, since only the network failed. Nobody is told to wait for that, also not
    // while such a try is under way.
    const before = sent.length;
    const told = new Set<string>(),
      states = new Set<string>();
    let past = 1_000_000;
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + past);
    for (
      let i = 0;
      i < 100 && !(sent.length > before && slotOf(tiles, 'N').state === 'failed');
      i++
    ) {
      tiles.tick(performance.now());
      const { rebuilding, failed, nearDetail } = tools.where('wall.colour');
      told.add(JSON.stringify({ rebuilding, failed, awaited: nearDetail.awaited }));
      states.add(slotOf(tiles, 'N').state);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(sent.length).toBeGreaterThan(before);
    expect(states).toContain('queued');
    expect([...told]).toEqual([JSON.stringify({ rebuilding: 0, failed: 1, awaited: 0 })]);
    // The network is there again, and so is the near detail.
    page.fails = '';
    past += 200_000;
    await settle(tiles);
    clock.mockRestore();
    expect(tools.compare(proposal)).toMatchObject({
      ...{ ok: true, nearDetail: { built: 1, awaited: 0, lost: [] } },
    });
    error.mockRestore();
  });

  it('is told as failed once its tile is given up, so that nobody waits for it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tiles = await open(world, 'tile');
    const tools = toolsOf(tiles);
    Object.assign(page, { fails: 'build', always: true });
    const lon = unitToLonLat(...at(1000, 1000)).lon,
      { lat } = unitToLonLat(...at(1000, 1000)),
      to = unitToLonLat(...at(3000, 3000));
    // All of the tile is built for it: the outline is on its ground.
    const polygon: Region['polygon'] = [
      [lon, lat],
      [to.lon, lat],
      [to.lon, to.lat],
    ];
    tiles.setSheets({ ...world, region: { name: 'r', polygon, sheet: { 'height.default': 5 } } });
    await settle(tiles);
    expect(tools.where('height.default')).toMatchObject({ failed: 1, nearDetail: { awaited: 1 } });
    await tries(tiles, 3);
    expect(tools.where('height.default')).toMatchObject({
      ...{ rebuilding: 0, failed: 1 },
      nearDetail: {
        ...{ built: 0, awaited: 0 },
        lacking: [
          { tile: key, layers: ['all'], error: expect.stringMatching(/^its tile failed: /) },
        ],
      },
    });
    error.mockRestore();
  });
});

describe('a near detail that is no longer asked for', () => {
  const east = { ...home, x: home.x + 1 };
  const lanes = withRule('lanes.minor.two-way', 2),
    blue = withRule('wall.colour', { '#2255cc': 1 });
  const nearOf = (tiles: Page) => [
    slotOf(tiles, 'N')?.madeWith,
    slotOf(tiles, 'N', east)?.madeWith,
  ];
  /** The near details that are drawn, and whether they are by the rules in force. */
  const shown = (tiles: Page) =>
    [...(tiles as unknown as { plan: { drawn: Map<string, unknown> } }).plan.drawn.keys()]
      .filter((name) => name.startsWith('N '))
      .sort();
  const held = (tiles: Page) =>
    (tiles as unknown as { plan: { budget: { held(name: string): number } } }).plan.budget.held(
      `N ${key}`,
    );
  const marks = (tiles: Page) => {
    const { rebuilding, failed } = toolsOf(tiles).where('lanes.minor.two-way');
    return { rebuilding, failed };
  };
  const current = { rebuilding: 0, failed: 0 };
  // Coarse tiles are not made here, and say so.
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => undefined));
  afterEach(() => void vi.restoreAllMocks());
  const openBy = (select: 'rings' | 'levels') =>
    open(world, 'tile', patchSet([]), allLayers, { select });

  for (const select of ['rings', 'levels'] as const) {
    it(`stays drawn while the rules are the same (${select})`, async () => {
      const tiles = await openBy(select);
      look(tiles, 1);
      await settle(tiles);
      expect(shown(tiles)).toEqual([`N ${key}`, `N ${tileKey(east)}`]);
      // Also by rules that change nothing of it.
      tiles.setSheets(withRule('lanes.primary.one-way', 3));
      await settle(tiles);
      expect(shown(tiles)).toEqual([`N ${key}`, `N ${tileKey(east)}`]);
      expect(marks(tiles)).toEqual(current);
    });

    it(`goes with an edit that reaches it, and comes back by the new rules (${select})`, async () => {
      const tiles = await openBy(select);
      look(tiles, 1);
      await settle(tiles);
      expect(held(tiles)).toBeGreaterThan(0);
      tiles.setSheets(lanes);
      // At once: no picture has old lanes beside new ones. Its tile is drawn in its own view, which these
      // rules leave as it is.
      expect(slotOf(tiles, 'N')).toBeUndefined();
      expect(slotOf(tiles, 'L1').made).toMatchObject({ detail: undefined });
      expect(slotOf(tiles, 'L1').made!.buildings!.visible).toBe(true);
      expect(held(tiles)).toBe(0);
      await settle(tiles);
      expect(shown(tiles)).toEqual([`N ${tileKey(east)}`]);
      expect(marks(tiles)).toEqual(current);
      expect(done().filter((job) => job.endsWith(key) && !job.startsWith('coarse'))).toEqual([]);
      sent = [];
      look(tiles, 0);
      await settle(tiles);
      expect(done()).toContain(`detail ${key}`);
      expect(marks(tiles)).toEqual(current);
      expect(drawn(tiles)).toEqual(drawn(await open(lanes, 'tile')));
    });

    it.each([
      ['lanes', lanes],
      ['a colour', blue],
    ])(`goes if the camera leaves before an edit of %s is done (${select})`, async (_, sheets) => {
      const tiles = await openBy(select);
      tiles.setSheets(sheets);
      expect(marks(tiles)).toMatchObject({ rebuilding: 1 });
      const before = nearOf(tiles)[0];
      look(tiles, 1);
      await settle(tiles);
      expect(shown(tiles)).toEqual([`N ${tileKey(east)}`]);
      expect(marks(tiles)).toEqual(current);
      expect(held(tiles)).toBe(0);
      look(tiles, 0);
      await settle(tiles);
      expect(nearOf(tiles)[0]).not.toBe(before);
      expect(marks(tiles)).toEqual(current);
      expect(seenOf(tiles)).toEqual(seenOf(await open(sheets, 'tile')));
    });
  }

  it('is not counted as one that is built for the edit', async () => {
    const tiles = await openBy('rings');
    look(tiles, 1);
    await settle(tiles);
    tiles.setSheets(lanes);
    await settle(tiles);
    // The one in the east reads the street that comes over the edge.
    expect(tiles.lastChange!.nearWhole).toMatchObject({ streets: 1, unmade: 0 });
    // Nor where the camera has left it, and no selection has said so yet.
    look(tiles, 0);
    await settle(tiles);
    look(tiles, 5);
    tiles.setSheets(world);
    const { nearWhole } = tiles.lastChange!;
    expect(Object.values(nearWhole).reduce((sum, n) => sum + n, 0)).toBe(0);
  });
});

describe('two near details side by side', () => {
  const east = { ...home, x: home.x + 1 };
  const openTwo = (sheets = world, patches = patchSet([])) =>
    open(sheets, 'tile', patches, allLayers, { near: 1, detail: 2 });

  it('are built each for the lanes of its own streets, and of those over the edge between them', async () => {
    page.twin = true;
    const tiles = await openTwo();
    look(tiles, 0.2);
    await settle(tiles);
    sent = [];
    const partsOf = (tile: TileId) =>
      [...slotOf(tiles, 'L1', tile).made!.detail!.parts.values()].map((part) => part);
    expect(tiles.report().near.map(({ state }) => state)).toEqual(['done', 'done']);
    const lanesOf = (tile: TileId) => slotOf(tiles, 'L1', tile).made!.detail!.stats!.lanes;
    const rulesOf = (tile: TileId) => [...new Set(lanesOf(tile).map(({ rule }) => rule))].sort();
    expect(rulesOf(home)).toEqual(['lanes.minor.two-way']);
    expect(rulesOf(east)).toEqual(['lanes.minor.two-way', 'lanes.tertiary.two-way']);

    // Of a street in the east alone.
    const [here, there] = [partsOf(home), partsOf(east)];
    const sheets = withRule('lanes.tertiary.two-way', 2);
    tiles.setSheets(sheets);
    await settle(tiles);
    expect(done()).toEqual([`detail ${tileKey(east)}`]);
    expect(did(tiles)).toEqual({ nearWhole: { streets: 1 } });
    for (const [i, part] of partsOf(home).entries()) expect(part).toBe(here[i]);
    for (const [i, part] of partsOf(east).entries()) expect(part).not.toBe(there[i]);
    const tools = toolsOf(tiles);
    expect(tools.where('lanes.tertiary.two-way')).toMatchObject({
      ...{ won: 1, rebuilding: 0, tiles: [{ tile: tileKey(east) }] },
    });
    // The street over the edge is drawn by both, and told once.
    expect(tools.where('lanes.minor.two-way')).toMatchObject({
      ...{ won: 2, tiles: [{ tile: key }] },
    });
    sent = [];
    tiles.setSheets({ world: { ...sheets.world, 'lanes.minor.two-way': 2 } });
    await settle(tiles);
    expect(done().sort()).toEqual([`detail ${key}`, `detail ${tileKey(east)}`]);
    expect(did(tiles)).toEqual({ nearWhole: { streets: 2 } });
  });

  it('have one city kept, of the one built last, and each edit draws what a new page does', async () => {
    page.twin = true;
    const tiles = await openTwo();
    look(tiles, 0.2);
    await settle(tiles);
    expect(tiles.report().kept).toMatchObject({ tile: tileKey(east) });
    // The first edit of the other one takes its place, and the next one there uses it.
    const taken = [];
    for (const height of [17, 18]) {
      tiles.setSheets(world, flat({ height }));
      await settle(tiles);
      taken.push(tiles.report().kept);
    }
    expect(taken).toMatchObject([
      { tile: key, used: false },
      { tile: key, used: true },
    ]);
    // A rule that reaches both imports for both: each takes the other's place.
    const blue = withRule('wall.colour', { '#2255cc': 1 });
    sent = [];
    tiles.setSheets(blue, flat({ height: 18 }));
    await settle(tiles);
    expect(done().filter((job) => job.startsWith('detail'))).toHaveLength(2);
    expect(tiles.report().kept).toMatchObject({ used: false });
    const fresh = await openTwo(blue, flat({ height: 18 }));
    look(fresh, 0.2);
    await settle(fresh);
    for (const tile of [home, east])
      expect(drawn(tiles, tile).near).toEqual(drawn(fresh, tile).near);
  });
});
