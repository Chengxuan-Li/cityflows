import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as coarse from '../../src/tiled/coarse';
import * as farRoofs from '../../src/tiled/far-roofs';
import * as format from '../../src/tiled/format';
import * as geometry3d from '../../src/tiled/geometry3d';
import * as layers from '../../src/tiled/layers/format';
import * as heights from '../../src/tiled/layers/terrain/heights';
import * as packOpen from '../../src/tiled/pack-open';
import * as placeNames from '../../src/tiled/place-names';
import * as pmtiles from '../../src/tiled/pmtiles';
import { openSource } from '../../src/tiled/release';
import {
  goldenCases,
  goldenIdsCases,
  goldenMeshoptCases,
  goldenPaletteCases,
  goldenRelease,
  goldenStepsCases,
  goldenWires,
  readGoldenRelease,
  type GoldenLib,
} from './golden';

// TASK-703 (docs/decisions/2026-12-28-shared-basis.md, "Formats and versions"): each format's
// bytes for a fixed input, pinned. claude/a2-round2 at 2fcfa04f, whose encoders built the live A2
// release, gives the same bytes for every case (checked outside the repository: TASK-703). A
// change to a pin is a format change: it needs a version decision, not a new pin.

const GOLDEN: Record<string, string> = {
  container: '16052455a59c501cc9c247015fcd720798d938bb4631309f0a9730d35525ea87',
  near3d: '4829e38826da153d31b4ab45b795e68b57db297c6863a57dcb23be83c010b32e',
  far3d: 'ba50b039f5a39d7db0453beb04ee922c6afe9a80d369a0e80464d850e5449649',
  layer: '2e37455ca9b05bc063625d91cc2d19aa35bc0ceb69c9b3bf030a523180b3f595',
  coarse: '44e6c3a44dd860f1ecd0673a9d7fcb2ba85708133fcd0b619bb9a5f238f41829',
  coarseMerge: '376d965f30b4a022f93b22c08052ff34a3f34a6cc1065b9e52b68595c084fabb',
  coarseSplit: 'd256a08b66be9a458092d3239265587a06c2c8fa1834527aa5d8b3c276ca12fa',
  coarseThin: 'bc40217919451669d3d2d7c3d5a5d400c8e77f5c8b606e5d22a38ec5776faf42',
  coarseShrink: '7c8d5a093786d39858c0766760e7ecd1c69019d4a7259caa5033dd5f8af119f2',
  coarseLevels: '1967ec8bb30d7bcb82cf7251628de32e005ae8d9b155ffe4e3931b4219dd3efa',
  farRoofs: 'b55d8915b5455cb6c224a9b2ad19e212d1b2f8697e4ce9b7d8fba6ed7c46ef29',
  placeNames: '7429a112a8119f51fcc222fc5aa1d54b35ba8cea08c8e9722bbd92c44fcd0fe7',
  placeNameCandidates: 'd08e05aea2f1f4c7b5a5d1dee4eac64b1b07cae7adf146d39cde586389d20dd2',
  terrainHeights: 'e42347994542c8b306bb5377d4e2cf6bbfcd364e7b7ac449806ca094a920e326',
  pmtiles: 'ed68188d24cbbc50a5d18766ec18c765341e4de800e5434a8b2740a38e9ba0f6',
  openBundle: '68585ed896f9c8eb5c467f1025e08a2fb8d29802f883a99bb01385ff406f37de',
  release: 'd2704fe049ee232c09c103e5fcb2a4d18750e62efcc266f7758b74ce32e6a1e2',
};

// TASK-712: the near tile with its ref table (additive: `near3d` above is unchanged).
const GOLDEN_IDS: Record<string, string> = {
  near3dIds: '0ea8f95572b0779b6459027f871cb07b2e885b42d713d7c9bc2806d33fd0de79',
};

