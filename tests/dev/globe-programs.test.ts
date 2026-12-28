// Prototype (not for main): tiles that wait for their shader programs on the page (dev/globe/
// tiles.ts, programs.ts). What is not ready is not in the scene, and what it is to replace still is.
// The workers and the compiler are fake ones.
import { BoxGeometry, InstancedMesh, Mesh, MeshLambertMaterial, type Object3D } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detailLayers, type DetailLayer } from '../../dev/globe/detail';
import { groundMesh } from '../../dev/globe/ground';
import type { DetailJob, PartMessage } from '../../dev/globe/job-detail';
import { lightGround } from '../../dev/globe/layout';
import { lonLatToUnit, tileFrame, type TileId } from '../../dev/globe/overture';
import { Packer } from '../../dev/globe/pack';
import { LookPrograms, NEAR_WAIT_MS } from '../../dev/globe/programs';
import { worldSheet, type Sheets } from '../../dev/globe/sheets';
import { TREE_MARGIN_M, treeBands } from '../../dev/globe/levels';
import { TileLayers } from '../../dev/globe/tile-layer';
import { Tiles, type Settings } from '../../dev/globe/tiles';
import { WAIT_MS, Warm, tileSamples, type Sample } from '../../dev/globe/warm';
import { firstVisual } from '../../src/render/lighting';
import type { Tree } from '../../src/render/vegetation';
import { buildingMaterial } from '../../src/render3d/context';
import { crownTwins } from '../../src/render3d/crowns';
import type { Element } from '../../src/render3d/style-looks';
import { buildVegetation, type TreeLook } from '../../src/render3d/vegetation';

const FREIBURG = [7.8522, 47.9959] as const;
const here = '14/8549/5695';
const GROUND_M = 100;
const HERE = tileFrame({ z: 14, x: 8549, y: 5695 });

/** Gives a tile's own view at once, and its near detail as the test says. */
class FakeWorker {
  static details: { worker: FakeWorker; job: DetailJob }[] = [];
  onmessage?: (event: { data: unknown }) => void;
  terminate() {}
  send(data: object) {
    this.onmessage?.({ data });
  }
  postMessage(job: { type: string; id: number; tile: TileId }) {
    if (job.type === 'detail')
      return void FakeWorker.details.push({ worker: this, job: job as unknown as DetailJob });
    if (job.type !== 'build' && job.type !== 'coarse') return;
    const { positions, normals, uvs, indices } = lightGround(
      groundMesh(tileFrame(job.tile), () => GROUND_M),
    );
    const ground = { positions, normals, uvs, indices };
    const bitmap = { width: 1, height: 1, close() {} };
    if (job.type === 'coarse') {
      const stats = { bytes: 1000, errorM: 5 };
      const data = { type: 'coarse', id: job.id, ground, bitmap, picks: [], stats };
      return queueMicrotask(() => this.send(data));
    }
    const box = new BoxGeometry(20, 20, 20).toNonIndexed().attributes;
    const packed = (name: 'position' | 'normal') => ({
      array: box[name]!.array,
      itemSize: 3,
      normalized: false,
    });
    const stats = { bytes: 1000, buildings: 1, cache: 'miss' };
    queueMicrotask(() => {
      const buildings = {
        attributes: { position: packed('position'), normal: packed('normal') },
      };
      this.send({ type: 'first', id: job.id, ground, bitmap, buildings, picks: [], stats });
      const trees = new Float32Array([5, GROUND_M, 5, 9, 0]);
      this.send({ type: 'complete', id: job.id, bitmap, trees, stats });
    });
  }
}

