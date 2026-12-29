// Prototype (not for main): the stored forms that Task 4C weighs (dev/globe/linked.ts, and
// pack-size.ts) give a mesh back within the error they state, triangle by triangle, and the same bytes
// for the same mesh.
import { createHash } from 'node:crypto';
import {
  BufferAttribute,
  BufferGeometry,
  InstancedMesh,
  Mesh,
  MeshLambertMaterial,
  type Object3D,
} from 'three';
import { describe, expect, it } from 'vitest';
import {
  chained,
  fromLinked,
  fromOct,
  fromPlanes,
  linkable,
  linked,
  planes,
  toOct,
  type DrawnMesh,
  type Fineness,
  type LinkOptions,
  type PlainMesh,
  type Stored,
} from '../../dev/globe/linked';
import { columns, fromColumns, type ColumnOptions } from '../../dev/globe/pack-size';
import { Packer } from '../../dev/globe/pack';
import { createRandom } from '../../src/geo/random';

const sideM = 1637;
const fine: Fineness = { sideM, tileBits: 21, heightStep: 1 / 1024 };
const coarse: Fineness = { sideM, tileBits: 20, heightStep: 1 / 512 };
const half = sideM / 2;

type Point = [number, number, number];
const less = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Point, b: Point): Point => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Point): Point => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};
const normalOf = ([a, b, c]: Point[]) => unit(cross(less(b!, a!), less(c!, a!)));

/** A hilly strip of ground: an index, smooth normals, colours of a few kinds, a line along the edge of
 * the tile, two corners in one place here and there. */
function ground(seed: number): PlainMesh {
  const random = createRandom(seed);
  const across = 24,
    position: number[] = [],
    normal: number[] = [],
    color: number[] = [],
    kind: number[] = [],
    uv: number[] = [],
    index: number[] = [];
  const height = (x: number, z: number) => 260 + 9 * Math.sin(x / 40) + 5 * Math.cos(z / 25);
  for (let j = 0; j <= across; j++)
    for (let i = 0; i <= across; i++) {
      const x = half - i * 13.7 - (i ? random.next() : 0),
        z = -half + j * 11.1 + (j ? random.next() : 0);
      position.push(x, height(x, z), z);
      normal.push(...unit([-(9 / 40) * Math.cos(x / 40), 1, (5 / 25) * Math.sin(z / 25)]));
      const shade = (i + j) % 5;
      color.push(shade / 7, 0.25, 1 / 3);
      kind.push(shade % 2);
      uv.push(x * 0.390625, z * 0.390625);
    }
  for (let j = 0; j < across; j++)
    for (let i = 0; i < across; i++) {
      const a = j * (across + 1) + i,
        b = a + 1,
        c = a + across + 1,
        d = c + 1;
      index.push(a, b, c, b, d, c);
      if (i % 7 === 3) index.push(a, a, d);
    }
  return {
    attributes: {
      position: { array: new Float32Array(position), itemSize: 3 },
      normal: { array: new Float32Array(normal), itemSize: 3 },
      uv: { array: new Float32Array(uv), itemSize: 2 },
      color: { array: new Float32Array(color), itemSize: 3 },
      kind: { array: new Float32Array(kind), itemSize: 1 },
    },
    index: new Uint32Array(index),
  };
}

/** Kerbs without an index: walls and tops with a normal for each face, some triangles in mirror. */
function soup(seed: number, bare = false): PlainMesh {
  const random = createRandom(seed);
  const position: number[] = [],
    normal: number[] = [];
  for (let i = 0; i < 300; i++) {
    const [x, z] = [random.next() * sideM - half, random.next() * sideM - half];
    const angle = random.next() * 7,
      y = 400 * random.next() - 100;
    let last: [Point, Point] | undefined;
    for (let k = 0; k < 6; k++) {
      const turn = angle + k * 0.2;
      const low: Point = [x + 3 * k * Math.cos(turn), y + k * 0.1, z + 3 * k * Math.sin(turn)];
      const high: Point = [low[0], low[1] + 0.14, low[2]];
      if (last)
        for (const triangle of [
          [last[0], low, high],
          [last[0], high, last[1]],
        ] as Point[][]) {
          if (i % 9 === 0) triangle.reverse();
          position.push(...triangle.flat());
          for (let n = 0; n < 3; n++) normal.push(...normalOf(triangle));
        }
      last = [low, high];
    }
  }
  return {
    attributes: {
      position: { array: new Float32Array(position), itemSize: 3 },
      ...(!bare && { normal: { array: new Float32Array(normal), itemSize: 3 } }),
    },
  };
}
const meshes = { ground: ground(3), soup: soup(5), 'soup without normals': soup(7, true) };

