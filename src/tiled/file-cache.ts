/**
 * TASK-584 (docs/decisions/2026-12-26-fetch-once.md): the files a tile source reads beside its
 * tiles (the trains' index and geometry tiles, the airport's manifest and hour files), each read
 * once a session: a read asked for while the same one is in flight shares it, and what was read
 * is kept, the least recently used let go once the kept bytes pass `capBytes`. Their views let go
 * of what they decoded (a train geometry tile far from the camera, an hour of the airport past) and
 * ask again when it is wanted again.
 */
export function createFileCache(
  read: (path: string, priority?: () => number) => Promise<Uint8Array>,
  capBytes: number,
) {
  /** Kept files, the least recently used first. */
  const kept = new Map<string, Uint8Array>();
  const reading = new Map<string, Promise<Uint8Array>>();
  let bytes = 0;
  const stats = { reads: 0, hits: 0, dropped: 0, bytes: 0 };
  return {
    bytes(path: string, priority?: () => number): Promise<Uint8Array> {
      const hit = kept.get(path);
      if (hit) {
        kept.delete(path);
        kept.set(path, hit);
        stats.hits++;
        return Promise.resolve(hit);
      }
      const shared = reading.get(path);
      if (shared) {
        stats.hits++;
        return shared;
      }
      stats.reads++;
      const loading = read(path, priority)
        .then((file) => {
          kept.set(path, file);
          bytes += file.byteLength;
          for (const [old, b] of kept) {
            if (bytes <= capBytes || old === path) break;
            kept.delete(old);
            bytes -= b.byteLength;
            stats.dropped++;
          }
          stats.bytes = bytes;
          return file;
        })
        .finally(() => reading.delete(path));
      reading.set(path, loading);
      return loading;
    },
    stats: () => ({ ...stats, files: kept.size }),
  };
}
