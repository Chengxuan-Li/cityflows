// TASK-585: a synthetic survey as a LAS 1.2 file (point format 1), for the LiDAR view's tests.

export interface LasPoint {
  /** UTM easting and northing, metres; elevation, metres. */
  e: number;
  n: number;
  z: number;
  classification: number;
  returnNumber?: number;
  numberOfReturns?: number;
}

export function lasFile(points: readonly LasPoint[]): Uint8Array {
  const headerSize = 227,
    recordLength = 28;
  const bytes = new Uint8Array(headerSize + points.length * recordLength);
  const view = new DataView(bytes.buffer);
  bytes.set([76, 65, 83, 70], 0);
  bytes[24] = 1;
  bytes[25] = 2;
  view.setUint16(94, headerSize, true);
  view.setUint32(96, headerSize, true);
  bytes[104] = 1;
  view.setUint16(105, recordLength, true);
  view.setUint32(107, points.length, true);
  const scale = 0.001;
  const origin = [
    Math.floor(Math.min(...points.map((p) => p.e))),
    Math.floor(Math.min(...points.map((p) => p.n))),
    0,
  ] as const;
  [scale, scale, scale, ...origin].forEach((v, i) => view.setFloat64(131 + 8 * i, v, true));
  points.forEach((p, i) => {
    const at = headerSize + i * recordLength;
    view.setInt32(at, Math.round((p.e - origin[0]) / scale), true);
    view.setInt32(at + 4, Math.round((p.n - origin[1]) / scale), true);
    view.setInt32(at + 8, Math.round(p.z / scale), true);
    bytes[at + 14] = (p.returnNumber ?? 1) | ((p.numberOfReturns ?? 1) << 3);
    bytes[at + 15] = p.classification;
  });
  return bytes;
}
