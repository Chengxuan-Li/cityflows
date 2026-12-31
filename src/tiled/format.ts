/**
 * Tiled region (docs/decisions/2026-12-20-tiled-region.md): the files of a tiled place. A file is
 * a magic word, a JSON header (the format version, the file's kind, its own `meta`, and the name,
 * type and length of each array) and the arrays' bytes, little-endian, each at an offset that is a
 * multiple of 8 so that a reader takes them as views without a copy. On disk it is gzipped: the
 * writer runs in node (a bench), the reader in node and in the browser
 * (`DecompressionStream('gzip')`). Each kind of file (a 3D tile, a layer tile, an app's own) says
 * its kind in the header; the container does not know them.
 *
 * Versions (docs/decisions/2026-12-28-shared-basis.md, "Formats and versions"): a reader reads its
 * version and those it lists (`TILED_FORMAT_READS`); a change that only adds a field (to a meta,
 * an array) keeps the version, a bump is a decision named in a note. The bytes of each kind are
 * pinned by golden vectors (tests/tiled/T703-golden.test.ts).
 */

/** 2: the core carries the cells' hulls (phase B). 3 (TASK-731, docs/decisions/
 * 2026-12-30-mesh-steps.md): a mesh may be stored by steps with octahedral normals (geometry3d.ts
 * `storedMesh`); a file with none is still written as 2, byte for byte as before. 4 (TASK-736,
 * docs/decisions/2026-12-30-mesh-meshopt-index.md): a stepped mesh's index may be meshoptimizer's
 * (geometry3d.ts `MeshoptIndex`); a file with none is written as 3 or 2 as before. */
export const TILED_FORMAT_VERSION = 4;
/** The container versions this reader reads. */
export const TILED_FORMAT_READS: readonly number[] = [TILED_FORMAT_VERSION, 3, 2];

/** The coarse levels' layer (coarse.ts), named here for the release and the pack openings. */
export const COARSE_LAYER = 'coarse';

/** 'CFT1', little-endian. */
const MAGIC = 0x31544643;

const TYPES = {
  Int8Array,
  Uint8Array,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
};
type TypeName = keyof typeof TYPES;

export type TiledArray =
  | Int8Array<ArrayBufferLike>
  | Uint8Array<ArrayBufferLike>
  | Int16Array<ArrayBufferLike>
  | Uint16Array<ArrayBufferLike>
  | Int32Array<ArrayBufferLike>
  | Uint32Array<ArrayBufferLike>
  | Float32Array<ArrayBufferLike>
  | Float64Array<ArrayBufferLike>;

interface Header {
  version: number;
  kind: string;
  meta: unknown;
  arrays: { name: string; type: TypeName; length: number }[];
}

export interface TiledFile<M = unknown> {
  kind: string;
  meta: M;
  arrays: Record<string, TiledArray>;
}

// Typed arrays are in the platform's byte order; the format is little-endian.
if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1)
  throw new Error('The tiled format needs a little-endian platform');

const align = (n: number) => (n + 7) & ~7;

function typeOf(array: TiledArray): TypeName {
  const name = array.constructor.name as TypeName;
  if (!(name in TYPES)) throw new Error(`Not a tiled array type: ${name}`);
  return name;
}

/** The file's bytes, before gzip. The arrays are written in the order of `arrays`' keys; the
 * header says `version` (3 only for what version 2 cannot hold). */
export function encodeTiled(
  kind: string,
  meta: unknown,
  arrays: Record<string, TiledArray>,
  version = 2,
): Uint8Array {
  const entries = Object.entries(arrays);
  const header: Header = {
    version,
    kind,
    meta,
    arrays: entries.map(([name, array]) => ({ name, type: typeOf(array), length: array.length })),
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  let size = align(8 + json.length);
  for (const [, array] of entries) size += align(array.byteLength);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, json.length, true);
  bytes.set(json, 8);
  let at = align(8 + json.length);
  for (const [, array] of entries) {
    bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), at);
    at += align(array.byteLength);
  }
  return bytes;
}

/** A file from its bytes (after gunzip). The arrays are views on `bytes` (copied once if they do
 * not start at a multiple of 8). */
export function decodeTiled<M = unknown>(given: Uint8Array): TiledFile<M> {
  const bytes = given.byteOffset % 8 ? given.slice() : given;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== MAGIC)
    throw new Error('Not a tiled file');
  const length = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as Header;
  if (!TILED_FORMAT_READS.includes(header.version))
    throw new Error(
      `Tiled format ${header.version}; this reader reads ${TILED_FORMAT_READS.join(', ')}`,
    );
  const arrays: Record<string, TiledArray> = {};
  let at = align(8 + length);
  for (const { name, type, length: n } of header.arrays) {
    const Type = TYPES[type];
    if (!Type) throw new Error(`Unknown array type ${type}`);
    const byteLength = n * Type.BYTES_PER_ELEMENT;
    if (at + byteLength > bytes.byteLength) throw new Error(`Tiled file cut short at ${name}`);
    arrays[name] = new Type(bytes.buffer as ArrayBuffer, bytes.byteOffset + at, n);
    at += align(byteLength);
  }
  return { kind: header.kind, meta: header.meta as M, arrays };
}

async function through(bytes: Uint8Array, stream: GenericTransformStream) {
  const source = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream();
  return new Uint8Array(await new Response(source.pipeThrough(stream)).arrayBuffer());
}

export const gzip = (bytes: Uint8Array) => through(bytes, new CompressionStream('gzip'));
export const gunzip = (bytes: Uint8Array) => through(bytes, new DecompressionStream('gzip'));

/** A gzipped file's contents. */
export async function readTiled<M = unknown>(gzipped: Uint8Array): Promise<TiledFile<M>> {
  return decodeTiled<M>(await gunzip(gzipped));
}

/** The arrays of `file` named `names`, typed as asked (a missing or mistyped array throws). */
export function arraysOf<T extends Record<string, TiledArray>>(
  file: TiledFile,
  types: { [K in keyof T]: new (n: number) => T[K] },
): T {
  const out: Record<string, TiledArray> = {};
  for (const [name, Type] of Object.entries(types)) {
    const array = file.arrays[name];
    if (!(array instanceof (Type as unknown as typeof Uint8Array)))
      throw new Error(`${file.kind}: no ${(Type as { name: string }).name} ${name}`);
    out[name] = array;
  }
  return out as T;
}