// TASK-722: the near tile with its building palette (additive: the pins above are unchanged).
const GOLDEN_PALETTE: Record<string, string> = {
  near3dPalette: 'ad43448ca969038c8b060d1fd123bb7b363d38733924777f59c9e3ebcef78d0b',
};

// TASK-731: the tiles of format 3, stored by steps (additive: the pins above are unchanged, and
// still read, as format 2).
const GOLDEN_STEPS: Record<string, string> = {
  near3dSteps: 'b7e8eb85a57b25ec6c368b55d05d6236f9caeac4584b70ccc3e7a87240fa5bd0',
  far3dSteps: '187999282e0858b057e0c5c9c9b4c3563747d5f2fe95cf19c2b44ea770e54d86',
  layerSteps: 'ee215312d96aacf2df584a22a4f8ec0f7ae017702e40ef14e12618dfc054b256',
  groundSteps: '3927be27cfd716ac0d3c3df16cb2d0464ecfe2c98ce4771c233ae6bee6249f69',
};

// TASK-736: the stepped tiles with a meshoptimizer index, format 4 (additive: the pins above are
// unchanged, and still read). meshoptimizer 1.3.0's encoder.
const GOLDEN_MESHOPT: Record<string, string> = {
  near3dMeshopt: '67f9c99833ff73bf5b614f715e6b27456fcd47982027c32abe7264897d357499',
  far3dMeshopt: '5fa11e6dad88ed33580d5a380be41bb97c93070f830bd4a3b3abaf21a57dbe9d',
  layerMeshopt: '1aa7d5ca695840cf233c64d2cbad535d94f54bc32ed601557487d8e961298208',
  groundMeshopt: 'cc66ef9cc6202ccaa2ee4993023992de5435b1e9ce9d0dad7c6eb1c48e5ce816',
  linesMeshopt: '9e9e6ddf34d9ff4c34815a80a837a188b744b8efe2a02af680d5353a9fb85783',
};

const lib: GoldenLib = {
  format,
  geometry3d,
  layers,
  coarse,
  farRoofs,
  placeNames,
  heights,
  pmtiles,
  packOpen,
};
/** Byte 9 of a gzip header names the system that wrote it (10 on Windows, 3 on Linux): kept at the
 * pins' 10, so the bytes do not depend on where the test runs. */
const gzip = (b: Uint8Array) => {
  const packed = new Uint8Array(gzipSync(b, { level: 9 }));
  packed[9] = 10;
  return packed;
};
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

afterEach(() => vi.unstubAllGlobals());

