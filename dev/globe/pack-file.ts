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
import type { BakedLayer } from './bake';
import { packTile, unpackTile } from './cache';
import type { KeptPart } from './job-detail';
import { fromLinked, linkable, linked, type Bytes, type LinkHead } from './linked';
import { readSummary, summaryBytes, type CutSummary } from './near-summary';
import { tileFrame, type TileId } from './overture';
import type { BufferRef, PackedAttribute, PackedGeometry, PackedLayer } from './pack';
import type { FileCheck } from './pack-source';
import { packForm } from './street-pack';

const MAGIC = 0x4b434150;
const HEAD = 16;

/** Of a normal's two numbers the bits, and how far one may turn to be one that the triangles foretell. */
const lightOf = { octBits: 10, bendDeg: 0.5 };

/** A linked mesh, by the part it is in and the number of its shape there. */
interface Linked {
  part: number;
  geometry: number;
  head: LinkHead;
  sizes: number[];
}

const through = async (bytes: Bytes, change: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(change)).arrayBuffer());
const gzip = (bytes: Bytes) => through(bytes, new CompressionStream('gzip'));
const gunzip = (bytes: Bytes) => through(bytes, new DecompressionStream('gzip'));

function joined(list: readonly Uint8Array[]): Bytes {
  const all = new Uint8Array(list.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const bytes of list) {
    all.set(bytes, at);
    at += bytes.length;
  }
  return all;
}

/** The buffers that a layer reads. */
function buffersOf({ geometries, objects, textures }: PackedLayer) {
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
  return new Set(refs.flatMap((ref) => (ref ? [ref.buffer] : [])));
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
    const read = buffersOf({ ...layer, geometries });
    const buffers = layer.buffers.map((buffer, i) => (read.has(i) ? buffer : new ArrayBuffer(0)));
    return { ...part, layer: { ...layer, geometries, buffers, sizes } };
  });
  const text = new TextEncoder().encode(JSON.stringify(list));
  const packed = await packTile(tile, { parts: rest } satisfies BakedLayer);
  const head = Uint32Array.of(MAGIC, Number(packForm.linked), packed.length, text.length);
  return joined([new Uint8Array(head.buffer), packed, await gzip(joined([text, ...streams]))]);
}

function must(holds: boolean, what: string): asserts holds {
  if (!holds) throw new Error(`not a layer of a street pack: ${what}`);
}

/** The parts of a layer, each with a `layer` that unpack.ts `unpack` draws, as they were given to `layerFile`
 * but for the least step of a place, the bits of a normal, and the numbers of a linked mesh's vertices and
 * triangles. Throws where the bytes are of another form, or not whole. */
export async function readLayer(bytes: Bytes): Promise<BakedLayer> {
  must(bytes.length >= HEAD, 'too short');
  const [magic, version, size, length] = new Uint32Array(bytes.slice(0, HEAD).buffer);
  must(magic === MAGIC, 'other bytes');
  must(
    version === Number(packForm.linked),
    `form ${version}, and this code reads ${packForm.linked}`,
  );
  const from = HEAD + size!;
  must(from <= bytes.length, 'cut off');
  const [value, all] = await Promise.all([
    unpackTile<BakedLayer>(bytes.subarray(HEAD, from)),
    gunzip(bytes.subarray(from)),
  ]);
  must(length! <= all.length, 'cut off');
  const list = JSON.parse(new TextDecoder().decode(all.subarray(0, length))) as Linked[];
  let at = length!;
  for (const { part, geometry, head, sizes } of list) {
    const streams = sizes.map((size) => all.subarray(at, (at += size)));
    must(at <= all.length, 'cut off');
    const layer = value.parts[part]?.layer;
    must(!!layer?.geometries[geometry], 'a shape of no object');
    layer.geometries[geometry] = geometryOf(fromLinked({ head, streams }), layer.buffers);
  }
  must(at === all.length, 'too long');
  // What it takes to draw: a linked mesh has fewer vertices, and shorter normals.
  for (const { layer, about } of value.parts) {
    const took = layer.buffers.reduce((sum, { byteLength }) => sum + byteLength, 0);
    about.bytes = took;
    if (layer.sizes[about.name]) layer.sizes[about.name]!.bytes = took;
  }
  return value;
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

export const summaryFile = (summary: CutSummary): Promise<Bytes> =>
  gzip(new Uint8Array(summaryBytes(summary)));
/** Throws where the bytes are of another form, or not whole. */
export const readSummaryFile = async (bytes: Bytes): Promise<CutSummary> =>
  readSummary(await gunzip(bytes));

/** What a page's `PackSource` asks of a file besides its size and its hash (`PackSourceOptions.check`). A
 * summary is looked through because its reader holds only its form: that comes after the hash, and does not
 * stand in for it. */
export const checkFile: FileCheck = async (name, bytes) => {
  if (name === 'summary') await readSummaryFile(bytes);
};
