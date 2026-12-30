// Prototype (not for main): the files of a street pack (street-pack.ts) as bytes, and back. The baker
// writes them, and the page reads them with the same module. No DOM and nothing of node.
//
// A layer's file:
//   'PACK' (4 bytes), the version `packForm.linked` (4), the bytes of the rest (4) and of the list (4);
//   the rest: the layer's parts as cache.ts `packTile` makes them, gzipped, with all their objects in
//     order, but without the shapes of those that are linked;
//   gzipped together, the list and the streams of the linked meshes (linked.ts), one after the other. The
//     list is JSON: for each mesh, in the order of parts and objects, which shape it is, its head, and how
//     long its streams are.
// The summary's file is near-summary.ts `summaryBytes`, gzipped.
//
// The reader takes the bytes for a stranger's, also where they agree with a manifest: whatever they say of
// themselves is held against what there is, and against `ROOM`, before room is made for it.
import type { BakedLayer } from './bake';
import { inflated, packTile, unpackTile } from './cache';
import type { KeptPart } from './job-detail';
import { fromLinked, linkable, linked, type Bytes, type LinkHead } from './linked';
import { readSummary, summaryBytes, type Summary } from './near-summary';
import { tileFrame, type TileId } from './overture';
import type { BufferRef, PackedAttribute, PackedGeometry, PackedLayer } from './pack';
import type { FileCheck } from './pack-source';
import { packForm } from './street-pack';
import { TooLarge } from './too-large';

const MAGIC = 0x4b434150;
const HEAD = 16;

const MB = 2 ** 20;
/** The most bytes that a file may come to, and how much more that is than the largest of the packs that were
 * baked, central Tokyo among them. The baker reads what it writes: for a tile that needs more, in a denser
 * city, it writes no pack and says which limit was met ("a mesh larger than there is room for", "a gzip of
 * ... bytes, of ... at most"). The page then builds the tile itself. */
export const ROOM = {
  /** The rest, inflated: 40 times. */
  rest: 4 * MB,
  /** The text in it: 60 times. */
  text: MB,
  /** The list of the linked meshes: 300 times. */
  list: MB,
  /** The list and the streams, inflated: 3.8 times. */
  linked: 128 * MB,
  /** All arrays of a layer as they are drawn, and what it takes to read the last of them: 2.6 times what the
   * streets of Shinjuku need, which is some 200 MB. */
  drawn: 512 * MB,
  /** A summary, inflated: 4.6 times that of Shinjuku. See `roomFor` too. */
  summary: 64 * MB,
};

/** Of a normal's two numbers the bits, and how far one may turn to be one that the triangles foretell. */
const lightOf = { octBits: 10, bendDeg: 0.5 };

/** A linked mesh, by the part it is in and the number of its shape there. */
interface Linked {
  part: number;
  geometry: number;
  head: LinkHead;
  sizes: number[];
}

/** The tenth byte of a gzip names the system it was made on: 255 is none that is known, so that two systems
 * do not give two files for that alone. */
const ofNoSystem = (gzip: Bytes) => {
  gzip[9] = 255;
  return gzip;
};
async function gzip(bytes: Bytes) {
  const packed = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return ofNoSystem(new Uint8Array(await new Response(packed).arrayBuffer()));
}

function joined(list: readonly Uint8Array[]): Bytes {
  const all = new Uint8Array(list.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const bytes of list) {
    all.set(bytes, at);
    at += bytes.length;
  }
  return all;
}

/** Where a layer's numbers lie in its buffers. */
function refsOf({ geometries, objects, textures }: PackedLayer): BufferRef[] {
  const refs: (BufferRef | undefined)[] = [
    ...geometries.flatMap(({ attributes, index }) => [
      ...Object.values(attributes).map(({ array }) => array),
      index?.array,
    ]),
    ...objects.flatMap(({ instanceMatrix, instanceColor, ids }) => [
      instanceMatrix,
      instanceColor,
      ids?.ranges,
    ]),
    ...textures.flatMap(({ data, mipmaps = [] }) => [data, ...mipmaps.map((level) => level.data)]),
  ];
  return refs.filter((ref) => ref !== undefined);
}

/** The parts of a layer as a file. They stay as they are. An object that `linkable` does not allow, or that
 * has a place that is no number, is told as cache.ts tells it. */