interface Corner {
  at: Point;
  normal?: Point;
  uv?: number[];
  rest: number[];
}
/** A mesh's triangles, corner by corner. */
function triangles(
  position: Float32Array,
  index: ArrayLike<number> | undefined,
  normal: { array: ArrayLike<number>; size: number } | undefined,
  uv: ArrayLike<number> | undefined,
  rest: { array: ArrayLike<number>; size: number }[],
) {
  const list = index ?? Array.from({ length: position.length / 3 }, (_, i) => i);
  const slice = (array: ArrayLike<number>, v: number, size: number, take = size) =>
    Array.from({ length: take }, (_, k) => array[v * size + k]!);
  const corner = (v: number): Corner => ({
    at: slice(position, v, 3) as Point,
    ...(normal && { normal: unit(slice(normal.array, v, normal.size, 3) as Point) }),
    ...(uv && { uv: slice(uv, v, 2) }),
    rest: rest.flatMap(({ array, size }) => slice(array, v, size)),
  });
  return Array.from({ length: list.length / 3 }, (_, t) => [
    corner(list[t * 3]!),
    corner(list[t * 3 + 1]!),
    corner(list[t * 3 + 2]!),
  ]);
}
const trianglesOf = (mesh: PlainMesh) => {
  const { position, normal, uv, ...rest } = mesh.attributes;
  return triangles(
    position!.array,
    mesh.index,
    normal && { array: normal.array, size: 3 },
    uv?.array,
    Object.values(rest).map(({ array, itemSize }) => ({ array, size: itemSize })),
  );
};
const drawnOf = (drawn: DrawnMesh, mesh: PlainMesh) =>
  triangles(
    drawn.position,
    drawn.index,
    drawn.normal && { array: drawn.normal, size: drawn.normal instanceof Int16Array ? 4 : 3 },
    drawn.uv,
    Object.entries(drawn.rest).map(([name, array]) => ({
      array,
      size: mesh.attributes[name]!.itemSize,
    })),
  );

/** Each triangle of a mesh has one of its own among those drawn, wound the same way, with its corners
 * within a step and its normals within `turnDeg`; nothing else is drawn. */
function expectSame(
  mesh: PlainMesh,
  drawn: DrawnMesh,
  { sideM, tileBits, heightStep }: Fineness,
  turnDeg: number,
) {
  const across = sideM / 2 ** tileBits;
  const place = ({ at }: Corner) =>
    [at[0] / across, at[1] / heightStep, at[2] / across].map((v) => Math.round(v)).join();
  /** A triangle by its corners, from the lowest name on. */
  const from = (triangle: Corner[]) => {
    const names = triangle.map(place);
    const first = names.indexOf([...names].sort()[0]!);
    const turned = [0, 1, 2].map((k) => triangle[(first + k) % 3]!);
    return { name: turned.map(place).join(' '), triangle: turned };
  };
  const wanted = trianglesOf(mesh).filter((t) => new Set(t.map(place)).size === 3);
  const found = new Map<string, Corner[][]>();
  const list = drawnOf(drawn, mesh).filter((t) => new Set(t.map(place)).size === 3);
  for (const triangle of list) {
    const { name, triangle: turned } = from(triangle);
    found.set(name, [...(found.get(name) ?? []), turned]);
  }
  expect(list).toHaveLength(wanted.length);
  let off = 0,
    up = 0,
    turn = 0,
    uvOff = 0;
  for (const triangle of wanted) {
    const { name, triangle: turned } = from(triangle);
    const match = found.get(name)?.pop();
    if (!match) throw new Error(`no triangle at ${name}`);
    turned.forEach((corner, k) => {
      const other = match[k]!;
      off = Math.max(
        off,
        Math.abs(corner.at[0] - other.at[0]),
        Math.abs(corner.at[2] - other.at[2]),
      );
      up = Math.max(up, Math.abs(corner.at[1] - other.at[1]));
      if (corner.normal) {
        // By the chord: an arc cosine is blunt where two directions are nearly one.
        const chord = Math.hypot(...less(corner.normal, other.normal!));
        turn = Math.max(turn, (2 * Math.asin(chord / 2) * 180) / Math.PI);
      } else expect(other.normal).toBeUndefined();
      corner.uv?.forEach((v, i) => (uvOff = Math.max(uvOff, Math.abs(v - other.uv![i]!))));
      expect(other.rest).toEqual(corner.rest);
    });
  }
  // Half a step, and what 32 bits do not hold.
  expect(off).toBeLessThanOrEqual(across / 2 + 1e-4);
  expect(up).toBeLessThanOrEqual(heightStep / 2 + 3e-5);
  expect(turn).toBeLessThanOrEqual(turnDeg);
  expect(uvOff).toBeLessThanOrEqual((across + 2e-4) * 0.390625);
}

