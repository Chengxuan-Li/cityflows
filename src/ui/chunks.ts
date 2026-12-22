/**
 * Traffic cells, Track 4: a large object tree posted between the page and a worker in pieces, each
 * a message of its own, so that no one structured clone (written on one side, read on the other,
 * each in one task) holds a thread for long: the region's source city is 250 MB in a clone, its
 * compiled city more.
 *
 * `chunksOf` walks plain objects to `depth` levels and cuts arrays and records of more than `size`
 * items into runs of `size`; anything else (a short array or record below `depth`, a Map, a typed
 * array) goes whole. `Assembler` builds the tree again: the same values, keys in the same order.
 * Objects shared between pieces arrive as copies.
 */
export type Chunk =
  | { path: string[]; kind: 'whole'; value: unknown }
  | { path: string[]; kind: 'items'; value: unknown[] }
  | { path: string[]; kind: 'entries'; value: Record<string, unknown> };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

export function* chunksOf(root: Record<string, unknown>, size = 1000, depth = 3): Generator<Chunk> {
  function* walk(path: string[], value: unknown, levels: number): Generator<Chunk> {
    if (Array.isArray(value) && value.length > size) {
      yield { path, kind: 'items', value: [] };
      for (let i = 0; i < value.length; i += size)
        yield { path, kind: 'items', value: value.slice(i, i + size) };
      return;
    }
    if (isRecord(value)) {
      const keys = Object.keys(value);
      if (keys.length > size) {
        yield { path, kind: 'entries', value: {} };
        for (let i = 0; i < keys.length; i += size) {
          const run: Record<string, unknown> = {};
          for (const key of keys.slice(i, i + size)) run[key] = value[key];
          yield { path, kind: 'entries', value: run };
        }
        return;
      }
      if (levels > 0 && keys.length) {
        yield { path, kind: 'whole', value: {} };
        for (const key of keys) yield* walk([...path, key], value[key], levels - 1);
        return;
      }
    }
    yield { path, kind: 'whole', value };
  }
  for (const key of Object.keys(root)) yield* walk([key], root[key], depth - 1);
}

export class Assembler {
  readonly root: Record<string, unknown> = {};
  add({ path, kind, value }: Chunk) {
    let parent = this.root;
    for (const key of path.slice(0, -1)) parent = parent[key] as Record<string, unknown>;
    const key = path.at(-1)!;
    if (kind === 'whole') parent[key] = value;
    else if (kind === 'items') {
      const items = (parent[key] ??= []) as unknown[];
      for (const item of value) items.push(item);
    } else Object.assign((parent[key] ??= {}) as Record<string, unknown>, value);
  }
}
