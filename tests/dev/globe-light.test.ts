// Prototype (not for main): how few bytes a tile takes (dev/globe/layout.ts, coarse.ts
// `boxMesh`, tile-layer.ts): what is drawn is what the app built, within a stated step.
import { Mesh, Raycaster, ShaderLib, Vector3, type MeshLambertMaterial } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import { textureBytes } from '../../dev/globe/budget';
import { packTile, unpackTile } from '../../dev/globe/cache';
import { PICTURE_PX, boxMesh, coarseGround, coarseHeights } from '../../dev/globe/coarse';
import { groundMesh, terrainGrid } from '../../dev/globe/ground';
import { rangesOf, refOfHit, tableProblem } from '../../dev/globe/ids';
import { buildingMesh, type Packed } from '../../dev/globe/job-build';
import { lightGround } from '../../dev/globe/layout';
import { tileFrame } from '../../dev/globe/overture';
import { indexed, shortNormals } from '../../dev/globe/pack';
import { worldSheet } from '../../dev/globe/sheets';
import { TileLayers, type TileResult } from '../../dev/globe/tile-layer';
import { buildContext } from '../../src/render3d/context';
import { smoothFacadeNormals } from '../../src/render3d/facade-normals';
import { roofRegion } from '../../src/render3d/roof-finish';
import { createTerrain } from '../../src/render3d/terrain';
import { mapPalettes } from '../../src/render/style';
import { cornersOf } from './globe-corners';
import { town } from './globe-town';

const tile = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(tile);
const { own, heightAt } = town(tile);
// A round tower, whose light rolls from facet to facet, and roofs that slope.
const [round, hipped] = [0, 1].map((n) => {
  const [x, y] = own.buildings[0]!.geometry[0]![0]!;
  const ring = Array.from({ length: n ? 4 : 24 }, (_, i) => {
    const turn = (i / (n ? 4 : 24)) * 2 * Math.PI + 0.4;
    return [x + n * 200 + 40 * Math.cos(turn), y - 200 + 40 * Math.sin(turn)] as [number, number];
  });
  const props = { height: 14, ...(n && { roof_shape: 'hipped' }) };
  return { ...own.buildings[0]!, id: `gers-own-${n}`, geometry: [ring], props };
});
own.buildings.push(round!, hipped!);
const assembled = assembleBuildings(frame, own, [], { world: worldSheet });
const terrain = createTerrain(terrainGrid(frame, heightAt), []);
const build = (detail: 'near' | 'far') =>
  buildingMesh(frame, assembled, terrain, detail, '').packed;

