import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  PerspectiveCamera,
} from 'three';
import { describe, expect, it } from 'vitest';
import { createBuildingPicker, type PickContext } from '../../src/tiled/building-pick';
import {
  encodeFacts,
  encodeFootprints,
  factsFile,
  factsOf,
  footprintsFile,
} from '../../src/tiled/facts';
import {
  decodeTile3d,
  encodeTile3d,
  TILE3D_KIND,
  type MeshSource,
} from '../../src/tiled/geometry3d';
import { toBufferGeometry } from '../../src/tiled/three-adapter';
import type { City, ContextFeature } from '../../src/schema';

// TASK-712: the building picker (building-pick.ts) on a tile of two boxes: the ray meets the near
// one, its triangle is the ref's by the table, its facts come from its z16 tile with each value's
// source; the sky, a box behind a hill and a release without facts as they should be.

/** A box `w` x `d`, `h` high, at (x, z), as a builder writes it (no index). */
function box(x: number, z: number, w: number, d: number, h: number) {
  const g = new BoxGeometry(w, h, d).translate(x + w / 2, h / 2, z + d / 2).toNonIndexed();
  return g;
}
/** The boxes as one three geometry (no index). */
function mergedGeometry(parts: BufferGeometry[]) {
  const m = merged(parts);
  const g = new BufferGeometry();
  g.setAttribute(
    'position',
    new Float32BufferAttribute(m.attributes.position!.array as Float32Array, 3),
  );
  g.setAttribute(
    'normal',
    new Float32BufferAttribute(m.attributes.normal!.array as Float32Array, 3),
  );
  return g;
}
function merged(parts: BufferGeometry[]): MeshSource {
  const join = (name: string) => {
    const arrays = parts.map((g) => g.getAttribute(name).array as Float32Array);
    const out = new Float32Array(arrays.reduce((n, a) => n + a.length, 0));
    let at = 0;
    for (const a of arrays) out.set(a, (at += a.length) - a.length);
    return { array: out, itemSize: 3, normalized: false };
  };
  return { attributes: { position: join('position'), normal: join('normal') }, index: null };
}

const square = (x: number, z: number, w: number, d: number) => [
  { x, y: z },
  { x: x + w, y: z },
  { x: x + w, y: z + d },
  { x, y: z + d },
  { x, y: z },
];
// Block (100, 200) of a grid from 0 at 100 m: its z16 tiles (200..201, 400..401) of 50 m.
const BLOCK = { x: 100, y: 200, size: 100 };
const corner = { x: BLOCK.x * BLOCK.size, z: BLOCK.y * BLOCK.size };
// Seen from the south: `near` (z from 20 to 30 m in), and `far` behind it (10 to 20 m), lower.
const near = box(corner.x + 10, corner.z + 20, 10, 10, 20);
const far = box(corner.x + 10, corner.z + 10, 10, 10, 15);
const features: ContextFeature[] = [
  {
    kind: 'area',
    class: 'building',
    rings: [square(corner.x + 10, corner.z + 20, 10, 10)],
    ref: 'osm:way/1',
    sub: 'office',
    heightM: 20,
    roof: { shape: 'flat', colour: '#aa0000' },
    sources: { heightM: { source: 'survey', confidence: 0.9 } },
  },
  {
    kind: 'area',
    class: 'building',
    rings: [square(corner.x + 10, corner.z + 10, 10, 10)],
    ref: 'osm:way/2',
  },
];
const city = {
  geo: {
    origin: { lon: 8.68, lat: 50.11 },
    scale: 1,
    source: {
      kind: 'osm',
      snapshotDate: '2026-12-15',
      attribution: '© OpenStreetMap contributors',
      importerVersion: '1',
      inferredCount: 0,
    },
  },
  sources: {
    survey: {
      name: 'Height survey',
      licence: 'CC0',
      attribution: 'The surveyors',
      how: 'measured',
      date: '2026-01-02',
    },
  },
  context: { features },
} as unknown as City;

