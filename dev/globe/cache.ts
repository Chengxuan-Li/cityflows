// Prototype (not for main): generated tiles kept in the browser (IndexedDB), on the user's device
// only. The key names everything the geometry depends on, so a changed rule or a new release is a
// new key and a revisit of an unchanged tile reads its buffers back.
import { tileKey, type TileId } from './overture';

/** Bump when the generator's output changes. */
export const GENERATOR = 'g5';
/** Oldest tiles go when the store holds more than this. */
export const LIMIT_BYTES = 1200e6;

export const cacheKey = (
  release: string,
  tile: TileId,
  detail: string,
  texturePx: number,
  sheets: string,
) => `${release}|${GENERATOR}|${detail}|${texturePx}|${tileKey(tile)}|${sheets}`;

const NAME = 'cityflows-globe-tiles';
let opened: Promise<IDBDatabase> | undefined;

const open = () =>
  (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('tiles');
      // Small rows beside the tiles, so the oldest are found without reading the buffers.
      request.result.createObjectStore('index', { keyPath: 'key' }).createIndex('stored', 'stored');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });

const result = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** A transaction that ends with the signal: one that is left open holds up every other worker's
 * for as long as this one runs without a pause. */
function begin(
  db: IDBDatabase,
  stores: string | string[],
  mode: IDBTransactionMode,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const tx = db.transaction(stores, mode);
  signal?.addEventListener('abort', () => {
    try {
      tx.abort();
    } catch {
      // It is over already.
    }
  });
  return tx;
}

export async function cacheGet<T>(key: string, signal?: AbortSignal): Promise<T | undefined> {
  try {
    const tx = begin(await open(), 'tiles', 'readonly', signal);
    return await result(tx.objectStore('tiles').get(key) as IDBRequest<T>);
  } catch {
    return undefined;
  }
}

/** Whether a tile is stored, without reading it. */
export async function cacheHas(key: string, signal?: AbortSignal) {
  try {
    const tx = begin(await open(), 'index', 'readonly', signal);
    return (await result(tx.objectStore('index').count(key))) > 0;
  } catch {
    return false;
  }
}

export async function cachePut(key: string, value: unknown, bytes: number, signal?: AbortSignal) {
  try {
    const db = await open();
    const tx = begin(db, ['tiles', 'index'], 'readwrite', signal);
    tx.objectStore('tiles').put(value, key);
    tx.objectStore('index').put({ key, stored: Date.now(), bytes });
    await done(tx);
    await evict(db, signal);
  } catch {
    // A full or forbidden store: the tile is generated again next time.
  }
}

async function evict(db: IDBDatabase, signal?: AbortSignal) {
  const rows = (await result(
    begin(db, 'index', 'readonly', signal).objectStore('index').index('stored').getAll(),
  )) as { key: string; stored: number; bytes: number }[];
  let total = rows.reduce((sum, row) => sum + row.bytes, 0);
  if (total <= LIMIT_BYTES) return;
  const tx = begin(db, ['tiles', 'index'], 'readwrite', signal);
  for (const row of rows) {
    if (total <= LIMIT_BYTES * 0.8) break;
    tx.objectStore('tiles').delete(row.key);
    tx.objectStore('index').delete(row.key);
    total -= row.bytes;
  }
  await done(tx);
}

export async function cacheStats() {
  try {
    const db = await open();
    const rows = (await result(db.transaction('index').objectStore('index').getAll())) as {
      bytes: number;
    }[];
    return { tiles: rows.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0) };
  } catch {
    return { tiles: 0, bytes: 0 };
  }
}

export async function cacheClear() {
  try {
    const db = await open();
    const tx = db.transaction(['tiles', 'index'], 'readwrite');
    tx.objectStore('tiles').clear();
    tx.objectStore('index').clear();
    await done(tx);
  } catch {
    // nothing to clear
  }
}