/** Sends a part with one box in it, or as much as is given. */
function sendPart(
  name: DetailLayer,
  object?: Object3D,
  element?: Element,
  place = { x: 0, y: 0, scale: 1 },
) {
  const { worker, job } = FakeWorker.details.at(-1)!;
  const packer = new Packer();
  const box = object ?? new Mesh(new BoxGeometry(), new MeshLambertMaterial());
  if (!object) box.name = `${name}:1`;
  packer.add(name, box, undefined, element);
  worker.send({
    type: 'part',
    id: job.id,
    tile: job.tile,
    name,
    block: 0,
    blocks: 1,
    layer: structuredClone(packer.done().layer),
    place,
    bytes: 1000,
    atMs: 5,
  } satisfies PartMessage);
}
const nearWalls = () => {
  const walls = buildingMaterial();
  const mesh = new Mesh(new BoxGeometry(), walls);
  mesh.name = 'near walls';
  mesh.castShadow = true;
  return mesh;
};
const sendEnd = () => {
  const { worker, job } = FakeWorker.details.at(-1)!;
  const stats = { ok: true, errors: [], sizes: {}, stages: {}, counts: {}, totalMs: 1 };
  worker.send({ type: 'detail', id: job.id, stats });
};

/** A compiler that is held back for the kinds a test names: it gives their promises out open. */
class Compiler {
  /** What is asked for, by the look and what the scene names it. */
  readonly asked: string[] = [];
  holds: (name: string) => boolean = () => false;
  breaks: (name: string) => boolean = () => false;
  private open: { name: string; done: () => void }[] = [];
  prepare(look: string, object: Object3D, element?: Element) {
    const mesh = object as InstancedMesh & { material: MeshLambertMaterial };
    const { material } = mesh;
    const own = String(material.type) === 'ShaderMaterial' ? 'flat' : '';
    const quick = material.customProgramCacheKey().endsWith('quick') ? 'quick' : '';
    const rows = material.customProgramCacheKey().includes('rows') ? 'rows' : '';
    // The plain look draws everything as it is.
    const as = String(material.type) === 'MeshDepthMaterial' ? 'shadow' : (element ?? 'mesh');
    const name = [look, as, own, quick, rows].filter(Boolean).join(' ');
    this.asked.push(name);
    if (this.breaks(name)) throw new Error(`no program for ${name}`);
    if (!this.holds(name)) return Promise.resolve();
    return new Promise<void>((done) => this.open.push({ name, done }));
  }
  async release() {
    this.holds = () => false;
    for (const { done } of this.open.splice(0)) done();
    await vi.advanceTimersByTimeAsync(0);
  }
}

/** `east`: how far the camera's target is moved, metres; `back`: how far the camera is west of it. */
const seen = (lon: number, lat: number, east = 0, back = 0, heightM = 50) => {
  const [x, uy] = lonLatToUnit(lon, lat);
  const ux = x + east / HERE.mPerUnit;
  return {
    camera: { ux: ux - back / HERE.mPerUnit, uy, heightM },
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

function open(compiler: Compiler, more: Partial<Settings> = {}) {
  const tiles = new Tiles(
    { world: structuredClone(worldSheet) },
    {
      ...{ select: 'rings', near: 0, far: 0, detail: 1, release: 'test', useCache: false },
      ...{ workers: 2, layers: [...detailLayers], cells: 160, landCover: false, crowns: 'kit' },
      ...more,
    } as Settings,
    () => new FakeWorker() as unknown as Worker,
  );
  tiles.fetcher.fetch = () => Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 });
  const state = { look: 'model' as 'model' | 'plain', redraws: 0 };
  const programs = new LookPrograms(
    () => state.look,
    (look) =>
      new Warm(
        {
          parts: tiles.parts,
          styled: () => look === 'model',
          programs: () => 0,
          prepare: (object) => compiler.prepare(look, object, tiles.parts.get(object)),
        },
        () => state.redraws++,
      ),
  );
  tiles.programs = programs;
  const samples = tileSamples((parts) => new TileLayers(parts));
  return { tiles, programs, state, samples };
}
async function enter(tiles: Tiles) {
  tiles.enter(...FREIBURG);
  tiles.see(seen(...FREIBURG));
  await frames(tiles);
}
const layerOf = (tiles: Tiles) => tiles['plan'].slots.get(`L1 ${here}`)?.made;
/** The names of the near detail's objects that are drawn. */
const near = (tiles: Tiles) => {
  const names: string[] = [];
  tiles.root.traverseVisible((o) => void ((o as Mesh).isMesh && o.name && names.push(o.name)));
  return names.sort();
};

