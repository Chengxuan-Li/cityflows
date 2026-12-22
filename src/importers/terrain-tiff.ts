import { unzlibSync } from 'fflate';

// A minimal GeoTIFF reader for the elevation files the terrain sources read: one band of 32-bit
// floats, in strips or tiles, uncompressed, LZW or Deflate, with or without a predictor
// (horizontal differencing, or the floating-point predictor), and a north-up affine placement
// (ModelPixelScale and ModelTiepoint). The states' DGM1 tiles are LZW strips with horizontal
// differencing; Copernicus GLO-30 tiles are Deflate tiles with the floating-point predictor.
// Classic TIFF only (no BigTIFF); anything else is refused by name.

/** One band of heights: pixel centres at `x0 + c * dx`, `y0 + r * dy` (dy < 0 when north-up),
 * values row-major from the top row. */
export interface GeoTiffRaster {
  width: number;
  height: number;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  /** GDAL_NODATA, if the file names one. */
  noData: number | null;
  values: Float32Array;
}

/** A window of pixels, [col0, col1) × [row0, row1). */
export interface PixelWindow {
  col0: number;
  row0: number;
  col1: number;
  row1: number;
}

const TYPE_BYTES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 11: 4, 12: 8 };

/** The first image's tags, numbers as numbers and ASCII as text. */
function readTags(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const order = String.fromCharCode(bytes[0]!, bytes[1]!);
  if (order !== 'II' && order !== 'MM') throw new Error('Not a TIFF file');
  const le = order === 'II';
  const magic = view.getUint16(2, le);
  if (magic === 43) throw new Error('BigTIFF is not supported');
  if (magic !== 42) throw new Error('Not a TIFF file');
  const ifd = view.getUint32(4, le);
  const count = view.getUint16(ifd, le);
  const tags = new Map<number, number[] | string>();
  for (let i = 0; i < count; i++) {
    const at = ifd + 2 + i * 12;
    const tag = view.getUint16(at, le),
      type = view.getUint16(at + 2, le),
      n = view.getUint32(at + 4, le);
    const size = TYPE_BYTES[type];
    if (!size) continue;
    const offset = size * n <= 4 ? at + 8 : view.getUint32(at + 8, le);
    if (type === 2) {
      tags.set(tag, String.fromCharCode(...bytes.subarray(offset, offset + n)).replace(/\0+$/, ''));
      continue;
    }
    const values: number[] = [];
    for (let k = 0; k < n; k++) {
      const o = offset + k * size;
      values.push(
        type === 3
          ? view.getUint16(o, le)
          : type === 4
            ? view.getUint32(o, le)
            : type === 12
              ? view.getFloat64(o, le)
              : type === 11
                ? view.getFloat32(o, le)
                : type === 5
                  ? view.getUint32(o, le) / view.getUint32(o + 4, le)
                  : bytes[o]!,
      );
    }
    tags.set(tag, values);
  }
  return { le, tags };
}

/** TIFF LZW (MSB-first codes, 9 to 12 bits, the code width growing one code early). Each table
 * entry is a stretch of the output already written: the previous entry plus one byte. */
export function lzwDecode(input: Uint8Array, size: number): Uint8Array {
  // Room for one more string than `size`, so the copies need no bounds checks.
  const out = new Uint8Array(size + 4097);
  const start = new Int32Array(4096),
    length = new Int32Array(4096);
  const total = input.length * 8;
  const byte = (i: number) => (i < input.length ? input[i]! : 0);
  let pos = 0,
    bit = 0,
    width = 9,
    next = 258,
    prevAt = -1,
    prevLength = 0;
  while (bit + width <= total && pos <= size) {
    const i = bit >> 3;
    const code =
      (((byte(i) << 16) | (byte(i + 1) << 8) | byte(i + 2)) >> (24 - (bit & 7) - width)) &
      ((1 << width) - 1);
    bit += width;
    if (code === 257) break;
    if (code === 256) {
      width = 9;
      next = 258;
      prevAt = -1;
      continue;
    }
    const at = pos;
    let n: number;
    if (code < 256) {
      out[pos] = code;
      n = 1;
    } else if (code < next) {
      const s = start[code]!;
      n = length[code]!;
      for (let k = 0; k < n; k++) out[at + k] = out[s + k]!;
    } else if (code === next && prevAt >= 0) {
      // The string not yet in the table: the previous one plus its own first byte.
      n = prevLength + 1;
      for (let k = 0; k < prevLength; k++) out[at + k] = out[prevAt + k]!;
      out[at + prevLength] = out[prevAt]!;
    } else throw new Error(`LZW: code ${code} before its table entry`);
    pos = at + n;
    if (prevAt >= 0 && next < 4096) {
      start[next] = prevAt;
      length[next] = prevLength + 1;
      next++;
      if (next >= (1 << width) - 1 && width < 12) width++;
    }
    prevAt = at;
    prevLength = n;
  }
  return out.subarray(0, size);
}

/**
 * The first image's layout and placement, nothing decoded. The placement is read as pixel
 * centres: a PixelIsArea tiepoint (the default) is the top-left corner of the first pixel, a
 * PixelIsPoint one its centre.
 */
