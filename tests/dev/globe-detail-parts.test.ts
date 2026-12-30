// Prototype (not for main): the near detail in parts (dev/globe/detail.ts, job-detail.ts,
// detail-layer.ts). In what order a job makes and sends them, where it can be stopped, what each
// takes the place of on the page, and how the quarters of a tile share its objects.
import {
  BoxGeometry,
  CanvasTexture,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
} from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import { cancelJob, isCancelled, jobEnded, jobStarted } from '../../dev/globe/cancel';
import {
  buildDetail,
  detailLayers,
  detailParts,
  type DetailLayer,
  type DetailOptions,
  type DetailPart,
} from '../../dev/globe/detail';
import { DetailLayers } from '../../dev/globe/detail-layer';
import { groundMesh } from '../../dev/globe/ground';
import { idsOf, rangesOf } from '../../dev/globe/ids';
import type { DetailJob, DetailMessage, PartMessage } from '../../dev/globe/job-detail';
import { lightGround } from '../../dev/globe/layout';
import {
  EXTENT,
  lonLatToUnit,
  tileFrame,
  tileKey,
  toLocal,
  type TileId,
  type Unit,
} from '../../dev/globe/overture';
import { summaryBytes } from '../../dev/globe/near-summary';
import { Packer } from '../../dev/globe/pack';
import { middleOf, nearestFirst, quarterAt } from '../../dev/globe/quarters';
import { settled } from '../../dev/globe/seams';
import { worldSheet, type Sheets } from '../../dev/globe/sheets';
import type { Layer } from '../../dev/globe/tile-layer';
import { STUCK_MS } from '../../dev/globe/tile-plan';
import { Tiles, type Settings } from '../../dev/globe/tiles';
import { boxOf } from '../../dev/globe/units';
import { unpack } from '../../dev/globe/unpack';
import type { Element } from '../../src/render3d/style-looks';
import { town } from './globe-town';

const posted = vi.hoisted(() => [] as unknown[]);
/** Counts down with each block that is built: the water of the one it ends at fails; 0: of none. */
const water = vi.hoisted(() => ({ failsIn: 0 }));
vi.mock('../../src/render3d/water', async (original) => {
  const real = await original<typeof import('../../src/render3d/water')>();
  return {
    ...real,
    buildWater: (...args: Parameters<typeof real.buildWater>) => {
      if (water.failsIn && --water.failsIn === 0) throw new Error('no water');
      return real.buildWater(...args);
    },
  };
});
/** The footpaths of a near detail, as each of those who draw from them got them. */
const footpaths = vi.hoisted(() => [] as unknown[]);
vi.mock('../../src/render/walk-geometry', async (original) => {
  const real = await original<typeof import('../../src/render/walk-geometry')>();
  return {
    ...real,
    walkGeometry: (...asked: Parameters<typeof real.walkGeometry>) => {
      const shapes = real.walkGeometry(...asked);
      footpaths.push(shapes);
      return shapes;
    },
  };
});
/** How often a near detail asked what plants give way to. */
const clearances = vi.hoisted(() => ({ made: 0 }));
vi.mock('../../src/render/vegetation', async (original) => {
  const real = await original<typeof import('../../src/render/vegetation')>();
  return {
    ...real,
    vegetationClearance: (...asked: Parameters<typeof real.vegetationClearance>) => {
      clearances.made++;
      return real.vegetationClearance(...asked);
    },
  };
});

const loads = vi.hoisted(() => ({
  /** What the job asked for again, and how much it had posted by then. */
  signs: [] as [theme: string, posted: number][],
  heights: () => Promise.resolve(),
  /** The street tiles that were asked for, and those that do not come. */
  streets: [] as TileId[],
  fails: (() => false) as (tile: TileId) => boolean,
  /** Whether they came, but cannot be read. */
  broken: false,
  Refused: undefined as (new (why: string) => Error) | undefined,
  /** Those the archive does not have. */
  empty: (() => false) as (tile: TileId) => boolean,
}));
vi.mock('../../dev/globe/worker-data', async (original) => {
  const { town } = await import('./globe-town');
  const made = () => town({ z: 14, x: 8549, y: 5695 });
  const real = await original<typeof import('../../dev/globe/worker-data')>();
  loads.Refused = real.Refused;
  return {
    ...real,
    loadBuildings: (_: number, tile: TileId) =>
      Promise.resolve(tile.x === 8549 ? made().own : { buildings: [], parts: [] }),
    loadBase: () => Promise.resolve(made().facts),
    loadStreets: (_: number, tile: TileId) => {
      loads.streets.push(tile);
      return loads.fails(tile)
        ? Promise.reject(loads.broken ? new Error('unreadable') : new loads.Refused!('no net'))
        : Promise.resolve(loads.empty(tile) ? { segments: [], connectors: [] } : made().facts);
    },
    baseFor: (base: object) => base,
    loadHeights: () => loads.heights(),
    heightAt: made().heightAt,
    decodedMs: () => 0,
    request: (_job: number, theme: string) => {
      loads.signs.push([theme, posted.length]);
      return Promise.reject(new Error('refused'));
    },
    post: (message: unknown, transfer: Transferable[] = []) =>
      posted.push(
        structuredClone(message, { transfer: transfer.filter((t) => t instanceof ArrayBuffer) }),
      ),
  };
});
const { detail } = await import('../../dev/globe/job-detail');
const { NetworkFailure } = await import('../../dev/globe/worker-data');

const here = { z: 14, x: 8549, y: 5695 };
const ORDER = ['streets', 'ground', 'buildings', 'water', 'trees'];
/** The layers as they come: first what is made without a building. Three are in two parts, of which the
 * decor's second is made with the buildings, whose roofs it may stand on. */
const SENT = [
  ...['streets', 'streets rest', 'ground', 'bridges', 'rail', 'buildings', 'decor rest'],
  ...['water', 'trees', 'bridges rest', 'greenery', 'airport', 'decor'],
];
const nameOf = ({ name, rest }: { name: string; rest?: true }) => (rest ? `${name} rest` : name);
const options: DetailOptions = {
  layers: detailLayers,
  cells: 160,
  landCover: false,
  crowns: 'kit',
};
const townAt = (tile: TileId) => {
  const { own, facts, heightAt } = town(tile);
  // The one house over the lines between the tile's quarters, most of it in the south-east.
  const at = (x: number, y: number) => [tile.x * EXTENT + x, tile.y * EXTENT + y] as Unit;
  own.buildings.push({
    ...own.buildings[0]!,
    id: 'gers-w900',
    geometry: [[at(2030, 2040), at(2100, 2040), at(2100, 2080), at(2030, 2080)]],
    props: {
      ...own.buildings[0]!.props,
      sources: JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: 'w900@1' }]),
    },
  });
  const frame = tileFrame(tile);
  const { features } = assembleBuildings(frame, own, [], { world: worldSheet });
  return { frame, facts, features, heightAt };
};