const digest = ({ head, streams }: Stored<unknown>) => {
  const hash = createHash('sha256').update(JSON.stringify(head));
  for (const stream of streams) hash.update(stream);
  return hash.digest('hex');
};
/** As it would come from a file. */
const carried = <T>({ head, streams }: Stored<T>): Stored<T> => ({
  head: JSON.parse(JSON.stringify(head)) as T,
  streams: streams.map((stream) => stream.slice()),
});

describe('the parts', () => {
  it('gives whole numbers back in as few bytes as the largest needs', () => {
    for (const [largest, width] of [
      [0, 0],
      [255, 1],
      [256, 2],
      [70000, 3],
      [2 ** 32 - 1, 4],
    ] as const) {
      const values = Uint32Array.from([0, largest, largest >>> 1, 0]);
      const stored = planes(values);
      expect(stored).toHaveLength(1 + 4 * width);
      expect(fromPlanes(stored, 4)).toEqual(values);
    }
    expect(() => fromPlanes(planes(new Uint32Array([1, 2])), 3)).toThrow();
  });

  it('keeps a direction within the step of its bits, and straight up as it is', () => {
    const random = createRandom(11);
    const oct = new Int32Array(2);
    for (const [bits, most] of [
      [8, 0.96],
      [10, 0.24],
      [12, 0.06],
    ] as const) {
      let turn = 0;
      for (let i = 0; i < 20000; i++) {
        const n = unit([random.next() - 0.5, random.next() - 0.5, random.next() - 0.5]);
        toOct(...n, bits, oct, 0);
        const back: number[] = [];
        fromOct(oct[0]!, oct[1]!, bits, back, 0);
        turn = Math.max(turn, 2 * Math.asin(Math.hypot(...less(n, unit(back as Point))) / 2));
      }
      expect((turn * 180) / Math.PI).toBeLessThan(most);
      toOct(0, 1, 0, bits, oct, 0);
      expect([...oct]).toEqual([0, 0]);
    }
  });

  it('puts triangles in an order in which each hangs on one before, and loses none', () => {
    const { index } = meshes.ground;
    const corners = new Uint32Array(index!).filter((_, i, all) => {
      const t = i - (i % 3);
      return all[t] !== all[t + 1];
    });
    // Shuffled, by a fixed rule.
    const mixed = new Uint32Array(corners.length);
    const count = corners.length / 3;
    for (let t = 0; t < count; t++)
      mixed.set(corners.subarray(t * 3, t * 3 + 3), ((t * 7) % count) * 3);
    const out = chained(mixed, 625);
    const names = (list: Uint32Array) =>
      Array.from({ length: count }, (_, t) => list.subarray(t * 3, t * 3 + 3).join()).sort();
    expect(names(out)).toEqual(names(corners));
    const edges = new Set<string>();
    let loose = 0;
    for (let t = 0; t < count; t++) {
      const [a, b, c] = out.subarray(t * 3, t * 3 + 3) as unknown as Point;
      const own = [`${a} ${b}`, `${b} ${c}`, `${c} ${a}`];
      if (!own.some((edge) => edges.has(edge))) loose++;
      for (const edge of [`${b} ${a}`, `${c} ${b}`, `${a} ${c}`]) edges.add(edge);
    }
    expect(loose).toBeLessThan(count / 50);
  });
});