beforeEach(() => {
  FakeWorker.details = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('a tile whose programs are not ready', () => {
  it('is not in the scene, and joins once they are', async () => {
    const compiler = new Compiler();
    compiler.holds = (name) => name.includes('building') || name.includes('flat');
    const { tiles } = open(compiler);
    await enter(tiles);
    expect(tiles.root.children).toHaveLength(0);
    expect(layerOf(tiles)).toBeUndefined();
    expect(tiles.pending()).toEqual({ first: 1, complete: 1 });
    await compiler.release();
    await frames(tiles, 8);
    expect(tiles.root.children).toHaveLength(1);
    // With its trees, which came after the walls.
    expect(layerOf(tiles)!.trees).toHaveLength(1);
    expect(tiles.pending()).toEqual({ first: 0, complete: 0 });
  });

  it('leaves what it is to replace in the scene until it joins', async () => {
    const compiler = new Compiler();
    const { tiles } = open(compiler, { detail: 0 });
    await enter(tiles);
    const old = layerOf(tiles)!;
    expect(old.group.parent).toBe(tiles.root);
    // New rules; and what draws the walls is another program than before.
    compiler.holds = () => true;
    const { root } = tiles;
    const plain = tiles.parts;
    const make = tiles['layers'].make.bind(tiles['layers']);
    tiles['layers'].make = (...args) => {
      const layer = make(...args);
      (layer.buildings!.material as MeshLambertMaterial).alphaHash = true;
      return layer;
    };
    tiles.setSheets({ world: { ...worldSheet, 'height.default': 21 } } as Sheets);
    await frames(tiles, 10);
    expect(layerOf(tiles)).toBe(old);
    expect(root.children).toEqual([old.group]);
    await compiler.release();
    await frames(tiles, 4);
    expect(layerOf(tiles)).not.toBe(old);
    expect(root.children).toEqual([layerOf(tiles)!.group]);
    expect(plain.has(layerOf(tiles)!.buildings!)).toBe(true);
  });

  it('is let go of when it is dropped before it joins', async () => {
    const compiler = new Compiler();
    compiler.holds = () => true;
    const { tiles, programs } = open(compiler);
    await enter(tiles);
    expect(tiles.parts.size).toBeGreaterThan(0);
    expect(programs.report().waiting).toBeGreaterThan(0);
    tiles.enter(FREIBURG[0] + 5, FREIBURG[1]);
    expect(tiles.parts.size).toBe(0);
    expect(programs.report().waiting).toBe(0);
    await compiler.release();
    await frames(tiles, 4);
    expect(tiles.root.children).toHaveLength(0);
  });

  it('joins after 2 s with quick walls, and takes its own once they are ready', async () => {
    const compiler = new Compiler();
    compiler.holds = (name) => name.endsWith('building rows');
    const { tiles, programs, state } = open(compiler);
    tiles.enter(...FREIBURG);
    tiles.see(seen(...FREIBURG));
    await frames(tiles, 10);
    expect(tiles.root.children).toHaveLength(0);
    await frames(tiles, WAIT_MS / 100 + 4);
    const { buildings } = layerOf(tiles)!;
    const drawnBy = () => (buildings!.material as MeshLambertMaterial).customProgramCacheKey();
    expect(tiles.root.children).toHaveLength(1);
    expect(drawnBy()).toMatch(/quick$/);
    expect(programs.report()).toMatchObject({ coldStandIns: 0, failed: 0, standIns: 1 });
    const { redraws } = state;
    await compiler.release();
    expect(drawnBy()).not.toMatch(/quick$/);
    expect(state.redraws).toBeGreaterThan(redraws);
  });

  it('counts a compile that fails, and joins with the quick look for good', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const compiler = new Compiler();
    compiler.breaks = (name) => name.endsWith('building rows');
    const { tiles, programs } = open(compiler);
    await enter(tiles);
    const layer = layerOf(tiles)!;
    const drawnBy = () =>
      (layer.buildings!.material as MeshLambertMaterial).customProgramCacheKey();
    expect(tiles.root.children).toHaveLength(1);
    expect(drawnBy()).toMatch(/quick$/);
    await frames(tiles, 40);
    expect(drawnBy()).toMatch(/quick$/);
    // One kind, however many tiles have it; nothing waits for it any more.
    expect(programs.report()).toMatchObject({ failed: 1, waiting: 0, standIns: 0 });
    expect(said).toHaveBeenCalledTimes(1);
    tiles.enter(FREIBURG[0] + 5, FREIBURG[1]);
    expect(drawnBy()).not.toMatch(/quick$/);
    said.mockRestore();
  });

  it('gives its picture and the order of its ground to its own ground under a stand-in', async () => {
    const compiler = new Compiler();
    compiler.holds = (name) => name === 'model other';
    const { tiles, programs } = open(compiler);
    await enter(tiles);
    await frames(tiles, WAIT_MS / 100);
    const { ground, texture } = layerOf(tiles)!;
    const own = programs.materialOf(ground!) as MeshLambertMaterial;
    expect(ground!.material).not.toBe(own);
    expect(own.map).toBe(texture);
    expect(FakeWorker.details).toHaveLength(1);
    sendPart('streets', undefined, 'road');
    await frames(tiles, 4);
    // The near streets lie on it: it is the last in depth, whichever draws it.
    for (const material of [own, ground!.material as MeshLambertMaterial])
      expect(material.polygonOffset).toBe(true);
    await compiler.release();
    expect(ground!.material).toBe(own);
  });
});

describe('a part of the near detail whose programs are not ready', () => {
  it('is not drawn, and what it is to replace still is; those after it wait too', async () => {
    const compiler = new Compiler();
    const { tiles } = open(compiler);
    await enter(tiles);
    const layer = layerOf(tiles)!;
    compiler.holds = (name) => name === 'model building';
    sendPart('buildings', nearWalls(), 'building');
    sendPart('trees');
    sendEnd();
    await frames(tiles, WAIT_MS / 100 + 10);
    expect(near(tiles)).toEqual([]);
    expect([layer.buildings!.visible, layer.trees[0]!.visible]).toEqual([true, true]);
    expect(tiles.report().detailPending).toBe(1);
    await compiler.release();
    await frames(tiles, 4);
    expect(near(tiles)).toEqual(['near walls', 'trees:1']);
    expect([layer.buildings!.visible, layer.trees[0]!.visible]).toEqual([false, false]);
    expect(tiles.report().detailPending).toBe(0);
  });

  it('waits longer than a tile does, since the tile is drawn meanwhile, but not for ever', async () => {
    const compiler = new Compiler();
    const { tiles } = open(compiler);
    await enter(tiles);
    compiler.holds = (name) => name === 'model building';
    sendPart('buildings', nearWalls(), 'building');
    expect(NEAR_WAIT_MS).toBeGreaterThan(2 * WAIT_MS);
    await frames(tiles, NEAR_WAIT_MS / 100 - 5);
    expect(near(tiles)).toEqual([]);
    await frames(tiles, 10);
    expect(near(tiles)).toEqual(['near walls']);
    expect(layerOf(tiles)!.buildings!.visible).toBe(false);
  });

  it('is let go of when the view it was made for is replaced while it waits', async () => {
    const compiler = new Compiler();
    const { tiles, programs } = open(compiler);
    await enter(tiles);
    const old = layerOf(tiles)!;
    compiler.holds = (name) => name === 'model building';
    // That view alone is made again, and stands in line before the near walls come.
    tiles['plan'].redo(tiles['plan'].slots.get(`L1 ${here}`)!);
    tiles['plan'].reconsider();
    tiles.tick(performance.now());
    await vi.advanceTimersByTimeAsync(0);
    sendPart('buildings', nearWalls(), 'building');
    sendEnd();
    const [walls] = [...tiles.parts.keys()].filter(({ name }) => name === 'near walls');
    await frames(tiles, 10);
    expect(layerOf(tiles)).not.toBe(old);
    expect(tiles.parts.has(walls!)).toBe(false);
    expect(programs.report().waiting).toBe(0);
    await compiler.release();
    await frames(tiles, 4);
    expect(near(tiles)).toEqual([]);
    // It is asked for again, for the new view.
    expect(FakeWorker.details).toHaveLength(2);
    sendPart('buildings', nearWalls(), 'building');
    sendEnd();
    await frames(tiles, 4);
    expect(near(tiles)).toEqual(['near walls']);
    expect(layerOf(tiles)!.buildings!.visible).toBe(false);
  });

  it('goes with its tile while it waits', async () => {
    const compiler = new Compiler();
    const { tiles, programs } = open(compiler);
    await enter(tiles);
    compiler.holds = () => true;
    sendPart('buildings', nearWalls(), 'building');
    expect([...tiles.parts.keys()].some(({ name }) => name === 'near walls')).toBe(true);
    await frames(tiles, 2);
    tiles.setDetail(0);
    expect([...tiles.parts.keys()].some(({ name }) => name === 'near walls')).toBe(false);
    expect(programs.report().waiting).toBe(0);
    await compiler.release();
    await frames(tiles, 4);
    expect(near(tiles)).toEqual([]);
  });
});

describe('another look', () => {
  const objects = (tiles: Tiles) => () => tiles.parts.keys();

  it('is drawn once its programs are ready, those of what is in the scene too', async () => {
    const compiler = new Compiler();
    const { tiles, programs, samples } = open(compiler);
    await enter(tiles);
    // What no sample has.
    sendPart('decor', undefined, 'furniture');
    await frames(tiles, 2);
    compiler.holds = (name) => name === 'plain mesh rows';
    const ready = vi.fn();
    void programs.change('plain', samples, objects(tiles)).then(ready);
    await vi.advanceTimersByTimeAsync(1000);
    expect(compiler.asked).toContain('plain mesh rows');
    expect(ready).not.toHaveBeenCalled();
    await compiler.release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ready).toHaveBeenCalledWith(true);
  });

  it('is asked for again by a tile that waited while the look changed', async () => {
    const compiler = new Compiler();
    const { tiles, state } = open(compiler);
    compiler.holds = () => true;
    tiles.enter(...FREIBURG);
    tiles.see(seen(...FREIBURG));
    await frames(tiles, 10);
    state.look = 'plain';
    const { asked } = compiler;
    await compiler.release();
    compiler.holds = (name) => name.startsWith('plain');
    await frames(tiles, 4);
    expect(asked.some((name) => name.startsWith('plain'))).toBe(true);
    expect(tiles.root.children).toHaveLength(0);
    await compiler.release();
    await frames(tiles, 6);
    expect(tiles.root.children).toHaveLength(1);
  });

  it('gives way to the choice after it', async () => {
    const compiler = new Compiler();
    const { programs, samples } = open(compiler);
    compiler.holds = () => true;
    const first = programs.change('plain', samples, () => []);
    await vi.advanceTimersByTimeAsync(100);
    const second = programs.change('model', [] as Sample[], () => []);
    await vi.advanceTimersByTimeAsync(100);
    expect(await second).toBe(true);
    await compiler.release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await first).toBe(false);
  });
});