export async function layerFile(tile: TileId, parts: readonly KeptPart[]): Promise<Bytes> {
  const { tileBits, heightStep } = packForm;
  // A whole tile's own frame starts in its middle, so its edge is on the grid (beside the date line alone it
  // starts a little off, seams.ts `boundsRound`: there two tiles may lie a step apart).
  const fine = { sideM: tileFrame(tile).sideM, tileBits, heightStep };
  const list: Linked[] = [],
    streams: Bytes[] = [];
  const rest = parts.map((part, n): KeptPart => {
    const { layer } = part;
    const geometries = [...layer.geometries],
      sizes = structuredClone(layer.sizes);
    layer.objects.forEach(({ geometry, layer: name }, i) => {
      const mesh = linkable(layer, i);
      if (!mesh) return;
      const stored = linked(mesh, { fine, ...lightOf });
      // One of which nothing would be left stays as it is.
      if (!stored?.head.triangles) return;
      const { head } = stored;
      const corners = mesh.index?.length ?? mesh.attributes.position!.array.length / 3;
      // Triangles that cover nothing are left out.
      sizes[name]!.triangles -= corners / 3 - head.triangles;
      geometries[geometry] = { attributes: {}, groups: [] };
      list.push({ part: n, geometry, head, sizes: stored.streams.map(({ length }) => length) });
      streams.push(...stored.streams);
    });
    const read = new Set(refsOf({ ...layer, geometries }).map(({ buffer }) => buffer));
    const buffers = layer.buffers.map((buffer, i) => (read.has(i) ? buffer : new ArrayBuffer(0)));
    return { ...part, layer: { ...layer, geometries, buffers, sizes } };
  });
  const text = new TextEncoder().encode(JSON.stringify(list));
  const packed = ofNoSystem(await packTile(tile, { parts: rest } satisfies BakedLayer));
  const head = Uint32Array.of(MAGIC, Number(packForm.linked), packed.length, text.length);
  return joined([new Uint8Array(head.buffer), packed, await gzip(joined([text, ...streams]))]);
}

function must(holds: boolean, what: string): asserts holds {
  if (!holds) throw new Error(what);
}

/** The parts of a layer, each with a `layer` that unpack.ts `unpack` draws, as they were given to `layerFile`
 * but for the least step of a place, the bits of a normal, and the numbers of a linked mesh's vertices and
 * triangles. Throws where the bytes are of another form, not whole, or come to more than `ROOM`. */
export const readLayer = (bytes: Bytes): Promise<BakedLayer> =>
  orNot('a layer of a street pack', () => layerOf(bytes));

/** Whatever goes wrong in reading is told as one error, which says what the bytes are not. */
async function orNot<T>(what: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    const why = cause instanceof Error ? cause.message : String(cause);
    const own = `not ${what}: `;
    throw new Error(why.startsWith(own) ? why : own + why, { cause });
  }
}

/** Of a file of so many bytes no more than this is made: the streets of Shinjuku come to 20 times theirs. */
const roomOf = (fileBytes: number) => Math.min(ROOM.drawn, 64 * MB + 200 * fileBytes);

