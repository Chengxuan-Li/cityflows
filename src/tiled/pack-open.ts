import { decodeHeader, FIRST_BYTES, type RangeReader } from './pmtiles';

/**
 * Tiled region, Stage 1: a pack's openings in one file a group. Opening an archive reads its first
 * bytes (header and root directory, `FIRST_BYTES`) and its metadata (pmtiles.ts `openArchive`): a
 * request or two for each of a pack's ~27 archives, most of a view's requests, and what a rate
 * limited host (r2.dev) refuses first. The packer writes, next to each pack's archives, one file a
 * group (`open-<group>.<hash>.bin`, named in the release's `packs[].open`) holding those bytes of
 * every archive of the group it hosts; the page reads it in one request and opens the group's
 * archives from it, their tiles still read from the archives.
 *
 * Layout: a little-endian Uint32 (the index's length), the index (JSON, `OpenIndex`), then the
 * parts' bytes one after another.
 */

export type ArchiveGroup = 'near' | 'detail' | 'coarse';
export const OPEN_BUNDLE_KIND = 'cityflows-pack-open';

/** The group an archive opens with (release.ts): the near layers', the coarse stand-ins', the rest.
 * `everyLevel` names the layers that open with the coarse levels: the coarse stand-ins themselves
 * and any layer drawn from as far (Frankfurt's airfields, a few tens of kB a pack that has an
 * airport). The packer and the page must pass the same set. */
export function archiveGroup(
  layer: string,
  grid: string | undefined,
  everyLevel: ReadonlySet<string>,
): ArchiveGroup {
  return everyLevel.has(layer) ? 'coarse' : grid === 'near' ? 'near' : 'detail';
}

export interface OpenEntry {
  /** The archive's file in the pack and its size. */
  file: string;
  size: number;
  /** Byte ranges of the archive held: [offset, length, start in the bundle's data]. */
  parts: [number, number, number][];
}
interface OpenIndex {
  kind: typeof OPEN_BUNDLE_KIND;
  version: 1;
  archives: Record<string, OpenEntry>;
}

/** The ranges an archive's opening reads: its first bytes, and its metadata where past them. */
export function openingRanges(first: Uint8Array, size: number): [number, number][] {
  const header = decodeHeader(first);
  const ranges: [number, number][] = [[0, Math.min(FIRST_BYTES, size)]];
  const end = header.metadataOffset + header.metadataLength;
  if (header.metadataLength && end > ranges[0]![1]) {
    const from = Math.max(header.metadataOffset, ranges[0]![1]);
    ranges.push([from, end - from]);
  }
  return ranges;
}

/** One group's bundle from its archives (name → file, size and the bytes of each range). */
export function encodeOpenBundle(
  archives: Record<string, { file: string; size: number; parts: [number, Uint8Array][] }>,
): Uint8Array {
  const index: OpenIndex = { kind: OPEN_BUNDLE_KIND, version: 1, archives: {} };
  const chunks: Uint8Array[] = [];
  let at = 0;
  for (const [name, a] of Object.entries(archives)) {
    index.archives[name] = {
      file: a.file,
      size: a.size,
      parts: a.parts.map(([offset, bytes]) => {
        chunks.push(bytes);
        at += bytes.length;
        return [offset, bytes.length, at - bytes.length];
      }),
    };
  }
  const json = new TextEncoder().encode(JSON.stringify(index));
  const out = new Uint8Array(4 + json.length + at);
  new DataView(out.buffer).setUint32(0, json.length, true);
  out.set(json, 4);
  let p = 4 + json.length;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/** A bundle's archives, each with a reader that answers from the bundle where it holds the range. */
export function decodeOpenBundle(bytes: Uint8Array) {
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  const index = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n))) as OpenIndex;
  if (index.kind !== OPEN_BUNDLE_KIND || index.version !== 1)
    throw new Error('Not a pack opening bundle this page reads');
  const data = bytes.subarray(4 + n);
  const archives = new Map<string, OpenEntry>(Object.entries(index.archives));
  /** A range of `name`'s archive where a part of the bundle holds it (clamped to the archive's
   * size, as a host answers a range past its end), else null. */
  const held = (name: string, offset: number, length: number) => {
    const entry = archives.get(name)!;
    const end = Math.min(offset + length, entry.size);
    for (const [o, l, at] of entry.parts)
      if (offset >= o && end <= o + l) return data.subarray(at + offset - o, at + end - o);
    return null;
  };
  return {
    archives,
    held,
    /** A reader of `name`'s archive: from the bundle where it holds the range, else from
     * `fallback`. */
    reader(name: string, fallback: RangeReader): RangeReader {
      return (offset, length, signal) => {
        const bytes = held(name, offset, length);
        return bytes ? Promise.resolve(bytes) : fallback(offset, length, signal);
      };
    },
  };
}
