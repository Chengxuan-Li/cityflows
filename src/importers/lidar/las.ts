// TASK-580: uncompressed LAS 1.2 to 1.4, point formats 0 to 10 (ASPRS LAS 1.4 R15). LAZ is
// decoded outside the app (bench/lidar/fetch_ept.py): the JavaScript LAZ decoder is Apache-2.0,
// which GPL-2.0 code cannot include.

export interface LasPoints {
  count: number;
  version: string;
  format: number;
  /** Coordinates in the file's CRS, scaled and offset. */
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  intensity: Uint16Array;
  returnNumber: Uint8Array;
  numberOfReturns: Uint8Array;
  classification: Uint8Array;
  /** NaN in formats 0 and 2, which carry none. */
  gpsTime: Float64Array;
}

/** Byte offset of the GPS time in each point format, or -1. */
const gpsOffset = [-1, 20, -1, 20, 20, 20, 22, 22, 22, 22, 22];

export function readLas(bytes: Uint8Array): LasPoints {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = String.fromCharCode(...bytes.subarray(0, 4));
  if (signature !== 'LASF') throw new Error('Not a LAS file (no LASF signature)');
  const major = bytes[24]!,
    minor = bytes[25]!;
  if (major !== 1 || minor < 2 || minor > 4)
    throw new Error(`LAS ${major}.${minor} is not supported (1.2 to 1.4)`);
  const offsetToPoints = view.getUint32(96, true);
  const formatByte = bytes[104]!;
  if (formatByte & 0xc0) throw new Error('A compressed (LAZ) file: decode it to LAS first');
  const format = formatByte & 0x3f;
  if (format > 10) throw new Error(`Point format ${format} is not supported (0 to 10)`);
  const recordLength = view.getUint16(105, true);
  const legacyCount = view.getUint32(107, true);
  const count = minor === 4 ? Number(view.getBigUint64(247, true)) || legacyCount : legacyCount;
  if (offsetToPoints + count * recordLength > bytes.byteLength)
    throw new Error(`The file holds fewer than its ${count} points`);
  const [sx, sy, sz, ox, oy, oz] = [131, 139, 147, 155, 163, 171].map((at) =>
    view.getFloat64(at, true),
  ) as [number, number, number, number, number, number];
  const points: LasPoints = {
    count,
    version: `${major}.${minor}`,
    format,
    x: new Float64Array(count),
    y: new Float64Array(count),
    z: new Float64Array(count),
    intensity: new Uint16Array(count),
    returnNumber: new Uint8Array(count),
    numberOfReturns: new Uint8Array(count),
    classification: new Uint8Array(count),
    gpsTime: new Float64Array(count),
  };
  const extended = format >= 6;
  const gps = gpsOffset[format]!;
  for (let i = 0, at = offsetToPoints; i < count; i++, at += recordLength) {
    points.x[i] = view.getInt32(at, true) * sx + ox;
    points.y[i] = view.getInt32(at + 4, true) * sy + oy;
    points.z[i] = view.getInt32(at + 8, true) * sz + oz;
    points.intensity[i] = view.getUint16(at + 12, true);
    const returns = bytes[at + 14]!;
    if (extended) {
      points.returnNumber[i] = returns & 0x0f;
      points.numberOfReturns[i] = returns >> 4;
      points.classification[i] = bytes[at + 16]!;
    } else {
      points.returnNumber[i] = returns & 0x07;
      points.numberOfReturns[i] = (returns >> 3) & 0x07;
      points.classification[i] = bytes[at + 15]! & 0x1f;
    }
    points.gpsTime[i] = gps < 0 ? NaN : view.getFloat64(at + gps, true);
  }
  return points;
}
