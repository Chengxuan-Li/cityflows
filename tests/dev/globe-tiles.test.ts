// Prototype (not for main): the tiles on the page (dev/globe/tiles.ts), with a worker that answers
// at once: what a click finds, and where everything is after the scene's anchor moved.
import { Mesh, Object3D, Vector4, type ShaderMaterial, type WebGLRenderer } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detailLayers } from '../../dev/globe/detail';
import { restoreWires } from '../../dev/globe/detail-layer';
import { groundMesh } from '../../dev/globe/ground';
import { WORLD, lonLatToUnit, tileFrame, tileOfUnit, unitToLonLat } from '../../dev/globe/overture';
import { Packer } from '../../dev/globe/pack';
import { ANCHOR_RANGE_M, SceneFrame, geoOf, shiftPoint } from '../../dev/globe/scene-frame';
import { worldSheet } from '../../dev/globe/sheets';
import { Tiles } from '../../dev/globe/tiles';
import { unpack } from '../../dev/globe/unpack';
import { buildWires } from '../../src/render3d/power-wires';

const REF = 'way/42';
/** Metres of the ground of the tiles made here, and their one building's half width. */
const GROUND_M = 100;
const HALF_M = 10;

/** Answers a `build` job with flat ground and a square roof in the middle of the tile. */
class FakeWorker {
  onmessage?: (event: { data: unknown }) => void;
  terminate() {}
  postMessage(job: { type: string; id: number; tile: { z: number; x: number; y: number } }) {
    if (job.type !== 'build') return;
    const frame = tileFrame(job.tile);
    const { positions, normals, uvs, indices } = groundMesh(frame, () => GROUND_M);
    const h = HALF_M,
      y = GROUND_M + 12;
    // Six vertices of the roof, after three of another building.
    const roof = [0, 0, 0, 1, 0, 0, 0, 0, 1, -h, y, -h, -h, y, h, h, y, -h, h, y, -h, -h, y, h, h];
    const position = new Float32Array([...roof, y, h]);
    const send = (data: unknown) => queueMicrotask(() => this.onmessage?.({ data }));
    const stats = { bytes: 1000, buildings: 2, cache: 'miss' };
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
      },
      picks: [
        { ref: REF, box: [-h, -h, h, h], ring: [-h, -h, h, -h, h, h, -h, h], topM: 12, drawn: 'a' },
      ],
      stats,
    });
    send({ type: 'complete', id: job.id, trees: new Float32Array(0), stats });
  }
}

const FREIBURG = [7.8522, 47.9959] as const;
async function tilesAt(lon: number, lat: number) {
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
    },
    () => new FakeWorker() as unknown as Worker,
  );
  tiles.fetcher.fetch = () => Promise.resolve({ data: new ArrayBuffer(8), bytes: 8 });
  tiles.enter(lon, lat);
  const [ux, uy] = lonLatToUnit(lon, lat);
  tiles.see({
    camera: { ux, uy, heightM: 500 },
    target: { ux, uy, heightM: 0 },
    fovDeg: 42,
    aspect: 1.4,
    heightPx: 900,
    farM: 90_000,
    clearM: 24_000,
  });
  for (let i = 0; i < 100 && tiles.pending().complete; i++) {
    await vi.advanceTimersByTimeAsync(300);
    tiles.tick(performance.now());
  }
  expect(tiles.pending()).toEqual({ first: 0, complete: 0 });
  return tiles;
}
/** Straight down on the middle of the tile a place is in. */
function clickMiddle(tiles: Tiles, lon: number, lat: number) {
  const frame = tileFrame(tileOfUnit(...lonLatToUnit(lon, lat)));
  const { x, z } = tiles.toScene(frame.cx, frame.cy);
  return tiles.pick({ x, y: GROUND_M + 300, z }, { x: 0, y: -1, z: 0 });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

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
});

describe('the anchor', () => {
  it('takes every tile with it when it moves', async () => {
    const tiles = await tilesAt(...FREIBURG);
    expect(tiles.follow(ANCHOR_RANGE_M - 1, 0)).toBeUndefined();
    const before = tiles.root.children.map((group) => group.position.clone());
    const shift = tiles.follow(3000, -ANCHOR_RANGE_M)!;
    expect(shift).toBeDefined();
    tiles.root.children.forEach((group, i) => {
      const at = shiftPoint(shift, before[i]!);
      expect(group.position.x).toBeCloseTo(at.x, 3);
      expect(group.position.z).toBeCloseTo(at.z, 3);
    });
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
  it('know the size of the picture again after the worker', () => {
    const { mesh } = buildWires([
      {
        a: [0, 0, 30],
        b: [200, 0, 30],
        catenary: 1500,
        widthM: 0.03,
        kind: 'phase',
        offset: [0, 0],
        high: true,
      },
    ]);
    const packer = new Packer();
    packer.add('decor', mesh);
    const { layer, transfer } = packer.done();
    const group = unpack(structuredClone(layer, { transfer: transfer as ArrayBuffer[] })).layers;
    const wires = group.get('decor')!.children[0] as Mesh;
    wires.traverse(restoreWires);
    const renderer = {
      getCurrentViewport: (target: Vector4) => target.set(0, 0, 1260, 900),
    } as unknown as WebGLRenderer;
    wires.onBeforeRender(renderer, ...([] as unknown as [never, never, never, never, never]));
    const { viewport } = (wires.material as ShaderMaterial).uniforms;
    expect((viewport!.value as Vector4).toArray()).toEqual([0, 0, 1260, 900]);
    // Nothing else is touched.
    const other = new Object3D();
    restoreWires(other);
    expect(other.onBeforeRender).toBe(Object3D.prototype.onBeforeRender);
  });
});
