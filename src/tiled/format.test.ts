import { expect, test } from 'vitest';
import {
  arraysOf,
  decodeTiled,
  encodeTiled,
  gunzip,
  gzip,
  readTiled,
  TILED_FORMAT_VERSION,
} from './format';

test('a file round-trips through gzip: every array and the header as written', async () => {
  const arrays = {
    a: Int8Array.from([-128, 0, 127]),
    b: Uint8Array.from([0, 255, 7]),
    c: Int16Array.from([-32768, 32767]),
    d: Uint16Array.from([65535]),
    e: Int32Array.from([-(2 ** 31), 2 ** 31 - 1, 5]),
    f: Uint32Array.from([2 ** 32 - 1]),
    g: Float32Array.from([0.1, -3.5e7]),
    h: Float64Array.from([Math.PI, -0, Infinity, NaN]),
    empty: new Float64Array(0),
  };
  const bytes = encodeTiled('test', { note: 'x', n: [1, 2] }, arrays);
  const read = await readTiled(await gzip(bytes));
  expect(read.kind).toBe('test');
  expect(read.meta).toEqual({ note: 'x', n: [1, 2] });
  expect(Object.keys(read.arrays)).toEqual(Object.keys(arrays));
  for (const [name, array] of Object.entries(arrays)) {
    expect(read.arrays[name]!.constructor).toBe(array.constructor);
    expect(Array.from(read.arrays[name]!)).toEqual(Array.from(array));
  }
  // A buffer that does not start at a multiple of 8 reads the same.
  const shifted = new Uint8Array(bytes.length + 3);
  shifted.set(bytes, 3);
  expect(Array.from(decodeTiled(shifted.subarray(3)).arrays.h!)).toEqual(Array.from(arrays.h));
  expect(await gunzip(await gzip(bytes))).toEqual(bytes);
  expect(arraysOf<{ g: Float32Array }>(read, { g: Float32Array }).g).toBe(read.arrays.g);
  expect(() => arraysOf(read, { g: Uint8Array })).toThrow(/no Uint8Array g/);
});

test('a reader refuses a container version it does not list, and what is not a tiled file', () => {
  const bytes = encodeTiled('test', null, {});
  expect(new DataView(bytes.buffer).getUint32(0, true)).toBe(0x31544643);
  const json = new TextDecoder().decode(bytes.subarray(8, 8 + bytes[4]!));
  // TASK-731: written as 2 unless asked for 3 (meshes by steps); TASK-736: or 4 (a meshoptimizer
  // index); all read.
  expect(JSON.parse(json)).toMatchObject({ version: 2 });
  expect(TILED_FORMAT_VERSION).toBe(4);
  for (const version of [3, 4])
    expect(decodeTiled(encodeTiled('test', null, {}, version)).kind).toBe('test');
  const later = new TextEncoder().encode(json.replace('"version":2', '"version":5'));
  const other = bytes.slice();
  other.set(later, 8);
  expect(() => decodeTiled(other)).toThrow(/Tiled format 5; this reader reads 4, 3, 2/);
  expect(() => decodeTiled(new Uint8Array(16))).toThrow(/Not a tiled file/);
});