describe('the form of cache.ts, with changes', () => {
  const variants: Record<string, Partial<ColumnOptions>> = {
    'as it is': {},
    'shared vertices': { shared: true },
    'shared vertices, in order': { shared: true, ordered: true },
    'normals in two bytes': { octBits: 8 },
    'numbers of rows': { rows: true },
    'uv from the place': { flatUv: true },
    '16 bits in squares': { squares: 32 },
    'coarser steps': { fine: coarse },
    'all together': {
      fine: coarse,
      shared: true,
      ordered: true,
      octBits: 8,
      rows: true,
      flatUv: true,
      squares: 16,
    },
  };
  for (const [name, options] of Object.entries(variants))
    for (const [kind, mesh] of Object.entries(meshes))
      it(`${name}: ${kind}`, () => {
        const full = { fine, ...options };
        const stored = columns(mesh, full);
        expectSame(mesh, fromColumns(carried(stored)), full.fine, options.octBits ? 0.96 : 0.02);
        expect(digest(columns(mesh, full))).toBe(digest(stored));
      });

  it('reads a table that has rows no triangle needs', () => {
    const position = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 5, 0, 5]);
    const mesh: PlainMesh = {
      attributes: {
        position: { array: position, itemSize: 3 },
        kind: { array: new Float32Array([1, 1, 2, 3]), itemSize: 1 },
      },
      index: new Uint16Array([0, 1, 2]),
    };
    const drawn = fromColumns(columns(mesh, { fine, shared: true, rows: true }));
    expect([...drawn.rest.kind!]).toEqual([1, 1, 2]);
  });

  it('shares vertices', () => {
    const drawn = fromColumns(columns(meshes.soup, { fine, shared: true }));
    // Four corners a face, of the six it came with.
    expect(drawn.position.length).toBeLessThanOrEqual(
      (meshes.soup.attributes.position!.array.length * 2) / 3,
    );
  });
});