describe('the trees of the near detail', () => {
  /** Where the camera's target is in the tile's frame. */
  const [ux, uy] = lonLatToUnit(...FREIBURG);
  const target = { x: (ux - HERE.cx) * HERE.mPerUnit, y: (uy - HERE.cy) * HERE.mPerUnit };
  /** A stand of 25 trees, its middle so far east of the target. */
  const stand = (east: number, place = { x: 0, y: 0, scale: 1 }): Tree[] =>
    Array.from({ length: 25 }, (_, i) => ({
      pos: {
        x: (target.x + east + (i % 5) * 5 - 10 - place.x) / place.scale,
        y: (target.y + Math.floor(i / 5) * 5 - 10 - place.y) / place.scale,
      },
      heightM: 12 + (i % 4),
      crownM: 6,
      leafType: 'broadleaved',
      source: 'wood',
    }));
  const planted = (trees: readonly Tree[]) => {
    const made = buildVegetation(trees, () => GROUND_M, {
      weights: { oak: 1 },
      season: 'summer',
      colour: firstVisual.foliageColour,
      variation: firstVisual.colourVariation,
      castShadow: true,
      seasonal: true,
    } as unknown as TreeLook);
    crownTwins(made.group, false).show(true);
    return made.group;
  };
  /** The trees that are drawn: their number by the step, and how far east of the target. */
  const drawn = (tiles: Tiles, place = { x: 0, y: 0, scale: 1 }) => {
    const found: { step: string; east: number }[] = [];
    tiles.root.traverseVisible((o) => {
      const mesh = o as InstancedMesh;
      const [kind] = mesh.name.split('-');
      if (!mesh.isInstancedMesh || !['tree', 'crowns', 'low', 'plants', 'clumps'].includes(kind!))
        return;
      const step = ['low', 'plants'].includes(kind!)
        ? 'low-crown'
        : kind === 'clumps'
          ? 'clump'
          : 'model-crown';
      for (let i = 0; i < mesh.count; i++)
        found.push({
          step,
          east: mesh.instanceMatrix.array[i * 16 + 12]! * place.scale + place.x - target.x,
        });
    });
    return found;
  };
  const steps = (tiles: Tiles) => {
    const counts: Record<string, number> = {};
    for (const { step } of drawn(tiles)) counts[step] = (counts[step] ?? 0) + 1;
    return counts;
  };
  const standInsOf = (tiles: Tiles) =>
    [...tiles.parts.keys()].filter(({ name }) => /^(tree|crowns|low|plants|clumps)-/.test(name));
  const gone = (objects: readonly Object3D[]) => {
    const went = new Set<Object3D>();
    for (const object of objects)
      (object as InstancedMesh).addEventListener('dispose', () => went.add(object));
    return went;
  };

  it('are drawn in the step of the band they are in', async () => {
    const { tiles } = open(new Compiler());
    await enter(tiles);
    const place = { x: 40, y: -25, scale: 1.004 };
    const trees = [100, 500, treeBands.clump.from + 400].flatMap((east) => stand(east, place));
    sendPart('trees', planted(trees), 'tree', place);
    await frames(tiles, 4);
    const all = drawn(tiles, place);
    expect(new Set(all.map(({ step }) => step))).toEqual(
      new Set(['model-crown', 'low-crown', 'clump']),
    );
    for (const { step, east } of all) {
      const band = treeBands[step as keyof typeof treeBands];
      expect(east).toBeGreaterThan(band.from);
      // At the edge of a stand a tree may be left over, which stays itself.
      if (step !== 'low-crown') expect(east).toBeLessThan(band.to);
    }
    const of = (step: string) => all.filter((one) => one.step === step);
    expect(of('model-crown')).toHaveLength(25);
    expect(of('low-crown').filter(({ east }) => east < treeBands.clump.from)).toHaveLength(25);
    expect(of('low-crown').length).toBeLessThan(25 + 5);
  });

  it('keep what they are made from out of the scene and of the look', async () => {
    const { tiles } = open(new Compiler());
    await enter(tiles);
    sendPart('trees', planted(stand(500)), 'tree');
    await frames(tiles, 4);
    expect(standInsOf(tiles).map(({ name }) => name)).toEqual(['low-round']);
    expect(steps(tiles)).toEqual({ 'low-crown': 25 });
  });

  it('go by the camera, not by what it looks at', async () => {
    const { tiles } = open(new Compiler());
    tiles.enter(...FREIBURG);
    const back = treeBands.clump.from + 400;
    tiles.see(seen(...FREIBURG, 0, back, 120));
    await frames(tiles);
    // 100 m from the camera, 2.1 km from its target.
    sendPart('trees', planted(stand(100 - back)), 'tree');
    await frames(tiles, 4);
    expect(steps(tiles)).toEqual({ 'model-crown': 25 });
    // And those at its target as far.
    sendPart('trees', planted(stand(0)), 'tree');
    await frames(tiles, 4);
    expect(steps(tiles)['model-crown']).toBeUndefined();
    expect(steps(tiles)['clump']).toBeGreaterThan(0);
  });

  it('change as the camera moves, once the programs are ready, and the old ones go', async () => {
    const compiler = new Compiler();
    const { tiles, programs } = open(compiler);
    await enter(tiles);
    sendPart('trees', planted(stand(500)), 'tree');
    await frames(tiles, 4);
    const old = standInsOf(tiles);
    const went = gone(old);
    // Within the margin nothing is made.
    tiles.see(seen(...FREIBURG, TREE_MARGIN_M - 5));
    await frames(tiles, 4);
    expect(standInsOf(tiles)).toEqual(old);
    expect(tiles.report().trees.due).toBe(0);
    // As if the crowns' program were not there yet.
    const waiting: (() => void)[] = [];
    const ready = programs.whenReady.bind(programs);
    programs.whenReady = async (object, waitMs) => {
      await new Promise<void>((done) => waiting.push(done));
      return ready(object, waitMs);
    };
    tiles.see(seen(...FREIBURG, 400));
    await frames(tiles, 4);
    expect(steps(tiles)).toEqual({ 'low-crown': 25 });
    expect(went.size).toBe(0);
    expect(tiles.report().trees.due).toBe(1);
    for (const done of waiting) done();
    await frames(tiles, 4);
    expect(steps(tiles)).toEqual({ 'model-crown': 25 });
    expect(went).toEqual(new Set(old));
    expect(standInsOf(tiles)).toHaveLength(1);
    expect(tiles.report().trees).toMatchObject({ due: 0, 'model-crown': 25, 'low-crown': 0 });
  });

  it('go when their part is replaced, and when the tile goes', async () => {
    const { tiles } = open(new Compiler());
    await enter(tiles);
    sendPart('trees', planted(stand(500)), 'tree');
    await frames(tiles, 4);
    const first = standInsOf(tiles);
    const firstGone = gone(first);
    sendPart('trees', planted(stand(100)), 'tree');
    expect(steps(tiles)).toEqual({ 'low-crown': 25 });
    await frames(tiles, 4);
    expect(steps(tiles)).toEqual({ 'model-crown': 25 });
    expect(firstGone).toEqual(new Set(first));
    const second = standInsOf(tiles);
    const secondGone = gone(second);
    expect(second).toHaveLength(1);
    tiles.setDetail(0);
    expect(standInsOf(tiles)).toEqual([]);
    expect(secondGone).toEqual(new Set(second));
  });

  it('leave the other plants of the greenery as they are', async () => {
    const { tiles } = open(new Compiler());
    await enter(tiles);
    const group = planted(stand(500));
    const shrub = new Mesh(new BoxGeometry(), new MeshLambertMaterial());
    shrub.name = 'shrub-round';
    group.add(shrub);
    sendPart('greenery', group, 'tree');
    await frames(tiles, 4);
    expect(near(tiles)).toEqual(['low-round', 'shrub-round']);
  });
});