describe('the parts of a tile’s near detail', () => {
  it('come in order, a layer each, with pauses before the first', () => {
    const { frame, facts, features, heightAt } = townAt(here);
    const steps = [...detailParts(frame, facts, features, heightAt, options)];
    const parts = steps.filter((step): step is DetailPart => Boolean(step));
    expect(parts.map(nameOf)).toEqual(SENT);
    expect(new Set(parts.map(({ name }) => name))).toEqual(new Set(detailLayers));
    expect(detailLayers.slice(0, 5)).toEqual(ORDER);
    for (const { name, layer } of parts)
      for (const object of layer.objects) expect(object.layer).toBe(name);
    // Reading the facts, importing, compiling, heights and surfaces are stages of their own.
    expect(steps.findIndex(Boolean)).toBeGreaterThan(5);
  });

  it('leave out a layer that is not asked for', () => {
    const { frame, facts, features, heightAt } = townAt(here);
    const layers: DetailLayer[] = ['water', 'streets'];
    const { parts, stats } = buildDetail(frame, facts, features, heightAt, { ...options, layers });
    expect(stats.errors).toEqual([]);
    expect(parts.map(({ name }) => name)).toEqual(['streets', 'streets', 'water']);
  });
});

describe('what is to be hosted', () => {
  /** The town with all that once gave way to a house, and a house there: a track that rises to a bridge and
   * one that goes down into a tunnel, streets that do the same, a kerb, a footpath and a school's ground. */
  const builtUp = (tile: TileId) => {
    const { frame, facts, heightAt } = townAt(tile);
    const { own } = town(tile);
    const at = (x: number, y: number) => [tile.x * EXTENT + x, tile.y * EXTENT + y] as Unit;
    const box = (x: number, y: number, w: number, h: number) => [
      ...[at(x, y), at(x + w, y)],
      ...[at(x + w, y + h), at(x, y + h)],
    ];
    const said = (record: string) => ({
      sources: JSON.stringify([
        { property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` },
      ]),
    });
    const between = [0.45, 0.55];
    /** From side to side of the tile, its middle over or under the street that crosses there. */
    const across = (n: number, y: number, props: object, flag?: string) => {
      const ends = [at(-60, y), at(4150, y)];
      const flags = JSON.stringify([{ values: [flag], between }]);
      const level = flag === 'is_bridge' ? 1 : -1;
      facts.segments.push({
        ...{ id: `gers-w80${n}`, type: 2, crosses: false, geometry: [ends] },
        props: {
          ...{ ...props, ...said(`w80${n}`) },
          connectors: JSON.stringify(
            ends.map((_, i) => ({ connector_id: `gers-n80${n}${i}`, at: i })),
          ),
          ...(flag && {
            [(props as { subtype: string }).subtype === 'rail' ? 'rail_flags' : 'road_flags']:
              flags,
            level_rules: JSON.stringify([{ value: level, between }]),
          }),
        },
      });
      for (const [i, end] of ends.entries())
        facts.connectors.push({
          ...{ id: `gers-n80${n}${i}`, type: 1, crosses: false, geometry: [[end]] },
          props: said(`n80${n}${i}`),
        });
    };
    const track = { subtype: 'rail', class: 'standard_gauge' },
      street = { subtype: 'road', class: 'residential' };
    across(0, 600, track, 'is_bridge');
    across(1, 1000, track, 'is_tunnel');
    across(2, 3600, street, 'is_tunnel');
    across(3, 3900, street, 'is_bridge');
    across(4, 2450, { subtype: 'road', class: 'footway' });
    // A school's ground.
    facts.landUse.push({
      ...{ id: 'gers-w805', type: 3, crosses: false, geometry: [box(900, 3000, 500, 400)] },
      props: { ...said('w805'), class: 'school', source_tags: '{"amenity":"school"}' },
    });
    const places = [
      // Beside the tracks where their slopes have room, and beside the streets' ramp and bridge.
      ...[box(1520, 612, 90, 40), box(1520, 1012, 90, 40)],
      ...[box(1740, 3614, 90, 40), box(1740, 3914, 90, 40)],
      // Over the kerb and the pavement, on the footpath, and on the school's ground.
      ...[box(1200, 2006, 90, 40), box(1200, 2440, 90, 40), box(1100, 3100, 90, 40)],
    ];
    for (const [i, ring] of places.entries())
      own.buildings.push({
        ...own.buildings[0]!,
        id: `gers-w81${i}`,
        geometry: [ring],
        props: { ...own.buildings[0]!.props, ...said(`w81${i}`) },
      });
    const { features } = assembleBuildings(frame, own, [], { world: worldSheet });
    return { frame, facts, features, heightAt };
  };

  it('is the same to the byte wherever the buildings stand, and without any', () => {
    const { frame, facts, features, heightAt } = builtUp(here);
    // Across the streets, and on the slope of the ground.
    const moved = features.map((house, i) => ({
      ...house,
      rings: house.rings.map((ring) => ring.map(({ x, y }) => ({ x: x + 40 + i, y: y - 25 }))),
    }));
    const drawn = (buildings: typeof features, height = heightAt) => {
      let summary = '';
      const { parts, stats } = buildDetail(frame, facts, buildings, height, options, [], {
        handOver: (_, made) => void (summary = Buffer.from(summaryBytes(made)).toString('base64')),
      });
      expect(stats.errors).toEqual([]);
      return new Map([
        ...parts.map(
          (part) =>
            [
              nameOf(part),
              JSON.stringify([
                { ...part.layer, textures: undefined, buffers: undefined },
                part.place,
                part.layer.buffers.map((buffer) => Buffer.from(buffer).toString('base64')),
              ]),
            ] as const,
        ),
        ['summary', summary] as const,
      ]);
    };
    const [as, none, other] = [features, [], moved].map((houses) => drawn(houses));
    const hosted = ['streets', 'streets rest', 'ground', 'bridges', 'rail', 'summary'];
    const unlike = (a = as!, b = as!) => hosted.filter((name) => a.get(name) !== b.get(name));
    expect([unlike(none), unlike(other)]).toEqual([[], []]);
    expect(other!.get('buildings')).not.toBe(as!.get('buildings'));
    // (All of these but the bridges once read the houses.)
    // Each of them has something at the houses: ground that is higher there changes it.
    const boxes = features.map(({ rings }) => boxOf(rings[0]!));
    const risen = (ux: number, uy: number) => {
      const { x, y } = toLocal(frame, [ux, uy]);
      const under = boxes.some((b) => x > b.minX && x < b.maxX && y > b.minY && y < b.maxY);
      return heightAt(ux, uy) + Number(under);
    };
    expect(unlike(drawn(features, risen))).toEqual(hosted);
  });
});

describe('the built density of a tile', () => {
  it('comes with its buildings, whatever else is made', () => {
    const { frame, facts, features, heightAt } = townAt(here);
    const densities = (layers: readonly DetailLayer[], quarters?: number[]) =>
      buildDetail(frame, facts, features, heightAt, { ...options, layers, quarters }).parts.flatMap(
        ({ name, block, density }) => (density ? [{ name, block, density }] : []),
      );
    const [whole, ...none] = densities(detailLayers);
    expect(none).toEqual([]);
    expect(whole).toMatchObject({ name: 'buildings', block: 0 });
    expect(whole!.density.data.some((value) => value > 0)).toBe(true);
    // It is the same picture of the whole tile, also with one layer, and with each quarter.
    expect(densities(['buildings'])).toEqual([whole]);
    expect(densities(['streets', 'greenery'])).toEqual([]);
    expect(densities(['buildings', 'streets'], [2, 1]).map(({ block }) => block)).toEqual([2, 1]);
  });
});

describe('what a tile costs', () => {
  it('what plants give way to is worked out only for a layer that has some', () => {
    const { frame, facts, features } = townAt(here);
    const madeFor = (...layers: DetailLayer[]) => {
      clearances.made = 0;
      buildDetail(frame, facts, features, heightAt, { ...options, layers });
      return clearances.made;
    };
    expect(madeFor('streets', 'buildings', 'water', 'bridges')).toBe(0);
    expect(madeFor('greenery')).toBe(1);
  });

  it('its footpaths are computed once, and those round its footbridges once more', () => {
    footpaths.length = 0;
    const { frame, facts, features } = townAt(here);
    const layers: DetailLayer[] = ['streets', 'ground', 'buildings', 'bridges'];
    buildDetail(frame, facts, features, heightAt, { ...options, layers });
    // The streets go by all of them, and the footbridges and the canopies over them by those of the summary.
    const lists = [...new Set(footpaths as unknown[][])];
    expect(footpaths.length).toBeGreaterThan(2);
    expect(lists).toHaveLength(2);
    expect(lists[1]!.length).toBeLessThan(lists[0]!.length);
  });

  const { frame, facts, features, heightAt } = townAt(here);
  const layers: DetailLayer[] = ['streets', 'ground'];
  const { parts, stats } = buildDetail(frame, facts, features, heightAt, { ...options, layers });

  it('its ground is the triangles of the terrain grid, but where streets cut them', () => {
    // 160 cells a side, two triangles each. With bounds off the grid's lines by a rounding error the
    // app's ground mesh takes the way for any bounds: 269,000.
    const { triangles } = stats.sizes.ground!;
    expect(triangles).toBeGreaterThan(160 * 160 * 1.5);
    expect(triangles).toBeLessThan(60_000);
    expect(parts.map(({ name }) => name)).toEqual(['streets', ...layers]);
  });

  it('its stages add up to the time it took', () => {
    const sum = Object.values(stats.stages).reduce((all, ms) => all + ms, 0);
    expect(sum / stats.totalMs).toBeGreaterThan(0.97);
    expect(sum / stats.totalMs).toBeLessThan(1.001);
  });
});

describe('the job', () => {
  const job = (id: number): DetailJob => ({
    type: 'detail',
    id,
    tile: here,
    sheets: { world: worldSheet },
    ...options,
    layers: [...detailLayers],
    release: 'test',
    useCache: false,
  });
  beforeEach(() => void (posted.length = 0));
  type Sent = PartMessage | DetailMessage;
  const run = async (id: number) => {
    jobStarted(id);
    try {
      await detail(job(id));
    } finally {
      jobEnded(id);
    }
  };

  it('posts each part when it is ready, and the measurements last', async () => {
    await run(1);
    const sent = posted as Sent[];
    expect(sent.map(({ type }) => type)).toEqual([...SENT.map(() => 'part'), 'detail']);
    const parts = sent.slice(0, -1) as PartMessage[];
    expect(parts.map(nameOf)).toEqual(SENT);
    const times = parts.map(({ atMs }) => atMs);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(times[0]).toBeLessThan(times.at(-1)!);
    expect((sent.at(-1) as DetailMessage).stats).toMatchObject({ ok: true, errors: [] });
  });

  it('gives trees that change with their distance, while the streets come in two parts', async () => {
    await run(4);
    const frame = tileFrame(here);
    const elements = new Map<Object3D, Element>();
    const layers = new DetailLayers(elements);
    const tile = { group: new Group(), trees: [] } as unknown as Layer;
    const eye = (awayM: number) => ({
      ux: frame.cx,
      uy: frame.cy + awayM / frame.mPerUnit,
      heightM: 500,
    });
    const parts = (posted.slice(0, -1) as PartMessage[]).map((message) => {
      const part = layers.make(tile, message, frame, eye(0));
      layers.join(tile, part, 0);
      return part;
    });
    expect(tile.detail!.parts.size).toBe(SENT.length);
    expect(parts.filter(({ trees }) => trees).map(({ name }) => name)).toEqual([
      'trees',
      'greenery',
    ]);
    const drawn = () => layers.treesDrawn([tile], eye(0));
    const near = drawn();
    expect(near.clump).toBe(0);
    expect(near['model-crown'] + near['low-crown']).toBeGreaterThan(100);
    // What is not a tree stays as it is.
    const streets = parts.filter(({ name }) => name === 'streets');
    expect(streets.map(({ rest }) => rest)).toEqual([undefined, true]);
    const others = () => streets.map(({ group }) => group.children.map(({ uuid }) => uuid));
    const before = others();
    layers.followTrees([tile], eye(6000), 1, () => undefined);
    expect(drawn().clump).toBeGreaterThan(20);
    expect(others()).toEqual(before);
  });

  it('reads the streets of the tiles beside its own, where there are any', async () => {
    loads.streets.length = 0;
    // The archive has no tile there (a 404): an answer, and no failure.
    loads.empty = (tile) => tile.x !== here.x || tile.y !== here.y;
    await run(5);
    loads.empty = () => false;
    expect(new Set(loads.streets.map(({ x, y }) => `${x}/${y}`)).size).toBe(9);
    expect((posted.at(-1) as DetailMessage).stats).toMatchObject({ ok: true, errors: [] });
  });

  it('lets the page hear of it before its first part, however long the stages take', async () => {
    // Each look at the clock finds it two seconds on.
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 2000));
    loads.signs.length = 0;
    await run(30);
    clock.mockRestore();
    // After the fetch, after the import, and after the compile.
    expect(loads.signs.filter(([, before]) => before === 0).length).toBeGreaterThanOrEqual(3);
    // A refused one costs nothing.
    expect((posted.at(-1) as DetailMessage).stats).toMatchObject({ ok: true, errors: [] });
  });

  it('is not done without a tile beside its own that did not come, but tried again later', async () => {
    loads.fails = (tile) => tile.x === here.x + 1 && tile.y === here.y;
    // `NetworkFailure` is what the worker calls `late` (tile-plan.ts `fail`).
    await expect(run(6)).rejects.toThrow(NetworkFailure);
    expect(posted).toEqual([]);
    await expect(run(7)).rejects.toThrow('14/8550/5695');
    loads.fails = () => false;
    await run(8);
    expect((posted.at(-1) as DetailMessage).stats).toMatchObject({ ok: true, errors: [] });
  });

  it('fails for good on a tile beside its own that cannot be read', async () => {
    loads.fails = (tile) => tile.x === here.x + 1 && tile.y === here.y;
    loads.broken = true;
    const failure = await run(9).catch((error: unknown) => error);
    Object.assign(loads, { fails: () => false, broken: false });
    expect(failure).not.toBeInstanceOf(NetworkFailure);
    expect(String(failure)).toMatch(/14\/8550\/5695.*unreadable/);
    expect(posted).toEqual([]);
  });

  it('stops between two stages once it is cancelled', async () => {
    const push = Array.prototype.push.bind(posted);
    // The page's message comes while the job is on what follows the ground.
    let sent = 0;
    posted.push = (...items) => {
      if ((items[0] as PartMessage).name === 'ground')
        setTimeout(() => {
          cancelJob(2);
          sent = posted.length;
        });
      return push(...items);
    };
    await expect(run(2)).rejects.toThrow('job 2 cancelled');
    Reflect.deleteProperty(posted, 'push');
    const names = (posted as PartMessage[]).map(({ name }) => name);
    expect(names.slice(0, 3)).toEqual(['streets', 'streets', 'ground']);
    // The one it was on may be done before the job looks; no other.
    expect(sent).toBeGreaterThanOrEqual(3);
    expect(names.length).toBeLessThanOrEqual(sent + 1);
    expect((posted as Sent[]).every(({ type }) => type === 'part')).toBe(true);
    expect(isCancelled(2)).toBe(false);
  });

  it('sends nothing more once it was cancelled before a part was out', async () => {
    const push = Array.prototype.push.bind(posted);
    posted.push = (...items) => {
      if ((items[0] as PartMessage).name === 'ground') cancelJob(4);
      return push(...items);
    };
    await expect(run(4)).rejects.toThrow('job 4 cancelled');
    Reflect.deleteProperty(posted, 'push');
    expect((posted as PartMessage[]).map(({ name }) => name)).toEqual([
      'streets',
      'streets',
      'ground',
    ]);
  });

  it('stops before its first part too', async () => {
    loads.heights = () => {
      setTimeout(() => cancelJob(3), 20);
      return Promise.resolve();
    };
    await expect(run(3)).rejects.toThrow('job 3 cancelled');
    loads.heights = () => Promise.resolve();
    expect(posted).toEqual([]);
  });
});

// --- On the page --------------------------------------------------------------------------------

const FREIBURG = [7.8522, 47.9959] as const;
const GROUND_M = 100;

/** Gives a tile's own view at once, and its near detail as the test says. */
class FakeWorker {
  static details: { worker: FakeWorker; job: DetailJob }[] = [];
  static cancelled: number[] = [];
  /** Set: a tile's own view fails. */
  static fails = false;
  onmessage?: (event: { data: unknown }) => void;
  terminate() {}
  send(data: object) {
    this.onmessage?.({ data });
  }
  postMessage(job: { type: string; id: number; tile: TileId }) {
    if (job.type === 'cancel') return void FakeWorker.cancelled.push(job.id);
    if (job.type === 'detail')
      return void FakeWorker.details.push({ worker: this, job: job as unknown as DetailJob });
    if (job.type === 'coarse') {
      const ground = lightGround(groundMesh(tileFrame(job.tile), () => GROUND_M));
      const stats = { bytes: 1000, errorM: 5 };
      const data = { type: 'coarse', id: job.id, ground, picks: [], stats };
      return queueMicrotask(() => this.send(data));
    }
    if (job.type !== 'build') return;
    if (FakeWorker.fails) {
      const data = { type: 'error', id: job.id, message: 'no ground', late: false };
      return queueMicrotask(() => this.send(data));
    }
    const box = new BoxGeometry(20, 20, 20).toNonIndexed().attributes;
    const packed = (name: 'position' | 'normal') => ({
      array: box[name]!.array,
      itemSize: 3,
      normalized: false,
    });
    const ground = lightGround(groundMesh(tileFrame(job.tile), () => GROUND_M));
    const stats = { bytes: 1000, buildings: 1, cache: 'miss' };
    queueMicrotask(() => {
      this.send({
        type: 'first',
        id: job.id,
        ground,
        buildings: { attributes: { position: packed('position'), normal: packed('normal') } },
        picks: [],
        stats,
      });
      const trees = new Float32Array([5, GROUND_M, 5, 9, 0]);
      this.send({ type: 'complete', id: job.id, trees, stats });
    });
  }
}

/** Sends a part with one box in it, named as given, or with nothing in it. */
function sendPart(name: DetailLayer, mark: string | undefined, more: Partial<PartMessage> = {}) {
  const { worker, job } = FakeWorker.details.at(-1)!;
  const packer = new Packer();
  if (mark) {
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    mesh.name = mark;
    packer.add(name, mesh);
  }
  const { layer } = packer.done();
  worker.send({
    type: 'part',
    id: job.id,
    tile: job.tile,
    name,
    block: 0,
    blocks: 1,
    layer: structuredClone(layer),
    place: { x: 0, y: 0, scale: 1 },
    bytes: 1000,
    atMs: 5,
    ...more,
  } satisfies PartMessage);
}
const sendEnd = (stats: object = {}) => {
  const { worker, job } = FakeWorker.details.at(-1)!;
  worker.send({
    type: 'detail',
    id: job.id,
    stats: { ok: true, errors: [], sizes: {}, stages: {}, counts: {}, totalMs: 1, ...stats },
  });
};

const seen = (lon: number, lat: number) => {
  const [ux, uy] = lonLatToUnit(lon, lat);
  return {
    camera: { ux, uy, heightM: 500 },
    target: { ux, uy, heightM: 0 },
    fovDeg: 42,
    aspect: 1.4,
    heightPx: 900,
    farM: 90_000,
    clearM: 24_000,
  };
};
const frames = async (tiles: Tiles, n = 20) => {
  for (let i = 0; i < n; i++) {
    await vi.advanceTimersByTimeAsync(100);
    tiles.tick(performance.now());
  }
};
const polygon: [number, number][] = [
  [7, 47],
  [9, 47],
  [9, 49],
  [7, 49],
];
/** Rules for the near detail alone: the tile's own view stays. */
const nearOnly = (height: number): Sheets => ({
  world: worldSheet,
  region: {
    name: 'near only',
    polygon,
    sheet: { 'height.default': height },
    levels: { 'height.default': { from: 'N', to: 'N' } } as const,
  },
});

/** `asked`: is told of each tile that is fetched. */
async function page(more: Partial<Settings> = {}, asked: string[] = []) {
  const tiles = new Tiles(
    nearOnly(10),
    {
      select: 'rings',
      near: 1,
      far: 1,
      detail: 1,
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
  tiles.fetcher.fetch = ({ theme, tile }) => {
    asked.push(`${theme}/${tileKey(tile)}`);
    return Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 });
  };
  tiles.enter(...FREIBURG);
  tiles.see(seen(...FREIBURG));
  await frames(tiles);
  expect(FakeWorker.details).toHaveLength(1);
  return tiles;
}
const reportOf = (tiles: Tiles) =>
  tiles.report().tiles.find(({ tile }) => tile === '14/8549/5695')!;
/** What is drawn of the tile in the middle: its own ground, buildings and trees, and what the near
 * detail brought by the names the test gave. */
function drawn(tiles: Tiles) {
  const group = tiles.root.children.find(({ position }) => {
    const frame = tileFrame(here);
    const at = tiles.toScene(frame.cx, frame.cy);
    return Math.hypot(position.x - at.x, position.z - at.z) < 1;
  })!;
  const names: string[] = [];
  let own: { ground?: Object3D; buildings?: Object3D; trees?: Object3D } = {};
  for (const child of group.children) {
    const element = tiles.parts.get(child);
    if (child instanceof InstancedMesh) own = { ...own, trees: child };
    else if (child instanceof Mesh)
      own = { ...own, [element === 'building' ? 'buildings' : 'ground']: child };
  }
  group.traverseVisible((object) => void (object.name.includes(':') && names.push(object.name)));
  return {
    names: names.sort(),
    ground: own.ground!.visible ? (own.ground!.position.y < 0 ? 'under' : 'whole') : 'hidden',
    buildings: own.buildings!.visible,
    trees: own.trees!.visible,
  };
}

describe('on the page', () => {
  beforeEach(() => {
    FakeWorker.details = [];
    FakeWorker.cancelled = [];
    FakeWorker.fails = false;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('each part takes the place of what the tile drew of that layer, and of nothing else', async () => {
    const tiles = await page();
    expect(drawn(tiles)).toEqual({ names: [], ground: 'whole', buildings: true, trees: true });
    const sent: string[] = [];
    const after = async (name: DetailLayer) => {
      sent.push(`${name}:1`);
      sendPart(name, `${name}:1`);
      await frames(tiles, 2);
      const now = drawn(tiles);
      expect(now.names).toEqual([...sent].sort());
      return [now.ground, now.buildings, now.trees];
    };
    // The painted ground is under the streets, and shows its water until the near water is in.
    expect(await after('streets')).toEqual(['under', true, true]);
    expect(reportOf(tiles).detailState).toBe('building');
    expect(await after('ground')).toEqual(['under', true, true]);
    expect(await after('buildings')).toEqual(['under', false, true]);
    expect(await after('water')).toEqual(['hidden', false, true]);
    expect(await after('trees')).toEqual(['hidden', false, false]);
    expect(await after('decor')).toEqual(['hidden', false, false]);
    expect(reportOf(tiles).detailState).toBe('building');
    expect(tiles.report().detailPending).toBe(1);
    sendEnd();
    await frames(tiles, 2);
    expect(reportOf(tiles).detailState).toBe('done');
    expect(reportOf(tiles).detailParts!.map(({ name }) => name)).toEqual([
      'streets',
      'ground',
      'buildings',
      'water',
      'trees',
      'decor',
    ]);
    expect(tiles.report().detailPending).toBe(0);
  });

  it('the second part of the streets joins the first, and each takes the place of its own', async () => {
    const tiles = await page();
    sendPart('streets', 'streets:1');
    sendPart('streets', 'rest:1', { rest: true });
    sendPart('ground', 'ground:1');
    sendEnd();
    await frames(tiles, 5);
    expect(drawn(tiles).names).toEqual(['ground:1', 'rest:1', 'streets:1']);
    // With other rules: the old kerbs lie at the new carriageway until theirs come.
    tiles.setSheets(nearOnly(20));
    await frames(tiles, 3);
    sendPart('streets', 'streets:2');
    await frames(tiles, 2);
    expect(drawn(tiles).names).toEqual(['ground:1', 'rest:1', 'streets:2']);
    sendPart('streets', 'rest:2', { rest: true });
    await frames(tiles, 2);
    expect(drawn(tiles).names).toEqual(['ground:1', 'rest:2', 'streets:2']);
  });

  it('what the near detail reads is asked for ahead, after what the tile itself is made of', async () => {
    const asked: string[] = [];
    await page({}, asked);
    const own = ['buildings/14/8549/5695', 'base/13/4274/2847', 'transportation/14/8549/5695'];
    expect(asked.slice(0, 3)).toEqual(own);
    const of = (theme: string) => asked.filter((key) => key.startsWith(theme));
    // Each once; the base is a zoom coarser.
    expect(new Set(asked).size).toBe(asked.length);
    expect(
      [of('buildings/14'), of('transportation/14'), of('base/13')].map((l) => l.length),
    ).toEqual([9, 9, 4]);
  });

  it('a layer that never came keeps the tile’s own', async () => {
    const tiles = await page();
    sendPart('streets', 'streets:1');
    sendPart('ground', 'ground:1');
    sendPart('trees', undefined);
    sendEnd({ errors: ['buildings: failed'] });
    await frames(tiles, 4);
    // Without the near water its own ground has nothing more to show.
    expect(drawn(tiles)).toEqual({
      names: ['ground:1', 'streets:1'],
      ground: 'hidden',
      buildings: true,
      trees: true,
    });
  });

  it('after a change of the rules each old layer is drawn until the new one is in', async () => {
    const tiles = await page();
    for (const name of [...ORDER, 'decor'] as DetailLayer[]) sendPart(name, `${name}:1`);
    sendEnd();
    await frames(tiles, 4);
    const own = { ground: 'hidden', buildings: false, trees: false };
    const old = ORDER.map((name) => `${name}:1`);
    expect(drawn(tiles)).toEqual({ names: [...old, 'decor:1'].sort(), ...own });
    const objects = tiles.parts.size;
    tiles.setSheets(nearOnly(14));
    await frames(tiles, 6);
    expect(FakeWorker.details).toHaveLength(2);
    expect(drawn(tiles)).toEqual({ names: [...old, 'decor:1'].sort(), ...own });
    for (const [i, name] of ORDER.entries()) {
      sendPart(name as DetailLayer, `${name}:2`);
      await frames(tiles, 2);
      const names = [...ORDER.map((other, k) => `${other}:${k <= i ? 2 : 1}`), 'decor:1'];
      expect(drawn(tiles)).toEqual({ names: names.sort(), ...own });
    }
    // The new rules bring no street furniture: the old goes with the last message.
    sendEnd();
    await frames(tiles, 2);
    expect(drawn(tiles).names).toEqual(ORDER.map((name) => `${name}:2`).sort());
    expect(tiles.parts.size).toBeLessThanOrEqual(objects);
    expect(reportOf(tiles).detailState).toBe('done');
  });

  it('a job that is no longer wanted is cancelled, and what it still sends is not used', async () => {
    const tiles = await page();
    sendPart('streets', 'streets:1');
    await frames(tiles, 2);
    const { id } = FakeWorker.details[0]!.job;
    tiles.setSheets(nearOnly(14));
    await frames(tiles, 4);
    expect(FakeWorker.cancelled).toEqual([id]);
    sendPart('ground', 'ground:1', { id });
    await frames(tiles, 2);
    expect(drawn(tiles).names).toEqual(['streets:1']);
  });

  it('a near detail that is stopped halfway goes with its tile', async () => {
    const tiles = await page();
    sendPart('streets', 'streets:1');
    await frames(tiles, 2);
    // One that waits for a frame as well as one that is drawn.
    sendPart('ground', 'ground:1');
    const { id } = FakeWorker.details[0]!.job;
    tiles.see(seen(FREIBURG[0] + 1, FREIBURG[1]));
    await frames(tiles, 4);
    expect(FakeWorker.cancelled).toContain(id);
    expect(tiles['plan'].slots.has('N 14/8549/5695')).toBe(false);
    const names: string[] = [];
    tiles.root.traverse((object) => void names.push(object.name));
    expect(names.filter((name) => name.endsWith(':1'))).toEqual([]);
    expect([...tiles.parts.keys()].filter(({ name }) => name.endsWith(':1'))).toEqual([]);
  });

  const plain = { names: [], ground: 'whole', buildings: true, trees: true };
  /** Looks at the middle of the tile to the east, from which the first is still in view. */
  const toTheEast = (tiles: Tiles) => {
    const { cx, cy } = tileFrame({ ...here, x: here.x + 1 });
    const view = seen(...FREIBURG);
    const camera = { ux: cx, uy: cy + 1500, heightM: 500 };
    tiles.see({ ...view, camera, target: { ux: cx, uy: cy, heightM: 0 } });
  };
  /** The tile as it is drawn in each of some frames. */
  const oneFrameEach = async (tiles: Tiles, n: number) => {
    const states: ReturnType<typeof drawn>[] = [];
    for (let i = 0; i < n; i++) {
      await frames(tiles, 1);
      states.push(drawn(tiles));
    }
    return states;
  };

  for (const select of ['rings', 'levels'] as const) {
    it(`${select}: one stopped halfway gives the tile back its own view, in one frame`, async () => {
      const tiles = await page({ select });
      sendPart('streets', 'streets:1');
      sendPart('buildings', 'buildings:1');
      await frames(tiles, 4);
      const before = drawn(tiles);
      expect(before).toMatchObject({ ground: 'under', buildings: false, trees: true });
      // Another that waits to join.
      sendPart('trees', 'trees:1');
      const { id } = FakeWorker.details[0]!.job;
      toTheEast(tiles);
      const states = await oneFrameEach(tiles, 20);
      expect(FakeWorker.cancelled).toContain(id);
      const first = states.findIndex(({ names }) => !names.includes('streets:1'));
      expect(first).toBeGreaterThanOrEqual(0);
      for (const state of states.slice(first)) expect(state).toEqual(plain);
      expect(tiles['plan'].slots.has('N 14/8549/5695')).toBe(false);
      expect(tiles['plan'].slots.get('L1 14/8549/5695')?.state).toBe('complete');
      expect([...tiles.parts.keys()].filter(({ name }) => name.endsWith(':1'))).toEqual([]);
    });
  }

  it('one that is all there stays when the camera goes on to the next tile', async () => {
    const tiles = await page();
    for (const name of ORDER as DetailLayer[]) sendPart(name, `${name}:1`);
    sendEnd();
    await frames(tiles, 8);
    toTheEast(tiles);
    await frames(tiles, 20);
    expect(drawn(tiles).names).toEqual(ORDER.map((name) => `${name}:1`).sort());
  });

  /** A near detail that is all there, and new rules for which another is asked. */
  const madeAgain = async () => {
    const tiles = await page();
    for (const name of ORDER as DetailLayer[]) sendPart(name, `${name}:1`);
    sendEnd();
    await frames(tiles, 8);
    tiles.setSheets(nearOnly(14));
    await frames(tiles, 6);
    expect(FakeWorker.details).toHaveLength(2);
    return tiles;
  };

  it('old near detail with new parts over it goes too, once it is not wanted', async () => {
    const tiles = await madeAgain();
    sendPart('streets', 'streets:2');
    await frames(tiles, 2);
    expect(drawn(tiles).names).toContain('streets:2');
    expect(drawn(tiles).names).toContain('ground:1');
    toTheEast(tiles);
    await frames(tiles, 20);
    expect(drawn(tiles)).toEqual(plain);
    expect(tiles['plan'].slots.has('N 14/8549/5695')).toBe(false);
  });

  it('old near detail with no new part over it goes as well: it would be of the old rules for good', async () => {
    const tiles = await madeAgain();
    // It waits to join when the camera goes on (rules that are set are looked at in no frame).
    sendPart('streets', 'streets:2');
    toTheEast(tiles);
    tiles.setSheets(nearOnly(14));
    await frames(tiles, 20);
    expect(drawn(tiles)).toEqual(plain);
    expect(tiles['plan'].slots.has('N 14/8549/5695')).toBe(false);
    expect([...tiles.parts.keys()].filter(({ name }) => name === 'streets:2')).toEqual([]);
  });

  const failures = {
    'says so with its last message': () => sendEnd({ ok: false, errors: ['quarter 2: import'] }),
    'ends with an error': () => {
      const { worker, job } = FakeWorker.details.at(-1)!;
      worker.send({ type: 'error', id: job.id, message: 'vegetation', late: false });
    },
    'is not heard of again': () => {},
  };
  for (const [how, fail] of Object.entries(failures)) {
    it(`a job that ${how} after some parts leaves nothing of them`, async () => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      // It is tried once more before it has failed.
      const wait = how === 'is not heard of again' ? (2 * STUCK_MS) / 100 + 20 : 10;
      const tiles = await page();
      sendPart('streets', 'streets:1');
      sendPart('buildings', 'buildings:1');
      await frames(tiles, 4);
      sendPart('water', 'water:1');
      fail();
      await frames(tiles, wait);
      expect(drawn(tiles)).toEqual(plain);
      expect(reportOf(tiles).detailState).toBe('failed');
      expect([...tiles.parts.keys()].filter(({ name }) => name.endsWith(':1'))).toEqual([]);
      expect(tiles.report().levels.find(({ level }) => level === 'N')?.bytes ?? 0).toBe(0);
      quiet.mockRestore();
    });

    it(`a job for new rules that ${how} after some parts leaves no mixture`, async () => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      // It is tried once more before it has failed.
      const wait = how === 'is not heard of again' ? (2 * STUCK_MS) / 100 + 20 : 10;
      const tiles = await madeAgain();
      sendPart('streets', 'streets:2');
      await frames(tiles, 4);
      fail();
      await frames(tiles, wait);
      expect(drawn(tiles)).toEqual(plain);
      expect(reportOf(tiles).detailState).toBe('failed');
      quiet.mockRestore();
    });
  }

  it('one that cannot go on, since its tile fails by new rules, goes from the old view', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tiles = await page();
    sendPart('streets', 'streets:1');
    await frames(tiles, 4);
    FakeWorker.fails = true;
    tiles.setSheets({ world: { ...worldSheet, 'height.default': 21 } });
    await frames(tiles, 10);
    expect(tiles['plan'].slots.get('L1 14/8549/5695')?.state).toBe('failed');
    expect(drawn(tiles)).toEqual(plain);
    quiet.mockRestore();
  });

  it('remembers the larger size of a tile until it is made again', async () => {
    const tiles = await page();
    const size = () => tiles['plan'].budget.bytesOf('N 14/8549/5695', 'N');
    // The first time, not less than what a tile is expected to be.
    const expected = size();
    sendPart('streets', 'streets:1', { bytes: 82e6 });
    expect(size()).toBe(expected);
    sendPart('ground', 'ground:1', { bytes: 123e6 });
    sendEnd();
    expect(size()).toBe(205e6);
    await frames(tiles, 8);
    tiles.setSheets(nearOnly(14));
    await frames(tiles, 6);
    // What is held counts the old one as well; what is remembered does not.
    sendPart('streets', 'streets:2', { bytes: 82e6 });
    expect(size()).toBe(205e6);
    await frames(tiles, 4);
    sendPart('ground', 'ground:2', { bytes: 8e6 });
    expect(size()).toBe(205e6);
    sendEnd();
    expect(size()).toBe(90e6);
  });

  it('a job that sends parts is not stuck, however long it takes', async () => {
    const tiles = await page();
    for (const name of ORDER as DetailLayer[]) {
      await frames(tiles, Math.floor((0.7 * STUCK_MS) / 100));
      sendPart(name, `${name}:1`);
    }
    await frames(tiles, 4);
    expect(drawn(tiles).names).toHaveLength(ORDER.length);
    expect(reportOf(tiles).detailState).toBe('building');
  });

  it('weighs the tile again with each part', async () => {
    const tiles = await page();
    const bytes = () => tiles.report().levels.find(({ level }) => level === 'N')!.bytes;
    sendPart('streets', 'streets:1', { bytes: 40e6 });
    expect(bytes()).toBe(40e6);
    sendPart('ground', 'ground:1', { bytes: 10e6 });
    expect(bytes()).toBe(50e6);
    sendEnd();
    await frames(tiles, 20);
    tiles.setSheets(nearOnly(14));
    await frames(tiles, 4);
    // Both are held until the new one has joined.
    sendPart('streets', 'streets:2', { bytes: 30e6 });
    expect(bytes()).toBe(80e6);
    await frames(tiles, 4);
    sendPart('ground', 'ground:2', { bytes: 5e6 });
    expect(bytes()).toBe(45e6);
  });

  it('parts sent for a view of the tile that is gone are asked for again', async () => {
    const tiles = await page();
    sendPart('streets', 'streets:1');
    await frames(tiles, 2);
    const slot = [...tiles['plan'].slots.values()].find(({ name }) => name === 'L1 14/8549/5695')!;
    // Its own view is made again: the near detail it had goes with the old one.
    slot.rules = 'other';
    sendPart('ground', 'ground:1');
    slot.rules = slot.madeWith!;
    sendEnd();
    await frames(tiles, 6);
    expect(FakeWorker.details).toHaveLength(2);
    expect(reportOf(tiles).detailState).toBe('building');
  });

  it('a near detail without a part has failed', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tiles = await page();
    sendEnd({ ok: false, errors: ['import: osm_invalid_bbox'] });
    await frames(tiles, 2);
    quiet.mockRestore();
    expect(reportOf(tiles)).toMatchObject({
      detailState: 'failed',
      detailError: 'import: osm_invalid_bbox',
      detailStats: { totalMs: 1 },
    });
    expect(drawn(tiles)).toMatchObject({ ground: 'whole', buildings: true, trees: true });
    // By other rules it is asked for again, and what the one that failed measured is no news.
    tiles.setSheets(nearOnly(14));
    await frames(tiles, 4);
    expect(FakeWorker.details).toHaveLength(2);
    expect(reportOf(tiles).detailStats).toBeUndefined();
  });

  it('quarters: a layer of the tile’s own goes once all four have theirs', async () => {
    const tiles = await page({ block: 'quarter' });
    const { quarters } = FakeWorker.details[0]!.job;
    const [ux, uy] = lonLatToUnit(...FREIBURG);
    expect(quarters).toEqual(nearestFirst(here, { ux, uy }));
    for (const [i, block] of quarters!.entries()) {
      expect(drawn(tiles)).toMatchObject({ buildings: true, trees: true });
      sendPart('buildings', `buildings:${block}`, { block, blocks: 4 });
      // One quarter without a tree does not bring back the others'.
      sendPart('trees', i ? `trees:${block}` : undefined, { block, blocks: 4 });
      await frames(tiles, 2);
    }
    expect(drawn(tiles)).toMatchObject({ buildings: false, trees: false });
    expect(drawn(tiles).names).toHaveLength(7);
  });
});

// --- Quarters -----------------------------------------------------------------------------------

describe('the quarters of a tile', () => {
  const { frame, facts, features, heightAt } = townAt(here);
  const layers: DetailLayer[] = ['streets', 'ground', 'buildings', 'trees'];
  const model = { ...options, layers, crowns: 'model' as const };
  const whole = buildDetail(frame, facts, features, heightAt, model);
  const quarters = buildDetail(frame, facts, features, heightAt, {
    ...model,
    quarters: [3, 0, 1, 2],
  });
  const partsOf = (name: DetailLayer, from = quarters) =>
    from.parts.filter((part) => part.name === name);
  /** The meshes of a part, and where they are in the tile's frame. */
  const meshesOf = (part: DetailPart) => {
    const meshes: Mesh[] = [];
    for (const group of unpack(structuredClone(part.layer)).layers.values())
      group.traverse((object) => void (object instanceof Mesh && meshes.push(object)));
    return meshes;
  };
  const refsIn = (part: DetailPart) => {
    const refs = new Set<string>();
    for (const mesh of meshesOf(part))
      for (const { ref } of idsOf(mesh) ? rangesOf(idsOf(mesh)!) : []) if (ref) refs.add(ref);
    return refs;
  };
  const treesIn = (part: DetailPart) => {
    const matrix = new Matrix4();
    const { x, y, scale } = part.place;
    return meshesOf(part).flatMap((mesh) =>
      mesh instanceof InstancedMesh && mesh.name.startsWith('crowns')
        ? Array.from({ length: mesh.count }, (_, i) => {
            mesh.getMatrixAt(i, matrix);
            return { x: x + matrix.elements[12] * scale, y: y + matrix.elements[14] * scale };
          })
        : [],
    );
  };
  /** Square metres seen from above, of a part's meshes. */
  const areaOf = (part: DetailPart) => {
    let area = 0;
    for (const mesh of meshesOf(part)) {
      if (mesh instanceof InstancedMesh) continue;
      const { position } = mesh.geometry.attributes;
      const index = mesh.geometry.index;
      const n = index?.count ?? position!.count;
      const at = (i: number) => {
        const v = index ? index.getX(i) : i;
        return [position!.getX(v), position!.getZ(v)] as const;
      };
      for (let i = 0; i < n; i += 3) {
        const [a, b, c] = [at(i), at(i + 1), at(i + 2)];
        area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
      }
    }
    return area * part.place.scale ** 2;
  };
  const total = (parts: DetailPart[], of: (part: DetailPart) => number) =>
    parts.reduce((sum, part) => sum + of(part), 0);

  it('are built one after the other, in the order asked for', () => {
    expect(quarters.stats.errors).toEqual([]);
    expect(quarters.parts.map(({ name, block }) => `${block} ${name}`)).toEqual(
      [3, 0, 1, 2].flatMap((block) => ['streets', ...layers].map((name) => `${block} ${name}`)),
    );
    expect(quarters.parts.every(({ blocks }) => blocks === 4)).toBe(true);
  });

  it('start with the one the camera looks at', () => {
    const { cx, cy } = frame;
    expect(nearestFirst(here, { ux: cx + 900, uy: cy + 500 })).toEqual([3, 1, 2, 0]);
    expect(nearestFirst(here, { ux: cx - 100, uy: cy - 1900 })).toEqual([0, 1, 2, 3]);
  });

  it('hold the buildings whose middle lies in them, each once', () => {
    const all: string[] = [];
    for (const part of partsOf('buildings')) {
      const refs = [...refsIn(part)];
      const inside = features.filter((f) => quarterAt(middleOf(f)) === part.block);
      expect(refs.sort()).toEqual(inside.map(({ ref }) => ref!).sort());
      all.push(...refs);
    }
    expect(all.sort()).toEqual([...refsIn(partsOf('buildings', whole)[0]!)].sort());
    expect(new Set(all).size).toBe(all.length);
    const over = features.filter((f) => new Set(f.rings[0]!.map(quarterAt)).size > 1);
    expect(over.map(({ ref }) => ref)).toEqual(['osm:way/900']);
  });

  it('hold the trees that stand in them, each once', () => {
    const key = ({ x, y }: { x: number; y: number }) => `${Math.round(x * 2)},${Math.round(y * 2)}`;
    const own = (features: string[]) => features.sort();
    const found = partsOf('trees').flatMap((part) => {
      const trees = treesIn(part);
      for (const tree of trees) expect(quarterAt(tree)).toBe(part.block);
      return trees.map(key);
    });
    // The mapped trees; those a wood is filled with are placed by its outline as it was read.
    const mapped = facts.land.filter(({ type }) => type === 1);
    expect(mapped).toHaveLength(12);
    expect(new Set(own(found)).size).toBe(found.length);
    const wholeTrees = treesIn(partsOf('trees', whole)[0]!).length;
    expect(Math.abs(found.length - wholeTrees)).toBeLessThan(0.05 * wholeTrees);
  });

  it('cover the tile’s ground once', () => {
    const one = areaOf(partsOf('ground', whole)[0]!);
    expect(total(partsOf('ground'), areaOf) / one).toBeCloseTo(1, 3);
  });

  it('draw every street once', () => {
    const one = total(partsOf('streets', whole), areaOf);
    expect(one).toBeGreaterThan(5000);
    expect(total(partsOf('streets'), areaOf) / one).toBeCloseTo(1, 2);
  });

  it('see the whole of a street that goes on past a path beyond the edge', () => {
    // From north of the middle line to far south of it; a footpath meets it soon after the line.
    const at = (x: number, y: number) => [here.x * EXTENT + x, here.y * EXTENT + y] as Unit;
    const line = (id: string, geometry: Unit[], kind: string, connectors: string[]) => ({
      ...facts.segments[0]!,
      id,
      geometry: [geometry],
      props: {
        ...facts.segments[0]!.props,
        class: kind,
        connectors: JSON.stringify(
          connectors.map((connector_id, i) => ({
            connector_id,
            at: i / Math.max(1, connectors.length - 1),
          })),
        ),
        sources: JSON.stringify([
          { property: '', dataset: 'OpenStreetMap', record_id: `${id.replace('gers-', '')}@1` },
        ]),
      },
    });
    const joint = (id: string, p: Unit) => ({
      ...facts.connectors[0]!,
      id,
      geometry: [[p]],
      props: {},
    });
    const [north, path, south, end] = [at(700, 1400), at(700, 2200), at(700, 3000), at(900, 2200)];
    const long = {
      ...facts,
      segments: [
        line('gers-w950', [north, path, south], 'residential', ['a', 'b', 'c']),
        line('gers-w951', [path, end], 'footway', ['b', 'd']),
      ],
      connectors: [joint('a', north), joint('b', path), joint('c', south), joint('d', end)],
    };
    const only = { ...options, layers: ['streets'] as DetailLayer[] };
    const one = buildDetail(frame, long, [], heightAt, only);
    const four = buildDetail(frame, long, [], heightAt, { ...only, quarters: [0, 1, 2, 3] });
    expect(one.stats.errors).toEqual([]);
    const area = total(one.parts, areaOf);
    expect(area).toBeGreaterThan(1000);
    expect(total(four.parts, areaOf) / area).toBeCloseTo(1, 1);
  });

  it('draw the kerbs as the street builder makes them, without shadows on them', () => {
    for (const { parts } of [whole, quarters]) {
      const kerbs = parts
        .filter(({ name }) => name === 'streets')
        .flatMap(({ layer }) =>
          layer.objects.filter((o) => layer.materials[o.material]!.colours.color === 0xc9c9bb),
        );
      expect(kerbs.length).toBeGreaterThan(0);
      expect(kerbs.every(({ receive, cast }) => !receive && !cast)).toBe(true);
    }
  });

  it('draw a street whose middle is on the line between them once', () => {
    const at = (x: number, y: number) => [here.x * EXTENT + x, here.y * EXTENT + y] as Unit;
    const ends = [at(1048, 900), at(3048, 900)];
    const long = {
      ...facts,
      segments: [
        {
          ...facts.segments[0]!,
          id: 'gers-w960',
          geometry: [ends],
          props: {
            ...facts.segments[0]!.props,
            connectors: '[{"connector_id":"a","at":0},{"connector_id":"b","at":1}]',
            sources: '[{"property":"","dataset":"OpenStreetMap","record_id":"w960@1"}]',
          },
        },
      ],
      connectors: ends.map((p, i) => ({
        ...facts.connectors[0]!,
        id: 'ab'[i]!,
        geometry: [[p]],
        props: {},
      })),
    };
    const only = { ...options, layers: ['streets'] as DetailLayer[] };
    const one = buildDetail(frame, long, [], heightAt, only);
    const four = buildDetail(frame, long, [], heightAt, { ...only, quarters: [0, 1, 2, 3] });
    const area = total(one.parts, areaOf);
    expect(area).toBeGreaterThan(1000);
    expect(total(four.parts, areaOf) / area).toBeCloseTo(1, 1);
  });

  it('a thing that stands on the line has one owner, whichever quarter asks', () => {
    // As two imports see it: each round an origin and at a scale of its own.
    const asked = Array.from({ length: 200 }, (_, i) => {
      const place = { x: -311.123456 + i * 1.7, y: 207.654321 - i * 0.9, scale: 1 + i * 1.3e-6 };
      const own = (x: number, y: number) => ({
        x: (x - place.x) / place.scale,
        y: (y - place.y) / place.scale,
      });
      // Half-way along a street over the middle of the tile.
      const [from, to] = [own(-37.7, 12.1), own(37.7, -12.1)];
      return {
        x: ((from.x + to.x) / 2) * place.scale + place.x,
        y: ((from.y + to.y) / 2) * place.scale + place.y,
      };
    });
    // Without the rounding they would not agree.
    expect(new Set(asked.map(quarterAt)).size).toBeGreaterThan(1);
    for (const p of asked) expect(quarterAt(settled(p))).toBe(3);
    expect(quarterAt(settled({ x: -1e-4, y: -1e-4 }))).toBe(3);
    expect(quarterAt(settled({ x: -0.02, y: -0.02 }))).toBe(0);
  });

  it('a quarter that lacks a layer fails the tile, and the rest is not built', () => {
    const only = { ...options, layers: ['ground', 'water', 'decor'] as DetailLayer[] };
    water.failsIn = 1;
    const alone = buildDetail(frame, facts, features, heightAt, only);
    // Of a tile at once the layer is left out.
    expect(alone.stats).toMatchObject({ ok: true, errors: [expect.stringContaining('no water')] });
    expect(alone.parts.map(nameOf)).toEqual(['ground', 'decor rest', 'decor']);
    water.failsIn = 2;
    const four = buildDetail(frame, facts, features, heightAt, { ...only, quarters: [2, 3, 0, 1] });
    expect(four.stats.ok).toBe(false);
    expect(four.stats.errors.at(-1)).toContain('quarter 3');
    expect(four.parts.map((part) => `${part.block} ${nameOf(part)}`)).toEqual([
      ...['2 ground', '2 decor rest', '2 water', '2 decor'],
      ...['3 ground', '3 decor rest', '3 decor'],
    ]);
  });
});

describe('a picture that was drawn on a canvas', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is turned as three.js would turn the canvas, and not once more on the page', () => {
    const calls: unknown[][] = [];
    const pen = new Proxy(
      {},
      {
        get:
          (_, name) =>
          (...args: unknown[]) =>
            void calls.push([name, ...args.slice(0, 2)]),
      },
    );
    class Canvas {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext = () => pen;
      transferToImageBitmap = () => ({ width: this.width, height: this.height });
    }
    vi.stubGlobal('OffscreenCanvas', Canvas);
    const picture = (flipY: boolean) => {
      calls.length = 0;
      const canvas = new Canvas(256, 384);
      const map = new CanvasTexture(canvas as never);
      map.flipY = flipY;
      const packer = new Packer();
      packer.add('roadworks', new Mesh(new BoxGeometry(), new MeshBasicMaterial({ map })));
      let texture: { flipY: boolean } | undefined;
      for (const group of unpack(packer.done().layer).layers.values())
        group.traverse((object) => {
          const material = (object as Mesh).material as MeshBasicMaterial | undefined;
          texture ??= material?.map ?? undefined;
        });
      return {
        draws: calls.map(([name, ...args]) => [name, ...args.filter(Number.isFinite)]),
        texture,
      };
    };
    const signs = picture(true);
    expect(signs.draws).toEqual([
      ['translate', 0, 384],
      ['scale', 1, -1],
      ['drawImage', 0],
    ]);
    expect(signs.texture!.flipY).toBe(false);
    const other = picture(false);
    expect(other.draws).toEqual([['drawImage', 0]]);
    expect(other.texture!.flipY).toBe(false);
  });
});