describe('the form proposed', () => {
  const variants: Record<string, LinkOptions> = {
    'fine steps': { fine, octBits: 10, bendDeg: 0.5 },
    'coarser steps': { fine: coarse, octBits: 10, bendDeg: 0.5 },
    'every normal stored': { fine, octBits: 12, bendDeg: 0 },
    'triangles as they came': { fine, octBits: 10, bendDeg: 0.5, asTheyCame: true },
  };
  for (const [name, options] of Object.entries(variants))
    for (const [kind, mesh] of Object.entries(meshes))
      it(`${name}: ${kind}`, () => {
        const stored = linked(mesh, options)!;
        const drawn = fromLinked(carried(stored));
        // Half a degree, or what the bits round away.
        expectSame(mesh, drawn, options.fine, options.bendDeg || 0.06);
        expect(digest(linked(mesh, options)!)).toBe(digest(stored));
      });

  it('decodes a place on the edge alike from both sides', () => {
    const west = ground(3),
      east = ground(3);
    // The same line, seen by the tile beyond: its other edge.
    const { array } = east.attributes.position!;
    for (let i = 0; i < array.length; i += 3) array[i]! -= 2 * half;
    const line = (mesh: PlainMesh, x: number) => {
      const { position } = fromLinked(linked(mesh, variants['coarser steps']!)!);
      const found: string[] = [];
      for (let i = 0; i < position.length; i += 3)
        if (position[i] === Math.fround(x)) found.push(`${position[i + 1]} ${position[i + 2]}`);
      return [...new Set(found)].sort();
    };
    expect(line(west, half)).toHaveLength(25);
    expect(line(east, -half)).toEqual(line(west, half));
  });

  it('throws where a stream is cut short', () => {
    const { head, streams } = linked(meshes.ground, variants['fine steps']!)!;
    for (let i = 0; i < streams.length; i++) {
      if (streams[i]!.length < 2) continue;
      const cut = streams.map((stream, k) => (k === i ? stream.slice(0, -1) : stream));
      expect(() => fromLinked({ head, streams: cut }), `stream ${i}`).toThrow();
    }
  });

  it('gives back no mesh that points outside itself, whatever byte is another', () => {
    const { head, streams } = linked(meshes.ground, variants['fine steps']!)!;
    const random = createRandom(17);
    const below = (n: number) => Math.floor(random.next() * n);
    let threw = 0;
    for (let i = 0; i < 3000; i++) {
      const other = streams.map((stream) => stream.slice());
      const stream = other[below(other.length)]!;
      if (!stream.length) continue;
      stream[below(stream.length)]! ^= 1 + below(255);
      let drawn: DrawnMesh;
      try {
        drawn = fromLinked({ head, streams: other });
      } catch {
        threw++;
        continue;
      }
      const count = drawn.position.length / 3;
      expect(drawn.index!.every((v) => v < count)).toBe(true);
    }
    expect(threw).toBeGreaterThan(0);
  });

  it('reads no more than the streams can tell, whatever the head says', () => {
    const { head, streams } = linked(meshes.ground, variants['fine steps']!)!;
    for (const [name, value] of Object.entries(head)) {
      if (typeof value !== 'number' || name === 'uvM' || name === 'octBits') continue;
      for (const wrong of [4e9, -1, 1.5, NaN, value + 1])
        expect(
          () => fromLinked({ head: { ...head, [name]: wrong }, streams }),
          `${name} ${wrong}`,
        ).toThrow(/told|missing|length/);
    }
    for (const wrong of ['rows', 'told'] as const)
      expect(() =>
        fromLinked({ head: { ...head, table: { ...head.table!, [wrong]: 4e9 } }, streams }),
      ).toThrow(/told|missing|length/);
    expect(() => fromLinked({ head, streams: [...streams, new Uint8Array(1)] })).toThrow();
    // Without normals and a table nothing but the head says how many vertices there are.
    const plain = linked(meshes['soup without normals'], variants['fine steps']!)!;
    expect(plain.head.table).toBeUndefined();
    expect(plain.head.vertices).toBe(plain.head.points);
    for (const wrong of [5, plain.head.points - 1, plain.head.points + 1])
      expect(() =>
        fromLinked({ head: { ...plain.head, vertices: wrong }, streams: plain.streams }),
      ).toThrow(/told|missing/);
  });

  it('leaves a mesh to the form of cache.ts where a place is none, or beyond all steps', () => {
    for (const place of [NaN, Infinity, -Infinity, 1e9]) {
      const mesh = soup(5);
      mesh.attributes.position!.array[4] = place;
      expect(linked(mesh, variants['fine steps']!), String(place)).toBeUndefined();
    }
  });

  it('takes an empty mesh', () => {
    const none = { attributes: { position: { array: new Float32Array(0), itemSize: 3 } } };
    expect(fromLinked(linked(none, variants['fine steps']!)!).position).toHaveLength(0);
  });
});

/** The first `kind` of each triangle drawn, in the order drawn, of those at `at`. */
const kindsAt = (drawn: DrawnMesh, at: (x: number, z: number) => boolean) => {
  const kinds: number[] = [];
  for (let i = 0; i < drawn.index!.length; i += 3) {
    const corners = [0, 1, 2].map((k) => drawn.index![i + k]!);
    const [x, z] = [0, 2].map(
      (c) => corners.reduce((sum, v) => sum + drawn.position[v * 3 + c]!, 0) / 3,
    );
    if (at(x!, z!)) kinds.push(drawn.rest.kind![corners[0]!]!);
  }
  return kinds;
};

