import { closeSync, openSync, readSync, renameSync, writeSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';

/**
 * TASK-590: a large state (the opened project and the compiled city of a region) written to a file
 * and read back in parts. `v8.serialize` of the whole of A2's state (a 42 GB heap) ran out of memory
 * in the serializer, which keeps every object it has written; here plain objects and arrays are
 * walked to `MAX_DEPTH`, arrays, maps and records of many entries are cut into chunks of
 * `CHUNK`, and each part is V8-serialized on its own, behind its length. What `v8.serialize` keeps
 * is kept (a class instance comes back as its fields), but an object reached from two parts comes
 * back as two copies: the state must not depend on such sharing (a compiled city refers by index).
 */

const CHUNK = 20_000;
const MAX_DEPTH = 6;

type Header =
  | { t: 'v' }
  | { t: 'obj'; keys: string[] }
  | { t: 'arr'; n: number; chunks: number }
  | { t: 'map'; chunks: number }
  | { t: 'rec'; chunks: number };

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
};

export function writeState(path: string, value: unknown) {
  const fd = openSync(`${path}.part`, 'w');
  let bytes = 0;
  const blob = (v: unknown) => {
    const data = serialize(v);
    const length = Buffer.alloc(8);
    length.writeBigUInt64LE(BigInt(data.length));
    writeSync(fd, length);
    for (let at = 0; at < data.length;)
      at += writeSync(fd, data, at, Math.min(1 << 30, data.length - at));
    bytes += 8 + data.length;
  };
  const put = (v: unknown, depth: number) => {
    if (Array.isArray(v) && v.length > CHUNK) {
      const chunks = Math.ceil(v.length / CHUNK);
      blob({ t: 'arr', n: v.length, chunks } satisfies Header);
      for (let c = 0; c < chunks; c++) blob(v.slice(c * CHUNK, (c + 1) * CHUNK));
    } else if (v instanceof Map && v.size > CHUNK) {
      const entries = [...v.entries()];
      const chunks = Math.ceil(entries.length / CHUNK);
      blob({ t: 'map', chunks } satisfies Header);
      for (let c = 0; c < chunks; c++) blob(entries.slice(c * CHUNK, (c + 1) * CHUNK));
    } else if (isPlain(v) && Object.keys(v).length > CHUNK) {
      const entries = Object.entries(v);
      const chunks = Math.ceil(entries.length / CHUNK);
      blob({ t: 'rec', chunks } satisfies Header);
      for (let c = 0; c < chunks; c++) blob(entries.slice(c * CHUNK, (c + 1) * CHUNK));
    } else if (isPlain(v) && depth < MAX_DEPTH) {
      const keys = Object.keys(v);
      blob({ t: 'obj', keys } satisfies Header);
      for (const key of keys) put(v[key], depth + 1);
    } else {
      blob({ t: 'v' } satisfies Header);
      blob(v);
    }
  };
  put(value, 0);
  closeSync(fd);
  renameSync(`${path}.part`, path);
  return bytes;
}

export function readState(path: string): unknown {
  const fd = openSync(path, 'r');
  let at = 0;
  const length = Buffer.alloc(8);
  const blob = () => {
    readSync(fd, length, 0, 8, at);
    const n = Number(length.readBigUInt64LE());
    const data = Buffer.allocUnsafe(n);
    for (let got = 0; got < n;)
      got += readSync(fd, data, got, Math.min(1 << 30, n - got), at + 8 + got);
    at += 8 + n;
    return deserialize(data) as unknown;
  };
  const take = (): unknown => {
    const header = blob() as Header;
    switch (header.t) {
      case 'v':
        return blob();
      case 'obj': {
        const out: Record<string, unknown> = {};
        for (const key of header.keys) out[key] = take();
        return out;
      }
      case 'arr': {
        const out: unknown[] = new Array(header.n);
        let k = 0;
        for (let c = 0; c < header.chunks; c++) for (const v of blob() as unknown[]) out[k++] = v;
        return out;
      }
      case 'map': {
        const out = new Map<unknown, unknown>();
        for (let c = 0; c < header.chunks; c++)
          for (const [k, v] of blob() as [unknown, unknown][]) out.set(k, v);
        return out;
      }
      case 'rec': {
        const out: Record<string, unknown> = {};
        for (let c = 0; c < header.chunks; c++)
          for (const [k, v] of blob() as [string, unknown][]) out[k] = v;
        return out;
      }
    }
  };
  const value = take();
  closeSync(fd);
  return value;
}
