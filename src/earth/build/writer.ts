import type { TileMesh } from '../contract';

/** A list of numbers that grows; `cut` gives what it holds in an array of just that size, which can
 * be handed from a worker to the page. */
class Grown<T extends Float32Array | Uint32Array | Uint8Array> {
  size = 0;
  constructor(public array: T) {}
  room(more: number) {
    if (this.size + more <= this.array.length) return;
    const next = new (this.array.constructor as new (n: number) => T)(
      Math.max(this.size + more, this.array.length * 2),
    );
    next.set(this.array.subarray(0, this.size));
    this.array = next;
  }
  cut() {
    return this.array.slice(0, this.size) as T;
  }
}

/** The hash of each building drawn so far (`TileBuilt.drawn`). */
export class Hashes {
  constructor(readonly of: Uint32Array) {}
  mix(owner: number, word: number) {
    let h = Math.imul(this.of[owner]! ^ word, 0x9e3779b1);
    h ^= h >>> 15;
    this.of[owner] = h;
  }
}

/** How many of the last vertices a new one is compared with. A wall's two triangles and a roof's
 * neighbouring ones share corners within it. */
const REACH = 10;
/** Normals no farther apart are one: the triangles of a flat roof each reckon theirs from their own
 * corners, and differ by rounding. */
const SAME = 1e-3;

/** Further numbers a vertex, by the attribute's name; `share`: from 0 to 1, kept in a byte. */
export type AttributeSizes = Record<string, { itemSize: number; share?: true }>;
/** What the facades' shader reads at a vertex beside its place, normal and colour: the numbers of
 * context.ts `windowInfo`, with the walls' style under a name of its own (there it stands in `uv`).
 * `materials.ts` declares the same. */
export const facadeAttributes = {
  windowInfo: { itemSize: 3 },
  windowSeed: { itemSize: 1 },
  facade: { itemSize: 4 },
  wallStyle: { itemSize: 2 },
} as const;
/** What the light level's walls carry for theirs (windows.ts `Grid`): how many bays along and how
 * many storeys up a vertex is; the windows' colour and share of a bay; the street storey's colour,
 * and whether the first storey has it too; the sill, the head and the number of storeys. */
export const gridAttributes = {
  windowAt: { itemSize: 2 },
  windowGlass: { itemSize: 4, share: true },
  windowStreet: { itemSize: 4, share: true },
  windowRows: { itemSize: 4, share: true },
} as const;

/** One mesh as it is written: triangles, each of one building, vertices shared where they are the
 * same. What is written is mixed into the building's hash. */
export class MeshWriter {
  private readonly positions = new Grown(new Float32Array(1 << 14));
  private readonly normals = new Grown(new Float32Array(1 << 14));
  private readonly colours = new Grown(new Uint8Array(1 << 14));
  private readonly index = new Grown(new Uint32Array(1 << 14));
  private readonly owners = new Grown(new Uint32Array(1 << 12));
  /** The first vertex of the building being written. */
  private first = 0;
  private owner = -1;
  /** The vertex as 32-bit floats, and their bits. */
  private readonly v = new Float32Array(6);
  private readonly bits = new Uint32Array(this.v.buffer);
  /** The further numbers of the vertex that `corner` writes next, one attribute after the other, and
   * those of all vertices written. */
  readonly next: Float32Array;
  private readonly nextBits: Uint32Array;
  private readonly extras = new Grown(new Float32Array(1));

  constructor(
    readonly material: string,
    private readonly hashes: Hashes,
    private readonly salt: number,
    private readonly sizes: AttributeSizes = {},
  ) {
    this.next = new Float32Array(Object.values(sizes).reduce((n, { itemSize }) => n + itemSize, 0));
    this.nextBits = new Uint32Array(this.next.buffer);
  }

  /** What follows is of this building. */
  of(owner: number) {
    if (owner === this.owner) return;
    this.owner = owner;
    this.first = this.positions.size / 3;
  }

