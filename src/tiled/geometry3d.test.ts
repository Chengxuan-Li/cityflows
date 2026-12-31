import { describe, expect, it } from 'vitest';
import {
  decodeTile3d,
  encodeTile3d,
  FAR3D_KIND,
  FAR_STEP_M,
  fromOctArray,
  fromSteps,
  indexFromSteps,
  indexSteps,
  indexToSteps,
  paletteOf,
  planes,
  rangesOf,
  refAt,
  TILE3D_KIND,
  toOct,
  toSteps,
  unindexSteps,
  unplanes,
  welded,
  type MeshSource,
} from './geometry3d';

/** Two triangles sharing an edge, written as six vertices (as a builder writes them). */
function quad(x: number, z: number): MeshSource {
  const p = [0, 0, 0, 10, 0, 0, 0, 0, 10, 10, 0, 0, 10, 0, 10, 0, 0, 10];
  return {
    attributes: {
      position: {
        array: Float32Array.from(p, (v, i) => v + (i % 3 === 0 ? x : i % 3 === 2 ? z : 0)),
        itemSize: 3,
        normalized: false,
      },
      normal: {
        array: Float32Array.from({ length: 18 }, (_, i) => (i % 3 === 1 ? 1 : 0)),
        itemSize: 3,
        normalized: false,
      },
      color: { array: new Float32Array(18).fill(0.5), itemSize: 3, normalized: false },
    },
    index: null,
  };
}