// The ground draws one triangle twice with two looks, and the depth test lets the later one win.
describe('triangles in one place', () => {
  const options: LinkOptions = { fine, octBits: 10, bendDeg: 0.5 };
  /** A strip of triangles, and over it coats of the same triangles, told from other corners on and
   * each coat in an order of its own. A triangle's `kind` is its coat's number. */
  const coated = (coats: number, seed: number): PlainMesh => {
    const random = createRandom(seed);
    const strip = Array.from({ length: 40 }, (_, t): Point[] => {
      const at = (i: number): Point => [i * 2, 10, i % 2 ? 3 : 0];
      return t % 2 ? [at(t + 1), at(t), at(t + 2)] : [at(t), at(t + 1), at(t + 2)];
    });
    const position: number[] = [],
      kind: number[] = [];
    for (let coat = 0; coat < coats; coat++) {
      const left = [...strip];
      while (left.length) {
        const [triangle] = left.splice(Math.floor(random.next() * left.length), 1);
        const first = Math.floor(random.next() * 3);
        for (let k = 0; k < 3; k++) {
          position.push(...triangle![(first + k) % 3]!);
          kind.push(coat);
        }
      }
    }
    return {
      attributes: {
        position: { array: new Float32Array(position), itemSize: 3 },
        kind: { array: new Float32Array(kind), itemSize: 1 },
      },
    };
  };

  it('stay in the order they came', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const drawn = fromLinked(linked(coated(3, seed), options)!);
      expect(drawn.index).toHaveLength(3 * 40 * 3);
      for (let t = 0; t < 40; t++)
        expect(kindsAt(drawn, (x) => Math.abs(x - (t + 1) * 2) < 0.01)).toEqual([0, 1, 2]);
    }
  });

  it('stay so where only the steps bring them into one place', () => {
    const mesh = coated(2, 4);
    const { array } = mesh.attributes.position!;
    // The upper coat less than half a step below the lower.
    for (let i = array.length / 2; i < array.length; i += 3) array[i + 1]! -= 0.0004;
    const drawn = fromLinked(linked(mesh, options)!);
    for (let t = 0; t < 40; t++)
      expect(kindsAt(drawn, (x) => Math.abs(x - (t + 1) * 2) < 0.01)).toEqual([0, 1]);
  });

  // Triangles that overlap and are not the same three corners, wound alike, may change their order:
  // only `asTheyCame` keeps it.
  it('all stay in their order with `asTheyCame`, those that overlap in part too', () => {
    const position: number[] = [],
      kind: number[] = [];
    for (let i = 0; i < 60; i++) {
      const x = (i * 7) % 20;
      position.push(x, 10, 0, x, 10, 5, x + 6, 10, 0);
      kind.push(i, i, i);
    }
    const mesh = {
      attributes: {
        position: { array: new Float32Array(position), itemSize: 3 },
        kind: { array: new Float32Array(kind), itemSize: 1 },
      },
    };
    const drawn = fromLinked(linked(mesh, { ...options, asTheyCame: true })!);
    expect(kindsAt(drawn, () => true)).toEqual(Array.from({ length: 60 }, (_, i) => i));
  });
});

describe('which meshes of a layer take the form', () => {
  const geometry = () => {
    const { attributes, index } = meshes.ground;
    const made = new BufferGeometry();
    for (const [name, { array, itemSize }] of Object.entries(attributes))
      made.setAttribute(name, new BufferAttribute(array.slice(), itemSize));
    return made.setIndex(new BufferAttribute(index!.slice(), 1));
  };
  const material = () => new MeshLambertMaterial();
  const layerOf = (...objects: Object3D[]) => {
    const packer = new Packer();
    for (const object of objects) packer.add('ground', object);
    return packer.layer;
  };
  const taken = (...objects: Object3D[]) => {
    const layer = layerOf(...objects);
    expect(layer.objects).toHaveLength(objects.length);
    return layer.objects.map((_, i) => linkable(layer, i));
  };

  it('takes a plain one, with all it carries', () => {
    expect(taken(new Mesh(geometry(), material()))).toEqual([meshes.ground]);
  });

  it('takes none whose ranges of vertices say what it was made from', () => {
    const mesh = new Mesh(geometry(), material());
    mesh.userData.sources = [{ ref: 'building 1', start: 0, count: 300 }];
    const layer = layerOf(mesh);
    expect(layer.objects[0]!.ids?.unit).toBe('vertex');
    expect(linkable(layer, 0)).toBeUndefined();
  });

  it('takes none that something else says about by number, or places otherwise', () => {
    const grouped = geometry();
    grouped.addGroup(0, 300, 0);
    const moved = new Mesh(geometry(), material());
    moved.position.x = 5;
    const bytes = geometry();
    bytes.setAttribute('kind', new BufferAttribute(new Uint8Array(625), 1, true));
    const glass = new MeshLambertMaterial({ transparent: true });
    const unsorted = new MeshLambertMaterial({ depthWrite: false });
    const shared = geometry();
    expect(
      taken(
        new Mesh(grouped, material()),
        moved,
        new Mesh(bytes, material()),
        new Mesh(geometry(), glass),
        new Mesh(geometry(), unsorted),
        new InstancedMesh(geometry(), material(), 2),
        new Mesh(shared, material()),
        new Mesh(shared, material()),
      ),
    ).toEqual(Array.from({ length: 8 }, () => undefined));
  });
});
