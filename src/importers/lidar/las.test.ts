import { describe, expect, test } from 'vitest';
import { readLas } from './las';

type Point = {
  x: number;
  y: number;
  z: number;
  intensity: number;
  returnNumber: number;
  numberOfReturns: number;
  classification: number;
  gpsTime: number;
};

/** A minimal LAS file as a survey writes it: header, one VLR, points. */
function writeLas(format: 1 | 6 | 7, points: Point[], minor = format === 1 ? 2 : 4) {
  const headerSize = minor === 4 ? 375 : 227;
  const vlr = 54 + 16;
  const recordLength = { 1: 28, 6: 30, 7: 36 }[format];
  const offset = headerSize + vlr;
  const bytes = new Uint8Array(offset + points.length * recordLength);
  const view = new DataView(bytes.buffer);
  bytes.set([76, 65, 83, 70], 0);
  bytes[24] = 1;
  bytes[25] = minor;
  view.setUint16(94, headerSize, true);
  view.setUint32(96, offset, true);
  view.setUint32(100, 1, true);
  bytes[104] = format;
  view.setUint16(105, recordLength, true);
  view.setUint32(107, format === 1 ? points.length : 0, true);
  const scale = 0.001,
    origin = [375000, 4699000, 0] as const;
  [scale, scale, scale, ...origin].forEach((v, i) => view.setFloat64(131 + 8 * i, v, true));
  if (minor === 4) view.setBigUint64(247, BigInt(points.length), true);
  view.setUint16(headerSize + 54 - 2, 16, true);
  points.forEach((p, i) => {
    const at = offset + i * recordLength;
    view.setInt32(at, Math.round((p.x - origin[0]) / scale), true);
    view.setInt32(at + 4, Math.round((p.y - origin[1]) / scale), true);
    view.setInt32(at + 8, Math.round(p.z / scale), true);
    view.setUint16(at + 12, p.intensity, true);
    if (format === 1) {
      bytes[at + 14] = p.returnNumber | (p.numberOfReturns << 3);
      bytes[at + 15] = p.classification | 0x20; // with the synthetic flag set
      view.setFloat64(at + 20, p.gpsTime, true);
    } else {
      bytes[at + 14] = p.returnNumber | (p.numberOfReturns << 4);
      bytes[at + 15] = 0x04; // withheld flag, which leaves the class alone
      bytes[at + 16] = p.classification;
      view.setFloat64(at + 22, p.gpsTime, true);
      if (format === 7) view.setUint16(at + 30, 65535, true);
    }
  });
  return bytes;
}

const points: Point[] = [
  {
    x: 375800.123,
    y: 4699600.456,
    z: 120.789,
    intensity: 410,
    returnNumber: 1,
    numberOfReturns: 3,
    classification: 2,
    gpsTime: 2.5e8,
  },
  {
    x: 376099.999,
    y: 4699899.001,
    z: 251.5,
    intensity: 7,
    returnNumber: 3,
    numberOfReturns: 3,
    classification: 18,
    gpsTime: 2.5e8 + 0.125,
  },
];

describe('T580 LAS reader', () => {
  test.each([1, 6, 7] as const)('reads point format %i', (format) => {
    const las = readLas(writeLas(format, points));
    expect(las.count).toBe(2);
    expect(las.format).toBe(format);
    points.forEach((p, i) => {
      expect(las.x[i]).toBeCloseTo(p.x, 6);
      expect(las.y[i]).toBeCloseTo(p.y, 6);
      expect(las.z[i]).toBeCloseTo(p.z, 6);
      expect(las.intensity[i]).toBe(p.intensity);
      expect(las.returnNumber[i]).toBe(p.returnNumber);
      expect(las.numberOfReturns[i]).toBe(p.numberOfReturns);
      // Format 1 holds five bits of class: 18 does not fit, so the test's second point is 18 & 31.
      expect(las.classification[i]).toBe(format === 1 ? p.classification & 0x1f : p.classification);
      expect(las.gpsTime[i]).toBe(p.gpsTime);
    });
  });

  test('refuses LAZ and truncated files', () => {
    const bytes = writeLas(6, points);
    expect(() => readLas(bytes.subarray(0, bytes.length - 1))).toThrow(/fewer/);
    bytes[104] = 6 | 0x80;
    expect(() => readLas(bytes)).toThrow(/LAZ/);
  });
});