describe('T703: golden vectors', () => {
  const cases = goldenCases(lib, gzip);

  it("encodes each format's fixed input to the pinned bytes", () => {
    expect(Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, sha(v)]))).toEqual(
      Object.fromEntries(Object.entries(GOLDEN).filter(([k]) => k !== 'release')),
    );
  });

  it('decodes them again', () => {
    expect(format.decodeTiled(cases.container!).meta).toEqual({ note: 'golden', n: [1, 2.5, -3] });
    const near = geometry3d.decodeTile3d(cases.near3d!);
    expect(Object.keys(near.meshes)).toEqual([
      'surfaces',
      'markings',
      'buildings',
      'detailedBuildings',
    ]);
    expect(near.meshes.buildings!.attributes.normal!.array).toBeInstanceOf(Int8Array);
    expect([...near.piers]).toEqual([10.5, 20.25, 6, 1.5, -3, 7, 4.75, 0]);
    const far = geometry3d.decodeTile3d(cases.far3d!);
    expect(far.meshes.farRoads!.index).toBeInstanceOf(Uint32Array);
    const layer = layers.decodeLayerTile(cases.layer!);
    expect(layer.extra).toEqual({ names: ['Römer', 'Hauptwache'], version: 2 });
    expect([...layer.instances.ids!.id!.array]).toEqual([7, 70_000, 2 ** 31]);
    const tile = coarse.coarseTile(layers.decodeLayerTile(cases.coarse!));
    expect(tile.buildings.turn.length).toBe(40);
    expect(tile.ground!.length).toBe(coarse.GROUND_TEX ** 2 * 4);
    expect(JSON.parse(new TextDecoder().decode(cases.placeNames!))).toHaveLength(5);
    const bundle = packOpen.decodeOpenBundle(cases.openBundle!);
    expect(bundle.archives.get('3d')!.size).toBe(cases.pmtiles!.length);
  });

  it('reads the golden release (version 2) to the pinned result', async () => {
    const BASE = 'http://tiles.golden/a2/';
    const { files, at } = goldenRelease(lib, gzip);
    vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
      const bytes = files.get(String(input).slice(BASE.length));
      if (!bytes) return new Response('Not found', { status: 404 });
      const range = (init?.headers as Record<string, string> | undefined)?.Range ?? '';
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (!m) return new Response(bytes.slice());
      const end = Math.min(Number(m[2]), bytes.length - 1);
      return new Response(bytes.slice(Number(m[1]), end + 1), { status: 206 });
    });
    const source = await openSource(BASE);
    // Frankfurt's traffic and trains, as it registers them.
    source.register({
      name: 'traffic',
      mount: '',
      isPath: (p) => p === 'manifest.json' || p === 'core.bin.gz' || /^(map|cells|day)\//.test(p),
      credits: 'manifest.json',
    });
    source.register({ name: 'trains', mount: 'trains/', priorityClass: 4, keepBytes: 4e6 });
    expect(sha(await readGoldenRelease(source, at))).toBe(GOLDEN.release);
  });

  it('TASK-712: pins the near tile with its table, the meshes as near3d', () => {
    const ids = goldenIdsCases(lib);
    expect(Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, sha(v)]))).toEqual(
      GOLDEN_IDS,
    );
    const withIds = geometry3d.decodeTile3d(ids.near3dIds!);
    const plain = geometry3d.decodeTile3d(cases.near3d!);
    expect(withIds.meshes).toEqual(plain.meshes);
    expect([...withIds.piers]).toEqual([...plain.piers]);
    const { ids: table, ...meta } = withIds.meta;
    expect(meta).toEqual(plain.meta);
    expect(table!.refs).toHaveLength(22);
    expect(geometry3d.refAt(withIds.ids, 'buildings', 0)).toBe('osm:way/1000');
    expect(geometry3d.refAt(withIds.ids, 'detailedBuildings', 0)).toBe('osm:way/1111');
    // The seventh run's triangles are no object's.
    const runs = withIds.ids!.ranges.buildings!;
    const n = runs.length / 3;
    expect(runs[n + 6]! - (runs[n + 5]! + runs[2 * n + 5]!)).toBeGreaterThan(0);
    expect(geometry3d.refAt(withIds.ids, 'buildings', runs[n + 5]! + runs[2 * n + 5]!)).toBeNull();
  });

  it('TASK-722: pins the near tile with its palette, which the decoder reads back', () => {
    const cases = goldenPaletteCases(lib);
    expect(Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, sha(v)]))).toEqual(
      GOLDEN_PALETTE,
    );
    const tile = geometry3d.decodeTile3d(cases.near3dPalette!);
    const { entries } = tile.meta.palette!;
    const refs = tile.palette!.refs;
    // Only the entries the meshes use (every third owner's last is not), a few under 256: Uint8.
    expect(entries).toBeLessThan(137);
    expect(tile.palette!.colours.length).toBe(4 * entries);
    expect(refs.length).toBeLessThanOrEqual(32);
    // Every owner's ref is one the table names: the palette keeps none of its own.
    expect(tile.meta.palette!.refs).toEqual([]);
    expect(refs.every((r) => tile.ids!.refs.includes(r))).toBe(true);
    for (const kind of ['buildings', 'detailedBuildings'] as const) {
      const index = tile.meshes[kind]!.attributes.colourIndex!.array;
      expect(index).toBeInstanceOf(Uint8Array);
      expect(tile.meshes[kind]!.attributes.color).toBeUndefined();
      expect(Math.max(...index)).toBeLessThan(entries);
      expect(Math.min(...index)).toBeGreaterThan(0);
    }
    // The owners' rows in entry order and apart (an owner without a ref between is in none).
    for (let k = 1; k < refs.length; k++)
      expect(tile.palette!.first[k]).toBeGreaterThanOrEqual(
        tile.palette!.first[k - 1]! + tile.palette!.count[k - 1]!,
      );
    // The table beside it is as given.
    expect(geometry3d.refAt(tile.ids, 'buildings', 0)).toBe('osm:way/2000');
  });

  it('TASK-731: pins the tiles stored by steps (format 3), which read back to the plain ones', () => {
    const steps = goldenStepsCases(lib);
    expect(Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, sha(v)]))).toEqual(
      GOLDEN_STEPS,
    );
    expect(geometry3d.NEAR_STEP_M).toBe(1 / 64);
    expect(geometry3d.FAR_STEP_M).toBe(1 / 16);
    expect(geometry3d.GROUND_STEP_M).toBe(1 / 256);
    const version = (b: Uint8Array) =>
      (
        JSON.parse(new TextDecoder().decode(b.subarray(8, 8 + b[4]! + 256 * b[5]!))) as {
          version: number;
        }
      ).version;
    // The plain tiles stay format 2, the stepped ones are 3; both read.
    expect(version(cases.near3d!)).toBe(2);
    expect(version(steps.near3dSteps!)).toBe(3);
    const pairs = [
      [steps.near3dSteps!, cases.near3d!, 1 / 64],
      [steps.far3dSteps!, cases.far3d!, 1 / 16],
    ] as const;
    for (const [stepped, plain, step] of pairs) {
      const a = geometry3d.decodeTile3d(plain),
        b = geometry3d.decodeTile3d(stepped);
      expect(Object.keys(b.meshes)).toEqual(Object.keys(a.meshes));
      expect([...b.piers]).toEqual([...a.piers]);
      for (const [name, m] of Object.entries(a.meshes)) {
        const n = b.meshes[name as keyof typeof b.meshes]!;
        expect([...n.index]).toEqual([...m.index]);
        expect(n.index.constructor).toBe(m.index.constructor);
        for (const [attr, { array }] of Object.entries(m.attributes)) {
          const got = n.attributes[attr]!.array;
          expect(got.constructor).toBe(array.constructor);
          if (attr === 'position' || attr === 'farCentre')
            array.forEach((v, i) => expect(Math.abs(got[i]! - v)).toBeLessThanOrEqual(step / 2));
          else if (attr === 'normal' || attr === 'smoothNormal')
            for (let i = 0; i < array.length; i += 3) {
              const dot = [0, 1, 2].reduce((d, k) => d + array[i + k]! * got[i + k]!, 0);
              const la = Math.hypot(array[i]!, array[i + 1]!, array[i + 2]!),
                lb = Math.hypot(got[i]!, got[i + 1]!, got[i + 2]!);
              expect(dot / (la * lb)).toBeGreaterThan(Math.cos((0.75 * Math.PI) / 180));
            }
          else expect([...got]).toEqual([...array]);
        }
      }
    }
    // The ground's zero normals come back zero; the layer's instances and extra as given.
    const ground = layers.decodeLayerTile(steps.groundSteps!).meshes.terrain!;
    const normal = ground.attributes.normal!.array;
    expect(
      normal.some((_, i) => i % 3 === 0 && !normal[i] && !normal[i + 1] && !normal[i + 2]),
    ).toBe(true);
    const layer = layers.decodeLayerTile(steps.layerSteps!);
    expect(layer.extra).toEqual({ names: ['Römer'] });
    expect(layer.instances.trees!.p!.array[1]).toBe(-5.75);
  });

  it('TASK-736: pins the tiles with a meshoptimizer index (format 4), read as format 3', async () => {
    await MeshoptEncoder.ready;
    await geometry3d.loadMeshoptDecoder();
    const mo = goldenMeshoptCases(lib, geometry3d.setMeshoptEncoder, MeshoptEncoder);
    expect(Object.fromEntries(Object.entries(mo).map(([k, v]) => [k, sha(v)]))).toEqual(
      GOLDEN_MESHOPT,
    );
    // Unset again: the stepped tiles are format 3 as before.
    const steps = goldenStepsCases(lib);
    expect(sha(steps.near3dSteps!)).toBe(GOLDEN_STEPS.near3dSteps);
    const header = (b: Uint8Array) =>
      JSON.parse(new TextDecoder().decode(b.subarray(8, 8 + b[4]! + 256 * b[5]!))) as {
        version: number;
        meta: { meshes: Record<string, { meshopt?: string }> };
      };
    for (const k of ['near3d', 'far3d', 'layer', 'ground']) {
      const h = header(mo[`${k}Meshopt`]!);
      expect(h.version).toBe(4);
      expect(Object.values(h.meta.meshes).every((m) => m.meshopt === 'triangles')).toBe(true);
    }
    expect(header(mo.linesMeshopt!).meta.meshes.wires!.meshopt).toBe('lines');
    // The meshes as format 3 gives them, a triangle's corners maybe turned.
    const sameTriangles = (p: ArrayLike<number>, q: ArrayLike<number>) => {
      expect(q.length).toBe(p.length);
      let turned = 0;
      for (let t = 0; t < p.length; t += 3) {
        const a = [p[t], p[t + 1], p[t + 2]],
          b = [q[t], q[t + 1], q[t + 2]];
        const k = [0, 1, 2].find((r) => a.every((v, i) => v === b[(i + r) % 3]));
        expect(k).toBeDefined();
        if (k) turned++;
      }
      return turned;
    };
    let turned = 0;
    for (const k of ['near3d', 'far3d'] as const) {
      const a = geometry3d.decodeTile3d(steps[`${k}Steps`]!),
        b = geometry3d.decodeTile3d(mo[`${k}Meshopt`]!);
      for (const [name, m] of Object.entries(a.meshes)) {
        const n = b.meshes[name as keyof typeof b.meshes]!;
        expect(n.attributes).toEqual(m.attributes);
        expect(n.index.constructor).toBe(m.index.constructor);
        turned += sameTriangles(m.index, n.index);
      }
    }
    for (const k of ['layer', 'ground'] as const) {
      const a = layers.decodeLayerTile(steps[`${k}Steps`]!),
        b = layers.decodeLayerTile(mo[`${k}Meshopt`]!);
      expect(b.instances).toEqual(a.instances);
      for (const [name, m] of Object.entries(a.meshes)) {
        expect(b.meshes[name]!.attributes).toEqual(m.attributes);
        turned += sameTriangles(m.index, b.meshes[name]!.index);
      }
    }
    expect(turned).toBeGreaterThan(0);
    // A line's pairs stay as they were.
    const wires = layers.decodeLayerTile(mo.linesMeshopt!).meshes.wires!;
    const byLayer = (b: Uint8Array) => layers.decodeLayerTile(b).meshes.wires!;
    const stepped = byLayer(
      layers.encodeLayerTile(
        'golden',
        '3_4',
        { x: -57.1689453125, z: -1.1923828125 },
        { meshes: { wires: goldenWires() } },
        1 / 64,
      )!.bytes,
    );
    expect(wires.attributes).toEqual(stepped.attributes);
    expect([...wires.index]).toEqual([...stepped.index]);
    expect(wires.index.length % 2).toBe(0);
  });
});