describe('3D tiles', () => {
  it('welds equal vertices, keeps the triangles, quantises normals and colours', () => {
    const mesh = welded(quad(1000, 2000), { x: 1000, z: 2000 });
    expect([...mesh.index]).toEqual([0, 1, 2, 1, 3, 2]);
    expect([...mesh.attributes.position!.array]).toEqual([0, 0, 0, 10, 0, 0, 0, 0, 10, 10, 0, 10]);
    expect(mesh.attributes.normal!.array).toBeInstanceOf(Int8Array);
    expect([...mesh.attributes.normal!.array.slice(0, 3)]).toEqual([0, 127, 0]);
    expect([...mesh.attributes.color!.array.slice(0, 3)]).toEqual([128, 128, 128]);
    expect(mesh.attributes.color!.normalized).toBe(true);
  });

  it('stores an index a byte plane after another', () => {
    const index = Uint16Array.from([1, 258, 515]);
    expect([...planes(index)]).toEqual([1, 2, 3, 0, 1, 2]);
    expect([...unplanes(planes(index), 2)]).toEqual([1, 258, 515]);
    const wide = Uint32Array.from([70_000, 1]);
    expect([...unplanes(planes(wide), 4)]).toEqual([70_000, 1]);
  });

  it('reads a near and a far tile back: meshes, piers, box', () => {
    const origin = { x: 1000, z: 2000 };
    const near = encodeTile3d(TILE3D_KIND, [3, 4], origin, { slabs: quad(1000, 2000) }, [
      { x: 1005, y: 2005, height: 6, base: 0 },
    ]);
    const tile = decodeTile3d(near.bytes);
    expect(tile.kind).toBe(TILE3D_KIND);
    expect(tile.meta).toEqual(near.meta);
    expect(tile.meta.box).toEqual({ min: [1000, 0, 2000], max: [1010, 0, 2010] });
    expect([...tile.piers]).toEqual([1005, 2005, 6, 0]);
    expect(tile.meshes.slabs!.index.length).toBe(6);
    const far = decodeTile3d(encodeTile3d(FAR3D_KIND, [0, 0], origin, {}).bytes);
    expect(far.kind).toBe(FAR3D_KIND);
    expect(far.meshes).toEqual({});
    expect(far.meta.box).toBeUndefined();
    // TASK-712: no table given, none written or read.
    expect(tile.ids).toBeUndefined();
    expect(tile.meta.ids).toBeUndefined();
    // TASK-722: nor a palette.
    expect(tile.palette).toBeUndefined();
    expect(tile.meta.palette).toBeUndefined();
  });

  it('TASK-712: keeps which ref drew which triangles, per mesh', () => {
    const origin = { x: 1000, z: 2000 };
    const two = (x: number): MeshSource => {
      const a = quad(x, 2000),
        b = quad(x + 20, 2000);
      const join = (name: string) => {
        const p = a.attributes[name]!.array as Float32Array,
          q = b.attributes[name]!.array as Float32Array;
        const out = new Float32Array(p.length + q.length);
        out.set(p);
        out.set(q, p.length);
        return { array: out, itemSize: a.attributes[name]!.itemSize, normalized: false };
      };
      return {
        attributes: { position: join('position'), normal: join('normal'), color: join('color') },
        index: null,
      };
    };
    const encoded = encodeTile3d(
      TILE3D_KIND,
      [3, 4],
      origin,
      { detailedBuildings: two(1000) },
      [],
      {
        // Out of order, a run that meets one of its ref (joined), an empty one, and a mesh not
        // written (dropped).
        detailedBuildings: [
          { ref: 'osm:way/2', first: 2, count: 1 },
          { ref: 'osm:way/1', first: 0, count: 1 },
          { ref: 'osm:way/1', first: 1, count: 1 },
          { ref: 'osm:way/9', first: 3, count: 0 },
        ],
        slabs: [{ ref: 'osm:way/7', first: 0, count: 2 }],
      },
    );
    expect(encoded.meta.ids).toEqual({
      refs: ['osm:way/1', 'osm:way/2'],
      ranges: { detailedBuildings: 2 },
    });
    const tile = decodeTile3d(encoded.bytes);
    expect([...tile.ids!.ranges.detailedBuildings!]).toEqual([0, 1, 0, 2, 2, 1]);
    expect([0, 1, 2, 3, 4].map((t) => refAt(tile.ids, 'detailedBuildings', t))).toEqual([
      'osm:way/1',
      'osm:way/1',
      'osm:way/2',
      null,
      null,
    ]);
    expect(refAt(tile.ids, 'buildings', 0)).toBeNull();
    expect(rangesOf(tile.ids, 'osm:way/1')).toEqual({ detailedBuildings: [[0, 2]] });
    // The meshes are those of the tile without the table.
    const plain = decodeTile3d(
      encodeTile3d(TILE3D_KIND, [3, 4], origin, { detailedBuildings: two(1000) }).bytes,
    );
    expect(tile.meshes).toEqual(plain.meshes);
    // Runs that overlap or pass the mesh are refused.
    expect(() =>
      encodeTile3d(TILE3D_KIND, [3, 4], origin, { slabs: quad(1000, 2000) }, [], {
        slabs: [
          { ref: 'a:b/1', first: 0, count: 2 },
          { ref: 'a:b/2', first: 1, count: 1 },
        ],
      }),
    ).toThrow(/overlap/);
    expect(() =>
      encodeTile3d(TILE3D_KIND, [3, 4], origin, { slabs: quad(1000, 2000) }, [], {
        slabs: [{ ref: 'a:b/1', first: 1, count: 2 }],
      }),
    ).toThrow(/passes/);
  });

  it('TASK-722: keeps the palette the colour indices take, only the entries used', () => {
    const origin = { x: 1000, z: 2000 };
    /** Two quads, a building's (entries 1 and 2: walls and roof) and another's (entry 5). */
    const indexed = (entries: number[]): MeshSource => {
      const a = quad(1000, 2000),
        b = quad(1020, 2000);
      const join = (name: string) => {
        const p = a.attributes[name]!.array as Float32Array,
          q = b.attributes[name]!.array as Float32Array;
        const out = new Float32Array(p.length + q.length);
        out.set(p);
        out.set(q, p.length);
        return { array: out, itemSize: a.attributes[name]!.itemSize, normalized: false };
      };
      return {
        attributes: {
          position: join('position'),
          normal: join('normal'),
          colourIndex: {
            array: Uint16Array.from({ length: 12 }, (_, v) => entries[v < 3 ? 0 : v < 6 ? 1 : 2]!),
            itemSize: 1,
            normalized: false,
          },
        },
        index: null,
      };
    };
    // Seven entries: 0 none, 1-2 the first building's, 3-4 a wall without a ref (unused here),
    // 5-6 the second building's (6 used by a mesh not written).
    const colours = Float32Array.from({ length: 28 }, (_, i) => (i % 4 === 3 ? 1 : (i % 7) / 7));
    const palette = {
      colours,
      owners: [
        { ref: 'osm:way/1', first: 1, count: 2 },
        { first: 3, count: 2 },
        { ref: 'osm:way/2', first: 5, count: 2 },
      ],
    };
    const encoded = encodeTile3d(
      TILE3D_KIND,
      [3, 4],
      origin,
      { detailedBuildings: indexed([1, 2, 5]), buildings: undefined },
      [],
      undefined,
      palette,
    );
    // No table: both owners' refs are the palette's own.
    expect(encoded.meta.palette).toEqual({
      entries: 4,
      owners: 2,
      refs: ['osm:way/1', 'osm:way/2'],
    });
    const tile = decodeTile3d(encoded.bytes);
    const q = (v: number) => Math.round(v * 255);
    expect([...tile.palette!.colours]).toEqual([
      0,
      0,
      0,
      0,
      ...[4, 5, 6, 7, 8, 9, 10, 11, 20, 21, 22, 23].map((i) =>
        i % 4 === 3 ? 255 : q(colours[i]!),
      ),
    ]);
    expect(paletteOf(tile.palette, 'osm:way/1')).toEqual({ first: 1, count: 2 });
    expect(paletteOf(tile.palette, 'osm:way/2')).toEqual({ first: 3, count: 1 });
    expect(paletteOf(tile.palette, 'osm:way/3')).toBeNull();
    // The index takes the colour's place, Uint8 under 256 entries, welded as the colour was.
    const mesh = tile.meshes.detailedBuildings!;
    expect(mesh.attributes.color).toBeUndefined();
    const index = mesh.attributes.colourIndex!;
    expect(index.array).toBeInstanceOf(Uint8Array);
    expect(index.normalized).toBe(false);
    expect([...mesh.index].map((v) => index.array[v])).toEqual([
      1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 3, 3,
    ]);
    // A tile without a palette reads its index as given; Uint32 indices are refused.
    const plain = decodeTile3d(
      encodeTile3d(TILE3D_KIND, [3, 4], origin, { detailedBuildings: indexed([1, 2, 5]) }).bytes,
    );
    expect(plain.palette).toBeUndefined();
    expect(plain.meshes.detailedBuildings!.attributes.colourIndex!.array).toBeInstanceOf(
      Uint16Array,
    );
    const wide = indexed([1, 2, 5]);
    wide.attributes.colourIndex!.array = new Uint32Array(12);
    expect(() => encodeTile3d(TILE3D_KIND, [3, 4], origin, { detailedBuildings: wide })).toThrow(
      /Uint32Array/,
    );
    // With a table, an owner's ref it names is an index into it; the others the palette's own.
    const withIds = encodeTile3d(
      TILE3D_KIND,
      [3, 4],
      origin,
      { detailedBuildings: indexed([1, 2, 5]) },
      [],
      { detailedBuildings: [{ ref: 'osm:way/2', first: 0, count: 4 }] },
      palette,
    );
    expect(withIds.meta.palette).toEqual({ entries: 4, owners: 2, refs: ['osm:way/1'] });
    const back = decodeTile3d(withIds.bytes);
    expect(back.palette!.refs).toEqual(['osm:way/1', 'osm:way/2']);
    expect([...back.palette!.first, ...back.palette!.count]).toEqual([1, 3, 2, 1]);
    expect(back.meshes).toEqual(tile.meshes);
    // An index past the palette is refused.
    expect(() =>
      encodeTile3d(
        TILE3D_KIND,
        [3, 4],
        origin,
        { detailedBuildings: indexed([1, 2, 9]) },
        [],
        undefined,
        palette,
      ),
    ).toThrow(/past/);
  });

  it('TASK-722: stores a colour index as its steps, zigzagged, in byte planes', () => {
    const index = Uint16Array.from([0, 5, 5, 5, 3, 65535, 1, 300, 300]);
    const stored = indexSteps(index);
    // Steps 0, 5, 0, 0, -2, -4 (mod 2^16), 2, 299, 0: zigzagged 0, 10, 0, 0, 3, 7, 4, 598, 0.
    expect([...unplanes(stored, 2)]).toEqual([0, 10, 0, 0, 3, 7, 4, 598, 0]);
    expect([...unindexSteps(stored, 70_000)]).toEqual([...index]);
    expect(unindexSteps(indexSteps([1, 2, 255]), 256)).toBeInstanceOf(Uint8Array);
    expect([...unindexSteps(indexSteps([1, 2, 255]), 256)]).toEqual([1, 2, 255]);
  });

  it('TASK-728: stores a far mesh by steps: positions and middles to the step, the rest exactly', () => {
    const values = Float32Array.from([1.03, 1e5 + 7.51, -3.2, 2.5, 1e5 + 7.49, -3.21]);
    expect([...fromSteps(toSteps(values, 3, 0), 3, 0)]).toEqual([...values]);
    expect([...fromSteps(toSteps(values, 3, 0.25), 3, 0.25)]).toEqual([
      1,
      1e5 + 7.5,
      -3.25,
      2.5,
      1e5 + 7.5,
      -3.25,
    ]);
    const index = Uint16Array.from([0, 1, 2, 2, 1, 3, 0, 4, 3]);
    expect([...unplanes(indexToSteps(index), 4)]).toEqual([0, 0, 0, 2, 4, 0, 8, 0, 4]);
    expect([...indexFromSteps(indexToSteps(index), 5)]).toEqual([...index]);
    expect(indexFromSteps(indexToSteps([0, 1, 2]), 70_000)).toBeInstanceOf(Uint32Array);

    const origin = { x: 1000, z: 2000 };
    const building = quad(1000.04, 2000.01);
    building.attributes.farCentre = {
      array: Float32Array.from(
        { length: 24 },
        (_, i) => [1005.03, 2005.01, -1.3, 1e5 + 112.2][i % 4]!,
      ),
      itemSize: 4,
      normalized: false,
    };
    building.attributes.windowSeed = {
      array: new Float32Array(6).fill(12345678),
      itemSize: 1,
      normalized: false,
    };
    const plain = encodeTile3d(FAR3D_KIND, [0, 0], origin, { farBuildings: building });
    const stepped = encodeTile3d(
      FAR3D_KIND,
      [0, 0],
      origin,
      { farBuildings: building },
      [],
      undefined,
      undefined,
      FAR_STEP_M,
    );
    const a = decodeTile3d(plain.bytes).meshes.farBuildings!,
      b = decodeTile3d(stepped.bytes).meshes.farBuildings!;
    expect(stepped.meta.meshes.farBuildings!.steps).toBe(true);
    expect([...b.index]).toEqual([...a.index]);
    expect(b.index).toBeInstanceOf(Uint16Array);
    const round = (v: number) => Math.round(v / FAR_STEP_M) * FAR_STEP_M;
    expect([...b.attributes.position!.array]).toEqual([...a.attributes.position!.array].map(round));
    expect([...b.attributes.farCentre!.array]).toEqual(
      [...a.attributes.farCentre!.array].map(round),
    );
    for (const name of ['normal', 'color', 'windowSeed'])
      expect([...b.attributes[name]!.array]).toEqual([...a.attributes[name]!.array]);
    expect(b.attributes.normal!.array).toBeInstanceOf(Int8Array);
    // A decoded tile stored again by steps comes back the same.
    const again = encodeTile3d(
      FAR3D_KIND,
      [0, 0],
      origin,
      {
        farBuildings: {
          attributes: {
            ...b.attributes,
            position: {
              array: Float64Array.from(
                b.attributes.position!.array,
                (v, i) => v + (i % 3 === 0 ? 1000 : i % 3 === 2 ? 2000 : 0),
              ),
              itemSize: 3,
              normalized: false,
            },
          },
          index: { array: b.index },
        },
      },
      [],
      undefined,
      undefined,
      FAR_STEP_M,
    );
    expect(again.bytes).toEqual(stepped.bytes);
    // On the world's grid: a vertex comes back the same from a tile whose corner is on no grid of
    // the step (two tiles' shared edge stays closed).
    const odd = { x: 1000.3, z: 1999.71 };
    const c = decodeTile3d(
      encodeTile3d(
        FAR3D_KIND,
        [0, 0],
        odd,
        { farBuildings: building },
        [],
        undefined,
        undefined,
        FAR_STEP_M,
      ).bytes,
    ).meshes.farBuildings!;
    const world = (m: typeof b, o: { x: number; z: number }) =>
      [...m.attributes.position!.array].map(
        (v, i) => v + (i % 3 === 0 ? o.x : i % 3 === 2 ? o.z : 0),
      );
    world(c, odd).forEach((v, i) => expect(v).toBeCloseTo(world(b, origin)[i]!, 3));
  });

  it('TASK-731: stores Int8 normals octahedral, within 0.73 degrees, zero ones zero', () => {
    // Every Int8 normal on a lattice through the sphere, and a zero one.
    const given: number[] = [0, 0, 0];
    for (let x = -127; x <= 127; x += 6)
      for (let y = -127; y <= 127; y += 6)
        for (const sign of [1, -1]) {
          const z2 = 127 ** 2 - x * x - y * y;
          if (z2 >= 0) given.push(x, y, sign * Math.round(Math.sqrt(z2)));
        }
    const normals = Int8Array.from(given);
    const pairs = toOct(normals);
    expect(pairs.length).toBe((normals.length / 3) * 2);
    const back = fromOctArray(pairs);
    expect([...back.subarray(0, 3)]).toEqual([0, 0, 0]);
    let worst = 0;
    for (let i = 3; i < normals.length; i += 3) {
      const a = [...normals.subarray(i, i + 3)],
        b = [...back.subarray(i, i + 3)];
      const cos =
        (a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!) / (Math.hypot(...a) * Math.hypot(...b));
      worst = Math.max(worst, (Math.acos(Math.min(1, cos)) * 180) / Math.PI);
    }
    expect(worst).toBeLessThan(0.75);
    // Stored again, a decoded normal comes back the same (a tile stored again does not drift).
    expect([...fromOctArray(toOct(back))]).toEqual([...back]);
  });
});
