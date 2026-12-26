// Prototype (not for main): generated tiles kept in the browser (IndexedDB), on the user's device
// only. The key names everything the geometry depends on, so a changed rule or a new release is a
// new key and a revisit of an unchanged tile reads its buffers back.
import { tileKey, type TileId } from './overture';

/** Bump when the generator's output changes. */
export const GENERATOR = 'g4';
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

export async function cacheGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await open();
    return await result(db.transaction('tiles').objectStore('tiles').get(key) as IDBRequest<T>);
  } catch {
    return undefined;
  }
}

/** Whether a tile is stored, without reading it. */
export async function cacheHas(key: string) {
  try {
    const db = await open();
    return (await result(db.transaction('index').objectStore('index').count(key))) > 0;
  } catch {
    return false;
  }
}

export async function cachePut(key: string, value: unknown, bytes: number) {
  try {
    const db = await open();
    const tx = db.transaction(['tiles', 'index'], 'readwrite');
    tx.objectStore('tiles').put(value, key);
    tx.objectStore('index').put({ key, stored: Date.now(), bytes });
    await done(tx);
    await evict(db);
  } catch {
    // A full or forbidden store: the tile is generated again next time.
  }
}

async function evict(db: IDBDatabase) {
  const rows = (await result(
    db.transaction('index').objectStore('index').index('stored').getAll(),
  )) as { key: string; stored: number; bytes: number }[];
  let total = rows.reduce((sum, row) => sum + row.bytes, 0);
  if (total <= LIMIT_BYTES) return;
  const tx = db.transaction(['tiles', 'index'], 'readwrite');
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