  /** A corner of the next triangle: place, normal and colour (`0xrrggbb`, sRGB). */
  corner(x: number, y: number, z: number, nx: number, ny: number, nz: number, colour: number) {
    const { v, bits, positions, normals, colours } = this;
    v[0] = x;
    v[1] = y;
    v[2] = z;
    v[3] = nx;
    v[4] = ny;
    v[5] = nz;
    const count = positions.size / 3;
    const p = positions.array,
      n = normals.array,
      c = colours.array;
    const red = colour >> 16,
      green = (colour >> 8) & 255,
      blue = colour & 255;
    for (let i = count - 1, end = Math.max(this.first, count - REACH); i >= end; i--) {
      const at = i * 3;
      if (
        p[at] === v[0] &&
        p[at + 1] === v[1] &&
        p[at + 2] === v[2] &&
        Math.abs(n[at]! - v[3]!) < SAME &&
        Math.abs(n[at + 1]! - v[4]!) < SAME &&
        Math.abs(n[at + 2]! - v[5]!) < SAME &&
        c[at] === red &&
        c[at + 1] === green &&
        c[at + 2] === blue &&
        this.sameExtras(i)
      ) {
        this.point(i);
        return;
      }
    }
    positions.room(3);
    normals.room(3);
    colours.room(3);
    positions.array.set(v.subarray(0, 3), positions.size);
    normals.array.set(v.subarray(3), normals.size);
    const at = colours.size;
    colours.array[at] = red;
    colours.array[at + 1] = green;
    colours.array[at + 2] = blue;
    positions.size += 3;
    normals.size += 3;
    colours.size += 3;
    for (const word of bits) this.hashes.mix(this.owner, word);
    this.hashes.mix(this.owner, colour);
    this.extras.room(this.next.length);
    this.extras.array.set(this.next, this.extras.size);
    this.extras.size += this.next.length;
    for (const word of this.nextBits) this.hashes.mix(this.owner, word);
    this.point(count);
  }

  private sameExtras(vertex: number) {
    const { next } = this,
      { array } = this.extras;
    for (let k = 0, at = vertex * next.length; k < next.length; k++)
      if (array[at + k] !== next[k]) return false;
    return true;
  }

  private point(vertex: number) {
    const { index, owners } = this;
    index.room(1);
    index.array[index.size++] = vertex;
    this.hashes.mix(this.owner, vertex - this.first + this.salt);
    if (index.size % 3 === 0) {
      owners.room(1);
      owners.array[owners.size++] = this.owner;
    }
  }

  /** A whole body in one colour, its corners as they are: `made` is what it was made from, which
   * stands for it in the hash. */
  solid(
    corners: Float32Array,
    facing: Float32Array,
    triangles: readonly number[],
    colour: number,
    made: Float32Array,
  ) {
    const { positions, normals, colours, index, owners } = this;
    const count = positions.size / 3;
    positions.room(corners.length);
    normals.room(corners.length);
    colours.room(corners.length);
    index.room(triangles.length);
    owners.room(triangles.length / 3);
    positions.array.set(corners, positions.size);
    normals.array.set(facing, normals.size);
    for (let i = colours.size; i < colours.size + corners.length; i += 3) {
      colours.array[i] = colour >> 16;
      colours.array[i + 1] = (colour >> 8) & 255;
      colours.array[i + 2] = colour & 255;
    }
    positions.size += corners.length;
    normals.size += corners.length;
    colours.size += corners.length;
    for (const corner of triangles) index.array[index.size++] = count + corner;
    owners.array.fill(this.owner, owners.size, (owners.size += triangles.length / 3));
    for (const word of new Uint32Array(made.buffer, made.byteOffset, made.length))
      this.hashes.mix(this.owner, word);
    this.hashes.mix(this.owner, colour + this.salt);
  }

  private attributes() {
    const { array, size } = this.extras,
      stride = this.next.length,
      count = size / stride;
    let from = 0;
    return Object.fromEntries(
      Object.entries(this.sizes).map(([name, { itemSize, share }]) => {
        const own = new (share ? Uint8Array : Float32Array)(count * itemSize);
        const scale = share ? 255 : 1;
        for (let i = 0; i < count; i++)
          for (let k = 0; k < itemSize; k++) {
            const value = array[i * stride + from + k]! * scale;
            own[i * itemSize + k] = share ? Math.round(value) : value;
          }
        from += itemSize;
        return [name, { array: own, itemSize, ...(share && { normalized: true }) }];
      }),
    );
  }

  /** The mesh, or undefined where nothing was written. */
  mesh(): TileMesh | undefined {
    if (!this.index.size) return undefined;
    return {
      material: this.material,
      positions: this.positions.cut(),
      normals: this.normals.cut(),
      colours: this.colours.cut(),
      index: this.index.cut(),
      owner: this.owners.cut(),
      ...(this.next.length && { attributes: this.attributes() }),
    };
  }
}
