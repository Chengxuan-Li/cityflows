// Prototype (not for main): the browser's IndexedDB for tests of what the globe stores in it.

/** IndexedDB as far as the cache uses it, in memory. Work is done at once and answered later. */
export class MemoryDb {
  /** As on a full disk: every transaction that writes is aborted. */
  refuses = false;
  /** As while another worker holds the store: nothing is answered. */
  hangs = false;
  /** Called with each transaction that writes. */
  onWrite?: () => void;
  /** The transactions that write: all there were, and those not over yet. */
  writes = 0;
  writing = 0;
  stores = new Map<string, { rows: Map<string, unknown>; keyPath?: string }>();

  open() {
    const fresh = this.stores.size === 0;
    const db = {
      createObjectStore: (name: string, options?: { keyPath: string }) => {
        this.stores.set(name, { rows: new Map(), ...options });
        return { createIndex: () => undefined };
      },
      transaction: (_: string | string[], mode?: string) => this.transaction(mode === 'readwrite'),
    };
    const request = { result: db } as unknown as IDBOpenDBRequest;
    queueMicrotask(() => {
      if (fresh) request.onupgradeneeded?.({} as IDBVersionChangeEvent);
      request.onsuccess?.({} as Event);
    });
    return request;
  }

  private transaction(writes: boolean) {
    const aborts = this.refuses && writes;
    const error = aborts ? new DOMException('the disk is full', 'QuotaExceededError') : null;
    const tx = { objectStore: (name: string) => store(name), error } as unknown as IDBTransaction;
    if (writes) {
      this.writes++;
      this.writing++;
      this.onWrite?.();
    }
    const { hangs } = this;
    setTimeout(() => {
      if (hangs) return;
      if (writes) this.writing--;
      tx[aborts ? 'onabort' : 'oncomplete']?.({} as Event);
    }, 0);
    const answer = (result: unknown) => {
      const request = { result, error } as IDBRequest;
      if (!hangs) queueMicrotask(() => request[aborts ? 'onerror' : 'onsuccess']?.({} as Event));
      return request;
    };
    const store = (name: string) => {
      const { rows, keyPath } = this.stores.get(name)!;
      return {
        get: (key: string) => answer(structuredClone(rows.get(key))),
        count: (key: string) => answer(rows.has(key) ? 1 : 0),
        getAll: () => answer([...rows.values()]),
        index: (path: string) => ({
          getAll: () =>
            answer(
              [...rows.values()].sort(
                (a, b) =>
                  ((a as Record<string, number>)[path] ?? 0) -
                  ((b as Record<string, number>)[path] ?? 0),
              ),
            ),
        }),
        put: (value: unknown, key?: string) => {
          if (!aborts)
            rows.set(key ?? (value as Record<string, string>)[keyPath!]!, structuredClone(value));
          return answer(undefined);
        },
        delete: (key: string) => answer(aborts || rows.delete(key)),
        clear: () => answer(aborts || rows.clear()),
      };
    };
    return tx;
  }
}