async function layerOf(bytes: Bytes): Promise<BakedLayer> {
  must(bytes.length >= HEAD, 'too short');
  const [magic, version, size, length] = new Uint32Array(bytes.slice(0, HEAD).buffer);
  must(magic === MAGIC, 'other bytes');
  must(
    version === Number(packForm.linked),
    `form ${version}, and this code reads ${packForm.linked}`,
  );
  if (length! > ROOM.list) throw new TooLarge(`a list of ${length} bytes, of ${ROOM.list} at most`);
  const from = HEAD + size!;
  must(from <= bytes.length, 'cut off');
  const { rest, text } = ROOM,
    drawn = roomOf(bytes.length);
  const [value, all] = await Promise.all([
    unpackTile<BakedLayer>(bytes.subarray(HEAD, from), { inflated: rest, text, drawn }),
    inflated(bytes.subarray(from), ROOM.linked),
  ]);
  must(length! <= all.length, 'cut off');
  must(
    Array.isArray(value.parts) && value.parts.every((part) => !!part?.layer),
    'without its parts',
  );
  const { parts } = value;
  let room = drawn,
    at = length!;
  for (const { layer } of parts) for (const { byteLength } of layer.buffers) room -= byteLength;
  for (const { part, geometry, head, sizes } of listOf(all.subarray(0, length))) {
    const streams = sizes.map((size) => all.subarray(at, (at += size)));
    must(at <= all.length, 'cut off');
    const layer = parts[part]?.layer;
    const shape = layer?.geometries[geometry];
    must(!!layer && !!shape, 'a shape of no object');
    must(!shape.attributes.position, 'a shape told twice');
    const known = layer.buffers.length;
    layer.geometries[geometry] = geometryOf(fromLinked({ head, streams }, room), layer.buffers);
    for (const { byteLength } of layer.buffers.slice(known)) room -= byteLength;
  }
  must(at === all.length, 'too long');
  for (const { layer, about } of parts) {
    // One that the list should have told, and did not.
    must(
      layer.objects.every(({ geometry }) => !!layer.geometries[geometry]?.attributes.position),
      'a shape is missing',
    );
    for (const { buffer, type, offset, length } of refsOf(layer))
      must(
        offset >= 0 && offset + length * widthOf(type) <= (layer.buffers[buffer]?.byteLength ?? -1),
        'numbers that are missing',
      );
    // What it takes to draw: a linked mesh has fewer vertices, and shorter normals.
    const took = layer.buffers.reduce((sum, { byteLength }) => sum + byteLength, 0);
    about.bytes = took;
    // Not one that every object has: it would be written to.
    must(Object.hasOwn(layer.sizes, about.name), 'a part without its size');
    layer.sizes[about.name]!.bytes = took;
  }
  return value;
}

/** The bytes of a number in an array, by the name of its constructor. */
const widthOf = (type: string) => Number(/(8|16|32|64)(Clamped)?Array$/.exec(type)?.[1]) / 8;

/** The list of linked meshes, as far as what reads it builds on it; the rest is for `fromLinked` to hold. */
function listOf(text: Uint8Array): Linked[] {
  const list = JSON.parse(new TextDecoder().decode(text)) as (Partial<Linked> | null)[] | null;
  const isWhole = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;
  must(
    Array.isArray(list) &&
      list.every(
        (one) =>
          !!one?.head &&
          isWhole(one.part) &&
          isWhole(one.geometry) &&
          typeof one.head === 'object' &&
          Array.isArray(one.sizes) &&
          one.sizes.every(isWhole),
      ),
    'its list',
  );
  return list as Linked[];
}

/** A mesh as a layer has it. Its arrays go to the end of the layer's `buffers`. */
function geometryOf(
  { position, normal, uv, rest, index }: ReturnType<typeof fromLinked>,
  buffers: ArrayBuffer[],
): PackedGeometry {
  const count = position.length / 3;
  const told = (
    array: Float32Array<ArrayBuffer> | Int16Array<ArrayBuffer> | NonNullable<typeof index>,
    itemSize: number,
    normalized = false,
  ): PackedAttribute => {
    const { byteOffset: offset, length } = array;
    const ref = { buffer: buffers.length, type: array.constructor.name, offset, length };
    buffers.push(array.buffer);
    return { array: ref, itemSize, normalized };
  };
  return {
    attributes: {
      position: told(position, 3),
      ...(normal && { normal: told(normal, normal.length / count, normal instanceof Int16Array) }),
      ...(uv && { uv: told(uv, 2) }),
      ...Object.fromEntries(
        Object.entries(rest).map(([name, array]) => [name, told(array, array.length / count)]),
      ),
    },
    ...(index && { index: told(index, 1) }),
    groups: [],
  };
}

export const summaryFile = (summary: Summary): Promise<Bytes> =>
  gzip(new Uint8Array(summaryBytes(summary)));
/** Throws where the bytes are of another form, not whole, or come to more than `ROOM`. */
export const readSummaryFile = (bytes: Bytes): Promise<Summary> =>
  orNot('a summary of a near detail', async () =>
    readSummary(await inflated(bytes, roomFor(bytes.length))),
  );
/** What a summary may come to by its file, bytes: those of nine tiles came to 2.2 to 4.2 times theirs. */
const roomFor = (fileBytes: number) => Math.min(ROOM.summary, MB + 10 * fileBytes);

/** What a page's `PackSource` asks of a file besides its size and its hash (`PackSourceOptions.check`). A
 * summary is looked through because its reader holds only its form: that comes after the hash, and does not
 * stand in for it. */
export const checkFile: FileCheck = async (name, bytes) => {
  if (name === 'summary') await readSummaryFile(bytes);
};