export function geoTiffHeader(bytes: Uint8Array) {
  const { le, tags } = readTags(bytes);
  const num = (tag: number, fallback?: number): number => {
    const v = tags.get(tag);
    if (Array.isArray(v) && v.length) return v[0]!;
    if (fallback === undefined) throw new Error(`TIFF: tag ${tag} missing`);
    return fallback;
  };
  const list = (tag: number) => {
    const v = tags.get(tag);
    if (!Array.isArray(v)) throw new Error(`TIFF: tag ${tag} missing`);
    return v;
  };
  const width = num(256),
    height = num(257);
  const bits = num(258, 1),
    format = num(339, 1),
    samples = num(277, 1),
    compression = num(259, 1),
    predictor = num(317, 1),
    planar = num(284, 1);
  // One band is laid out the same in either planar configuration (Bavaria's tiles say 2).
  if (bits !== 32 || format !== 3 || samples !== 1 || (planar !== 1 && planar !== 2))
    throw new Error(
      `TIFF: only one band of 32-bit floats is supported (bits ${bits}, format ${format}, samples ${samples})`,
    );
  if (![1, 5, 8, 32946].includes(compression))
    throw new Error(`TIFF: compression ${compression} is not supported`);
  if (![1, 2, 3].includes(predictor)) throw new Error(`TIFF: predictor ${predictor} unknown`);

  const scale = list(33550),
    tie = list(33922);
  if (tie[0] !== 0 || tie[1] !== 0) throw new Error('TIFF: the tiepoint must be at pixel 0, 0');
  const keys = tags.get(34735);
  let pixelIsPoint = false;
  if (Array.isArray(keys))
    for (let k = 4; k + 3 < keys.length; k += 4)
      if (keys[k] === 1025 && keys[k + 1] === 0) pixelIsPoint = keys[k + 3] === 2;
  const dx = scale[0]!,
    dy = -scale[1]!;
  const half = pixelIsPoint ? 0 : 0.5;
  const noDataText = tags.get(42113);
  const noData = typeof noDataText === 'string' && noDataText.trim() ? Number(noDataText) : null;
  const tiled = tags.has(322);
  return {
    le,
    width,
    height,
    compression,
    predictor,
    x0: tie[3]! + half * dx,
    y0: tie[4]! + half * dy,
    dx,
    dy,
    noData,
    blockW: tiled ? num(322) : width,
    blockH: tiled ? num(323) : num(278, height),
    tiled,
    offsets: list(tiled ? 324 : 273),
    counts: list(tiled ? 325 : 279),
  };
}

/** The first image of a GeoTIFF as heights, or the part of it in `window` (only the strips or
 * tiles it touches are decoded). */
export function readGeoTiff(bytes: Uint8Array, window?: PixelWindow): GeoTiffRaster {
  const { le, width, height, compression, predictor, x0, y0, dx, dy, noData, ...layout } =
    geoTiffHeader(bytes);
  const { blockW, blockH, tiled, offsets, counts } = layout;
  const win = window ?? { col0: 0, row0: 0, col1: width, row1: height };
  const col0 = Math.max(0, win.col0),
    row0 = Math.max(0, win.row0),
    col1 = Math.min(width, win.col1),
    row1 = Math.min(height, win.row1);
  if (col1 <= col0 || row1 <= row0) throw new Error('TIFF: the window holds no pixels');
  const outW = col1 - col0,
    outH = row1 - row0;
  const values = new Float32Array(outW * outH);

  const across = Math.ceil(width / blockW);
  for (let by = Math.floor(row0 / blockH); by * blockH < row1; by++)
    for (let bx = Math.floor(col0 / blockW); bx * blockW < col1; bx++) {
      const index = by * across + bx;
      const rows = tiled ? blockH : Math.min(blockH, height - by * blockH);
      const size = blockW * rows * 4;
      const raw = bytes.subarray(offsets[index]!, offsets[index]! + counts[index]!);
      const block =
        compression === 1
          ? raw.slice()
          : compression === 5
            ? lzwDecode(raw, size)
            : unzlibSync(raw);
      if (block.length < size)
        throw new Error(`TIFF: block ${index} has ${block.length} bytes, expected ${size}`);
      const floats = unpredict(block, blockW, rows, predictor, le);
      for (let r = 0; r < rows; r++) {
        const row = by * blockH + r;
        if (row < row0 || row >= row1) continue;
        for (let c = 0; c < blockW; c++) {
          const col = bx * blockW + c;
          if (col < col0 || col >= col1) continue;
          values[(row - row0) * outW + (col - col0)] = floats[r * blockW + c]!;
        }
      }
    }
  return {
    width: outW,
    height: outH,
    x0: x0 + col0 * dx,
    y0: y0 + row0 * dy,
    dx,
    dy,
    noData,
    values,
  };
}

/** A decoded block's floats, the predictor undone row by row. */
function unpredict(
  block: Uint8Array,
  w: number,
  rows: number,
  predictor: number,
  le: boolean,
): Float32Array {
  const out = new Float32Array(w * rows);
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
  if (predictor === 3) {
    // Each row: its bytes differenced one by one, laid out most significant byte first per plane.
    const row = new Uint8Array(w * 4);
    const u32 = new Uint32Array(out.buffer);
    for (let r = 0; r < rows; r++) {
      row.set(block.subarray(r * w * 4, (r + 1) * w * 4));
      for (let i = 1; i < row.length; i++) row[i] = (row[i]! + row[i - 1]!) & 255;
      for (let c = 0; c < w; c++)
        u32[r * w + c] =
          ((row[c]! << 24) | (row[w + c]! << 16) | (row[2 * w + c]! << 8) | row[3 * w + c]!) >>> 0;
    }
    return out;
  }
  const u32 = new Uint32Array(out.buffer);
  for (let r = 0; r < rows; r++) {
    let acc = 0;
    for (let c = 0; c < w; c++) {
      const v = view.getUint32((r * w + c) * 4, le);
      // Horizontal differencing works on the samples' bits as 32-bit integers.
      acc = predictor === 2 ? (acc + v) >>> 0 : v;
      u32[r * w + c] = acc;
    }
  }
  return out;
}