/** What the app builds, each number by its corner. */
function baked(detail: 'near' | 'far') {
  const context = buildContext(
    assembled.features,
    terrain,
    false,
    mapPalettes.light,
    undefined,
    false,
    roofRegion(undefined, frame.origin),
    false,
  );
  const geometry = detail === 'near' ? context.detailedBuildings : context.buildings;
  smoothFacadeNormals(geometry);
  const at = (name: string, i: number) => {
    const { array, itemSize } = geometry.getAttribute(name);
    return [...(array as Float32Array).subarray(i * itemSize, (i + 1) * itemSize)];
  };
  return { at, count: geometry.getAttribute('position').count };
}
const degrees = (a: number[], b: number[]) => {
  const cross = [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
  const dot = a.reduce((sum, v, k) => sum + v * b[k]!, 0);
  return (Math.atan2(Math.hypot(...cross), dot) * 180) / Math.PI;
};
const bytesOf = ({ attributes }: Packed) =>
  Object.fromEntries(
    Object.entries(attributes).map(([name, { array, itemSize }]) => [
      name,
      (itemSize * array.byteLength) / (array as Uint8Array).length,
    ]),
  );
/** Attributes of the app's that a tile no longer has. */
const dropped = ['color', 'uv', 'windowInfo', 'windowSeed', 'facade', 'floodInfo', 'smoothNormal'];

for (const detail of ['near', 'far'] as const)
  describe(`the buildings of a tile (${detail})`, () => {
    const packed = build(detail),
      was = baked(detail);

    it('are drawn where and as the app built them, triangle by triangle', () => {
      const corners = cornersOf(packed);
      // The undersides of plain blocks that stand on the ground are left out, and nothing else.
      const under = (i: number) => detail === 'far' && was.at('normal', i)[1]! < -0.9;
      const kept = Array.from({ length: was.count }, (_, i) => i).filter((i) => !under(i));
      expect(corners).toHaveLength(kept.length);
      expect(kept.length < was.count).toBe(detail === 'far');
      let [turned, bent, moved, off] = [0, 0, 0, 0];
      const other: number[] = [];
      const foot = new Map<number, number>();
      let from = 0;
      for (const { start, count } of rangesOf(packed.ids!)) {
        const ends = new Set(Array.from({ length: count }, (_, k) => start + k));
        let low = Infinity;
        const first = from;
        while (from < corners.length && ends.has((packed.index as Uint32Array)[from]!))
          low = Math.min(low, was.at('position', kept[from++]!)[1]!);
        for (let i = first; i < from; i++) foot.set(i, low);
      }
      expect(from).toBe(kept.length);
      corners.forEach((corner, at) => {
        const i = kept[at]!;
        // To the bit: a step of a centimetre shows at street level.
        const position = was.at('position', i);
        if (corner.position.some((v, k) => v !== position[k])) moved++;
        turned = Math.max(turned, degrees(corner.normal, was.at('normal', i)));
        const smooth = was.at('smoothNormal', i);
        bent = Math.max(bent, degrees(corner.smoothNormal, smooth));
        if (detail === 'far') {
          off = Math.max(off, Math.abs(corner.windowInfo[1]! - (position[1]! - foot.get(at)!)));
          return;
        }
        const isWall = was.at('uv', i)[1]! > 0;
        const facade = was.at('facade', i).map((v, k) => (isWall || !k ? v : 0));
        const read = [...corner.windowInfo, corner.windowSeed, ...corner.facade];
        const told = [...was.at('windowInfo', i), ...was.at('windowSeed', i), ...facade];
        if (read.some((v, k) => v !== told[k])) other.push(i);
      });
      expect(moved).toBe(0);
      expect(turned).toBeLessThan(detail === 'far' ? 0.003 : 0.0015);
      expect(bent).toBeLessThan(detail === 'far' ? 0.005 : 0.002);
      expect(off).toBeLessThanOrEqual(1 / 128 + 1e-4);
      expect(other).toEqual([]);
      // The tower's light does roll.
      const rolls = corners.filter((c) => degrees(c.normal, c.smoothNormal) > 1);
      expect(rolls.length).toBeGreaterThan(24);
    });

    it('take few bytes, and a vertex that comes again is kept once', () => {
      const near = { position: 12, normal: 8, wall: 8, surface: 2 };
      const far = { position: 12, normal: 4, wall: 4 };
      expect(bytesOf(packed)).toEqual(detail === 'near' ? near : far);
      const vertices = (packed.attributes.position!.array as Float32Array).length / 3;
      expect(vertices / was.count).toBeLessThan(0.8);
      for (const { array, itemSize } of Object.values(packed.attributes))
        expect((array as Float32Array).length).toBe(vertices * itemSize);
      expect(Math.max(...(packed.index as Uint32Array))).toBe(vertices - 1);
      expect(packed.index).toBeInstanceOf(Uint16Array);
      expect(Boolean(packed.surfaces)).toBe(detail === 'near');
    });

    it('have none of the attributes that were dropped, nor does their material ask for one', () => {
      const { buildings } = new TileLayers(new Map()).make(
        { buildings: build(detail) },
        { x: 0, z: 0, scale: 1 },
      );
      const { vertexShader, fragmentShader } = ShaderLib.lambert;
      const shader = { uniforms: {}, vertexShader, fragmentShader };
      (buildings!.material as MeshLambertMaterial).onBeforeCompile(shader as never, {} as never);
      const asked = [...shader.vertexShader.matchAll(/attribute\s+\w+\s+(\w+)\s*;/g)].map(
        (m) => m[1],
      );
      const has = Object.keys(buildings!.geometry.attributes);
      for (const name of dropped) {
        expect(has).not.toContain(name);
        expect(asked).not.toContain(name);
      }
      // One program draws both kinds: a plain block has no number of a surface.
      expect([...asked, 'position', 'normal'].sort()).toEqual(
        [...has, ...(detail === 'far' ? ['surface'] : [])].sort(),
      );
    });

    it('name the building that a ray hits, by the index', () => {
      const packed = build(detail);
      const vertices = (packed.attributes.position!.array as Float32Array).length / 3;
      expect(tableProblem(packed.ids!, vertices)).toBeUndefined();
      const { buildings } = new TileLayers(new Map()).make(
        { buildings: packed },
        { x: 0, z: 0, scale: 1 },
      );
      for (const { ref, box: b } of assembled.picks) {
        const over = new Vector3((b[0] + b[2]) / 2 + 0.3, 1000, (b[1] + b[3]) / 2 + 0.2);
        const [hit] = new Raycaster(over, new Vector3(0, -1, 0)).intersectObject(buildings!);
        expect([ref, refOfHit(hit!.object, hit!)]).toEqual([ref, ref]);
      }
      // Once the lists are on the GPU only, a triangle tells nothing: not another building's name.
      const mesh = buildings as Mesh;
      const { index } = mesh.geometry;
      index!.onUploadCallback();
      expect(refOfHit(mesh, { faceIndex: 5 })).toBeUndefined();
    });

    it('come back from the store as they were, but for a millimetre', async () => {
      const value = { buildings: build(detail) };
      const back = await unpackTile<typeof value>(await packTile(tile, value));
      const [was, is] = [value, back].map(
        ({ buildings }) => buildings.attributes.position!.array as Float32Array,
      ) as [Float32Array, Float32Array];
      expect(was.reduce((most, v, i) => Math.max(most, Math.abs(v - is[i]!)), 0)).toBeLessThan(
        6e-4,
      );
      value.buildings.attributes.position = back.buildings.attributes.position!;
      expect(back).toStrictEqual(value);
    });

    it('are the same bytes at every build', () => {
      const again = build(detail);
      expect(again).toStrictEqual(packed);
    });
  });

describe('the underside of a plain block', () => {
  it('stays where it can be seen: under a roof on posts', () => {
    const { own } = town(tile);
    const porch = { ...own.buildings[0]!, props: { class: 'roof', height: 8 } };
    const assembled = assembleBuildings(frame, { buildings: [porch], parts: [] }, [], {
      world: worldSheet,
    });
    const { packed } = buildingMesh(frame, assembled, terrain, 'far', '');
    expect(cornersOf(packed).some(({ normal }) => normal[1]! < -0.9)).toBe(true);
  });

  it('stays where a part begins higher up, and goes where it stands on the ground', () => {
    const house = town(tile).own.buildings[0]!;
    const looksDown = (min_height?: number) => {
      const part = {
        ...house,
        id: 'gers-part',
        props: { building_id: house.id, height: 9, ...(min_height && { min_height }) },
      };
      const whole = { ...house, props: { ...house.props, has_parts: true } };
      const assembled = assembleBuildings(frame, { buildings: [whole], parts: [part] }, [], {
        world: worldSheet,
      });
      expect(assembled.features.map(({ parts }) => parts?.length)).toEqual([1]);
      const { packed } = buildingMesh(frame, assembled, terrain, 'far', '');
      return cornersOf(packed).filter(({ normal }) => normal[1]! < -0.9).length;
    };
    expect(looksDown(4)).toBe(6);
    expect(looksDown()).toBe(0);
  });

  it('is behind walls that go into the ground all round, on a steep slope too', () => {
    const { own } = town(tile);
    const steep = createTerrain(
      terrainGrid(frame, (u) => 300 + (u - frame.cx) * frame.mPerUnit * 0.6),
      [],
    );
    const assembled = assembleBuildings(frame, { buildings: [own.buildings[0]!], parts: [] }, [], {
      world: worldSheet,
    });
    const { packed } = buildingMesh(frame, assembled, steep, 'far', '');
    const corners = cornersOf(packed);
    expect(corners.filter(({ normal }) => normal[1]! < -0.9)).toEqual([]);
    // Its floor hangs over the ground on the low side, so there is a plinth to close it.
    const [ring] = assembled.features[0]!.rings;
    const grounds = ring!.map(({ x, y }) => steep.groundAt(x, y));
    const low = Math.min(...grounds);
    const [, x1] = [Math.min(...ring!.map(({ x }) => x)), Math.max(...ring!.map(({ x }) => x))];
    expect(steep.groundAt(x1, ring![0]!.y) - low).toBeGreaterThan(2);
    for (const { x, y } of ring!) {
      const here = corners.filter(({ position: [a, , b] }) => Math.hypot(a! - x, b! - y) < 0.01);
      expect(Math.min(...here.map(({ position }) => position[1]!))).toBeLessThan(
        steep.groundAt(x, y),
      );
    }
  });
});

describe('normals in 16 bits', () => {
  it('are worked out once for each direction, wherever it comes again', () => {
    // Two slopes and a wall in turn, as the roofs of a street come.
    const some = [0.6, 0.64, 0.48, -0.36, 0.8, 0.48, 1, 0, 0];
    const many = Float32Array.from({ length: 9 * 500 }, (_, i) => some[i % 9]!);
    const round = vi.spyOn(Math, 'round');
    const calls = (normals: Float32Array) => {
      round.mockClear();
      const short = shortNormals(normals);
      return { short, n: round.mock.calls.length };
    };
    const [once, often] = [calls(new Float32Array(some)), calls(many)];
    round.mockRestore();
    expect(often.n).toBe(once.n);
    for (let i = 0; i < 500; i++)
      expect(often.short.subarray(i * 12, i * 12 + 12)).toEqual(once.short);
  });
});

describe('an index', () => {
  const of = (count: number) =>
    indexed({
      attributes: {
        position: {
          array: Float32Array.from({ length: count * 3 }, (_, i) => i),
          itemSize: 3,
          normalized: false,
        },
      },
      ids: { unit: 'vertex', refs: ['a'], ranges: new Uint32Array([0, 0, count]) },
    }).index;

  it('never says 65535 in 16 bits, which ends a strip in WebGL 2', () => {
    expect(of(65535)).toBeInstanceOf(Uint16Array);
    expect(of(65536)).toBeInstanceOf(Uint32Array);
  });

  it('shares no vertex between two buildings', () => {
    const array = new Float32Array([...[1, 2, 3], ...[1, 2, 3], ...[1, 2, 3], ...[4, 5, 6]]);
    const { index, ids, attributes } = indexed({
      attributes: { position: { array, itemSize: 3, normalized: false } },
      ids: { unit: 'vertex', refs: ['a', 'b'], ranges: new Uint32Array([0, 0, 2, 1, 2, 2]) },
    });
    expect([...(index as Uint16Array)]).toEqual([0, 0, 1, 2]);
    expect([...ids!.ranges]).toEqual([0, 0, 1, 1, 1, 2]);
    expect(attributes.position!.array).toEqual(new Float32Array([1, 2, 3, 1, 2, 3, 4, 5, 6]));
  });
});

describe('the boxes of a coarse tile', () => {
  it('have the layout of the plain blocks, in fewer bytes still', () => {
    const list = [0, 1].map((n) => ({
      ...{ x: n * 50, y: 9, ux: 0.6, uy: 0.8, long: 40, short: 12, bottomM: 0, topM: 9.7 },
      row: 2 + 2 * n,
    }));
    const boxes = boxMesh(list, () => 100);
    expect(bytesOf(boxes)).toEqual({ position: 12, normal: 4, wall: 4 });
    expect(Object.keys(boxes.attributes)).toEqual(Object.keys(build('far').attributes));
    // A facet's own normal is the smooth one, as the app has it of a box.
    for (const corner of cornersOf(boxes)) expect(corner.smoothNormal).toEqual(corner.normal);
    const [wall, roof] = [cornersOf(boxes)[0]!, cornersOf(boxes)[29]!];
    expect([wall.row, roof.row, roof.windowInfo[1]]).toEqual([2, 3, 10]);
  });
});

describe('the ground of a tile', () => {
  const at = { x: 0, z: 0, scale: 1 };
  const coarse = tileFrame({ z: 12, x: tile.x >> 2, y: tile.y >> 2 });
  const made = (of: 'L1' | 'L2') => {
    const ground =
      of === 'L1'
        ? groundMesh(frame, terrain.groundAt)
        : coarseGround(coarse, coarseHeights(coarse.tile, heightAt));
    const layers = new TileLayers(new Map());
    const cut = of === 'L2' ? { sideM: coarse.sideM, depthM: 40 } : undefined;
    const layer = layers.make({ ground: lightGround(ground) } as TileResult, at, cut);
    return { ground, layers, geometry: layer.ground!.geometry };
  };

  for (const level of ['L1', 'L2'] as const)
    it(`keeps its corners and its picture’s place to the bit, and its light within a step (${level})`, () => {
      const { ground, geometry } = made(level);
      const { position, normal, uv } = geometry.attributes;
      const count = ground.positions.length / 3;
      expect((position!.array as Float32Array).slice(0, count * 3)).toEqual(ground.positions);
      let [turned, off] = [0, 0];
      for (let i = 0; i < count; i++) {
        const n = [normal!.getX(i), normal!.getY(i), normal!.getZ(i)];
        turned = Math.max(turned, degrees(n, [...ground.normals.subarray(i * 3, i * 3 + 3)]));
        const [u, v] = [ground.uvs[i * 2]!, ground.uvs[i * 2 + 1]!];
        off = Math.max(off, Math.abs(uv!.getX(i) - u), Math.abs(uv!.getY(i) - v));
      }
      expect(turned).toBeLessThan(0.003);
      expect(off).toBe(0);
      const bytes = [position, normal, uv].map((a) => a!.array.byteLength / a!.count);
      expect(bytes).toEqual([12, 8, 4]);
    });

  it('keeps its light within a step on every slope, with one try a normal', () => {
    const slopes = [0, 0.8, 8, 30, 60, 80].flatMap((degrees) =>
      [0, 37, 200].map((way) => [Math.tan((degrees * Math.PI) / 180), (way * Math.PI) / 180]),
    );
    const round = vi.spyOn(Math, 'round');
    for (const [rise, way] of slopes) {
      // Uneven, so that no two corners have the same normal.
      const along = (x: number, y: number) =>
        rise! * (x * Math.cos(way!) + y * Math.sin(way!)) + 2 * Math.sin(x / 90 + y / 70);
      const ground = groundMesh(frame, along);
      round.mockClear();
      const { normals } = lightGround(ground);
      expect(round.mock.calls.length).toBeLessThanOrEqual(ground.normals.length);
      let turned = 0;
      for (let i = 0; i < ground.normals.length / 3; i++)
        turned = Math.max(
          turned,
          degrees(
            [...normals.subarray(i * 4, i * 4 + 3)].map((v) => v / 32767),
            [...ground.normals.subarray(i * 3, i * 3 + 3)],
          ),
        );
      expect(turned).toBeLessThan(0.003);
    }
    round.mockRestore();
  });

  it('comes from the worker as it is drawn: the page works nothing out', () => {
    const ground = lightGround(groundMesh(frame, (x, y) => 40 * Math.sin(x / 90 + y / 70)));
    const round = vi.spyOn(Math, 'round');
    for (const cut of [undefined, { sideM: frame.sideM, depthM: 40 }]) {
      const { attributes } = new TileLayers(new Map()).make({ ground }, at, cut).ground!.geometry;
      const count = ground.positions.length / 3;
      expect((attributes.normal!.array as Int16Array).slice(0, count * 4)).toEqual(ground.normals);
      expect((attributes.uv!.array as Uint16Array).slice(0, count * 2)).toEqual(ground.uvs);
    }
    expect(round).not.toHaveBeenCalled();
    round.mockRestore();
  });

  it('weighs in the budget what its buffers hold, once', () => {
    for (const [level, px] of [
      ['L1', 2048],
      ['L2', PICTURE_PX],
    ] as const) {
      const { layers, geometry } = made(level);
      const real = [...Object.values(geometry.attributes), geometry.index!].reduce(
        (sum, { array }) => sum + array.byteLength,
        0,
      );
      expect(layers.bytesOf(undefined, level, px)).toBe(real + textureBytes(px));
    }
  });
});