function setup(options: { hill?: boolean; facts?: boolean; above?: boolean } = {}) {
  const tri = (g: BufferGeometry) => g.getAttribute('position').count / 3;
  const encoded = encodeTile3d(
    TILE3D_KIND,
    [BLOCK.x, BLOCK.y],
    corner,
    { detailedBuildings: merged([near, far]) },
    [],
    {
      detailedBuildings: [
        { ref: 'osm:way/1', first: 0, count: tri(near) },
        { ref: 'osm:way/2', first: tri(near), count: tri(far) },
      ],
    },
  );
  const tile = decodeTile3d(encoded.bytes);
  const geometry = toBufferGeometry(tile.meshes.detailedBuildings!, {
    bounds: { box: tile.meta.box!, origin: tile.meta.origin },
  });
  const mesh = new Mesh(geometry);
  mesh.name = 'detailedBuildings';
  mesh.position.set(corner.x, 0, corner.z);
  mesh.updateMatrixWorld(true);
  const camera = new PerspectiveCamera(45, 1, 0.1, 2000);
  if (options.above) {
    // Over the near box, looking down on its guessed roof.
    camera.position.set(corner.x + 15, 120, corner.z + 25.01);
    camera.lookAt(corner.x + 15, 0, corner.z + 25);
  } else {
    // South of the near box, at 10 m, looking north at it.
    camera.position.set(corner.x + 15, 10, corner.z + 60);
    camera.lookAt(corner.x + 15, 10, corner.z + 15);
  }
  camera.updateMatrixWorld(true);
  const all = factsOf(city, () => true);
  const file = factsFile(
    city,
    { frame: 'test', tile: { z: 16, x: 200, y: 400, square: [10000, 20000, 10050, 20050] } },
    all.objects,
  );
  const prints = footprintsFile(
    { frame: 'test', tile: { z: 16, x: 200, y: 400, square: [10000, 20000, 10050, 20050] } },
    all.footprints,
  );
  // The roofs layer: a guessed roof over the near box (z 20 to 30 m in, 20 m up) and one over
  // no building (x 40 to 48 m in); its own raycast off, as the view makes it.
  const roofs = new Mesh(
    mergedGeometry([
      box(corner.x + 9, corner.z + 19, 12, 12, 4),
      box(corner.x + 40, corner.z + 20, 8, 10, 4),
    ]),
  );
  roofs.geometry.translate(0, 20, 0);
  roofs.name = 'guessed-roofs';
  roofs.raycast = () => {};
  roofs.updateMatrixWorld(true);
  let shown: unknown = null;
  const ctx: PickContext = {
    camera,
    canvas: { clientWidth: 100, clientHeight: 100 },
    tiles: () => [
      { key: `n:${BLOCK.x}_${BLOCK.y}`, meshes: [mesh] },
      ...(options.above ? [{ key: `L:roofs:${BLOCK.x}_${BLOCK.y}`, meshes: [roofs] }] : []),
    ],
    tileBytes: async () => encoded.bytes,
    decode: async (raw) => decodeTile3d(raw),
    // A hill 30 m high between the camera and the box (z between 35 and 45 m in).
    groundAt: (_, z) => (options.hill && z > corner.z + 35 && z < corner.z + 45 ? 30 : 0),
    // z15 blocks of 100 m, z16 tiles of 50 m, from 0.
    grid: () => ({ tileM: 50, origin: { x: 0, y: 0 } }),
    hasFacts: () => options.facts !== false,
    factsBytes: async (path) => {
      if (path === 'facts/16/200-400.footprints.json.gz') return encodeFootprints(prints);
      if (path !== 'facts/16/200-400.facts.json.gz') throw new Error(`404 ${path}`);
      return encodeFacts(file);
    },
    factsJson: async <T>(path: string) =>
      (path === 'facts/index/12-12-25.json' ? { facts: ['200-400'] } : null) as T | null,
    setHighlight: (o) => void (shown = o),
  };
  return { picker: createBuildingPicker(ctx), shown: () => shown };
}

describe('T712: the building picker', () => {
  it('picks the box the ray meets first, with its values and their sources', async () => {
    const { picker, shown } = setup();
    const picked = await picker.pick(50, 50);
    expect(picked).toMatchObject({
      ref: 'osm:way/1',
      tile: '16/200/400',
      block: '15/100/200',
      key: 'n:100_200',
      values: { sub: 'office', heightM: 20, roof: { shape: 'flat', colour: '#aa0000' } },
    });
    expect(picked!.sources.heightM).toEqual({
      key: 'survey',
      name: 'Height survey',
      how: 'measured',
      date: '2026-01-02',
      licence: 'CC0',
      attribution: 'The surveyors',
      confidence: 0.9,
    });
    expect(picked!.sources.sub).toMatchObject({
      key: 'import',
      name: 'OpenStreetMap',
      how: 'mapped',
    });
    expect(picked!.sources['roof.colour']).toMatchObject({ key: 'import' });
    // The ray met the near box's south wall.
    expect(picked!.point.z).toBeCloseTo(corner.z + 30, 3);
    await picker.show(picked);
    const highlight = shown() as Mesh;
    // The near box's 12 triangles, outlined.
    expect(highlight.geometry.getAttribute('position').count).toBe(36);
    await picker.show(null);
    expect(shown()).toBeNull();
  });

  it('picks nothing in the sky or behind a hill', async () => {
    expect(await setup().picker.pick(50, 2)).toBeNull();
    expect(await setup({ hill: true }).picker.pick(50, 50)).toBeNull();
  });

  it('gives the ref alone where the release has no facts', async () => {
    const picked = await setup({ facts: false }).picker.pick(50, 50);
    expect(picked).toMatchObject({ ref: 'osm:way/1', tile: null, values: {}, missing: 'no-facts' });
  });

  it('resolves a guessed roof over the box by the footprint under it, and none over nothing', async () => {
    const { picker, shown } = setup({ above: true });
    // Straight down onto the roof over the near box.
    const picked = await picker.pick(50, 50);
    expect(picked).toMatchObject({
      ref: 'osm:way/1',
      surface: 'roofs',
      tile: '16/200/400',
      key: 'n:100_200',
      values: { sub: 'office' },
    });
    expect(picked!.point.y).toBeCloseTo(24, 3);
    await picker.show(picked);
    expect((shown() as Mesh).geometry.getAttribute('position').count).toBe(36);
    // The roof over no building: met, but no building found for it.
    expect(await picker.pick(86, 50)).toMatchObject({
      ref: '',
      surface: 'roofs',
      missing: 'not-found',
    });
  });
});
