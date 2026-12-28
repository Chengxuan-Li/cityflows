// Prototype (not for main): edits of the rules and of the patches on the page (dev/globe/tiles.ts), with
// the workers' own jobs run in this thread on a small town: what is built again, what stays the very
// object it was, and that what is drawn then is what a page would draw that began with those rules.
import { Mesh, type BufferAttribute, type BufferGeometry } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './globe-town';
import type { DetailLayer } from '../../dev/globe/detail';
import { idsOf } from '../../dev/globe/ids';
import type { BuildJob } from '../../dev/globe/job-build';
import type { DetailJob } from '../../dev/globe/job-detail';
import type { RebuildJob } from '../../dev/globe/job-rebuild';
import { EXTENT, tileKey, unitToLonLat, type TileId, type Unit } from '../../dev/globe/overture';
import { patchSet, readPatchFile, type PatchValues } from '../../dev/globe/patches';
import { worldSheet, type Property, type Sheet, type Sheets } from '../../dev/globe/sheets';
import type { Layer } from '../../dev/globe/tile-layer';
import type { Slot } from '../../dev/globe/tile-plan';

const home = { z: 14, x: 8549, y: 5695 };
const page = vi.hoisted(() => ({
  /** What the worker that is at work posts to. */
  post: (() => undefined) as (message: unknown) => void,
  /** Set: a job of this type fails once. */
  fails: '',
}));
vi.mock('../../dev/globe/worker-data', async (original) => {
  const { town } = await import('./globe-town');
  const home = { z: 14, x: 8549, y: 5695 };
  const isHome = ({ x, y }: TileId) => x === home.x && y === home.y;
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
  const none = { landCover: [], water: [], land: [], landUse: [], infrastructure: [] };
  const over = ({ x, y }: TileId) => x === home.x >> 1 && y === home.y >> 1;
  return {
    ...(await original<object>()),
    loadBuildings: (_: number, tile: TileId) =>
      Promise.resolve(isHome(tile) ? made().own : { buildings: [], parts: [] }),
    loadBase: (_: number, tile: TileId) => Promise.resolve(over(tile) ? made().facts : none),
    loadStreets: (_: number, tile: TileId) =>
      Promise.resolve(isHome(tile) ? made().facts : { segments: [], connectors: [] }),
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
const { Tiles } = await import('../../dev/globe/tiles');

type Job = BuildJob | DetailJob | RebuildJob;
/** The jobs that were sent, with whether they were done. */
let sent: Job[] = [];
class Worker {
  onmessage?: (event: { data: unknown }) => void;
  terminate() {}
  private line = Promise.resolve();
  postMessage(job: Job | { type: 'cancel' }) {
    if (job.type === 'cancel') return;
    const copy = structuredClone(job);
    sent.push(copy);
    this.line = this.line.then(async () => {
      page.post = (data) => this.onmessage?.({ data });
      const { id, type } = copy;
      try {
        if (page.fails === type) throw new Error(((page.fails = ''), 'made to fail'));
        await jobs[type]!(copy as never);
      } catch (error) {
        page.post({ type: 'error', id, message: String((error as Error).stack), late: false });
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
async function open(sheets = world, block: 'tile' | 'quarter' = 'quarter', patches = patchSet([])) {
  const tiles = new Tiles(
    structuredClone(sheets),
    {
      ...{ select: 'rings' as const, near: 0, far: 1, detail: 1, release: 'test' },
      ...{ useCache: false, workers: 1, cells: 80, landCover: false, crowns: 'kit' as const },
      layers: ['streets', 'ground', 'buildings', 'trees', 'bridges', 'decor'],
      block,
    },
    () => new Worker() as never,
  );
  tiles.fetcher.fetch = () => Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 });
  if (patches.files.length) tiles.setSheets(tiles.sheets, patches);
  const [ux, uy] = at(2048, 2048);
  const { lon, lat } = unitToLonLat(ux, uy);
  tiles.enter(lon, lat);
  tiles.see({
    ...{ camera: { ux, uy, heightM: 500 }, target: { ux, uy, heightM: 0 } },
    ...{ fovDeg: 42, aspect: 1.4, heightPx: 900, farM: 90_000, clearM: 24_000 },
  });
  await settle(tiles);
  sent = [];
  return tiles;
}
const slotOf = (tiles: Page, level: string) =>
  (tiles as unknown as { plan: { slots: Map<string, Slot<Layer>> } }).plan.slots.get(
    `${level} ${tileKey(home)}`,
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
function drawn(tiles: Page) {
  const layer = slotOf(tiles, 'L1').made!;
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

describe('an edit on the page', () => {
  it('that changes no resolved style starts no job', async () => {
    const tiles = await open();
    const was = objects(tiles);
    // The one garage has a height; and the patch says what the rule says.
    tiles.setSheets(withRule('height.outbuilding', 2.2));
    await settle(tiles);
    expect(done()).toEqual([]);
    expect(tiles.lastChange).toMatchObject({ tiles: 0, buildings: 0 });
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
    expect(tiles.lastChange).toMatchObject({ tiles: 1, inPlace: 1, layers: 0, buildings: 1 });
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

  it('of a rule that many ask makes the layer of buildings, and nothing else of the tile', async () => {
    const tiles = await open();
    const was = objects(tiles);
    const sheets = withRule('roof.shape', { hipped: 1 });
    tiles.setSheets(sheets);
    await settle(tiles);
    expect(done()).toEqual([`rebuild ${key}`, `detail buildings 0,1 ${key}`]);
    staysBut(tiles, was, [0, 1]);
    expect(objects(tiles).buildings).not.toBe(was.buildings);
    expect(tiles.lastChange).toMatchObject({ inPlace: 0, layers: 1 });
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

  it('that only paints builds the near detail’s buildings, by blocks', async () => {
    const tiles = await open();
    const was = objects(tiles);
    const patches = house({ wallColour: '#2255cc' });
    tiles.setSheets(tiles.sheets, patches);
    await settle(tiles);
    expect(done()).toEqual([`detail buildings 0 ${key}`]);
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
