// Gridded heights in a projected metre frame (UTM easting/northing), shared by the official
// state terrain models: a Golden Software Binary Grid reader and a block-averaged mosaic with
// bilinear sampling. Any reader that yields cell centres and heights can feed the mosaic.

/** Grid nodes at `x0 + c * dx`, `y0 + r * dy`; values row-major, row 0 the southernmost. */
export interface MetreRaster {
  nx: number;
  ny: number;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  values: Float32Array;
}

/** No data: the Surfer blank (1.70141e38) and the -9999 of the product sheets. */
export const isNoData = (h: number) => !Number.isFinite(h) || h > 1e37 || h <= -9999;

/**
 * Golden Software Surfer 6 binary grid ("DSBB"): int16 nx, ny; doubles xlo, xhi, ylo, yhi, zlo,
 * zhi; then nx × ny float32, rows from ylo (south) to yhi (north). The x and y limits are the
 * outermost node (cell-centre) coordinates. All little-endian.
 */
export function parseGsbg(bytes: Uint8Array): MetreRaster {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = String.fromCharCode(...bytes.subarray(0, 4));
  if (bytes.byteLength < 56 || tag !== 'DSBB') throw new Error('Not a Golden Software binary grid');
  const nx = view.getInt16(4, true),
    ny = view.getInt16(6, true);
  const [xlo, xhi, ylo, yhi] = [8, 16, 24, 32].map((offset) => view.getFloat64(offset, true)) as [
    number,
    number,
    number,
    number,
  ];
  if (nx < 1 || ny < 1 || bytes.byteLength !== 56 + 4 * nx * ny)
    throw new Error(`Binary grid ${nx} × ${ny} does not match its ${bytes.byteLength} bytes`);
  const values = new Float32Array(nx * ny);
  for (let i = 0; i < values.length; i++) values[i] = view.getFloat32(56 + 4 * i, true);
  return {
    nx,
    ny,
    x0: xlo,
    y0: ylo,
    dx: nx > 1 ? (xhi - xlo) / (nx - 1) : 0,
    dy: ny > 1 ? (yhi - ylo) / (ny - 1) : 0,
    values,
  };
}

/**
 * Square blocks of `blockM` over [e0, e1) × [n0, n1), each the mean of the valid source cells
 * whose centres fall in it. Blocks without data are NaN. Sampling is bilinear between block
 * centres; a sample whose four blocks are partly empty uses the weighted mean of the valid ones.
 */
export class BlockMosaic {
  readonly e0: number;
  readonly n0: number;
  readonly blockM: number;
  readonly cols: number;
  readonly rows: number;
  private readonly sums: Float64Array;
  private readonly counts: Uint32Array;
  private heights?: Float64Array;

  constructor(e0: number, n0: number, e1: number, n1: number, blockM: number) {
    this.e0 = e0;
    this.n0 = n0;
    this.blockM = blockM;
    this.cols = Math.round((e1 - e0) / blockM);
    this.rows = Math.round((n1 - n0) / blockM);
    this.sums = new Float64Array(this.cols * this.rows);
    this.counts = new Uint32Array(this.cols * this.rows);
  }

  add(raster: MetreRaster): void {
    const { nx, ny, x0, y0, dx, dy, values } = raster;
    for (let r = 0; r < ny; r++) {
      const row = Math.floor((y0 + r * dy - this.n0) / this.blockM);
      if (row < 0 || row >= this.rows) continue;
      for (let c = 0; c < nx; c++) {
        const col = Math.floor((x0 + c * dx - this.e0) / this.blockM),
          h = values[r * nx + c]!;
        if (col < 0 || col >= this.cols || isNoData(h)) continue;
        this.sums[row * this.cols + col]! += h;
        this.counts[row * this.cols + col]!++;
      }
    }
    this.heights = undefined;
  }

  /** Bilinear height at an easting/northing; NaN where no block nearby has data. */
  sample(e: number, n: number): number {
    if (!this.heights) {
      this.heights = new Float64Array(this.sums.length);
      for (let i = 0; i < this.sums.length; i++)
        this.heights[i] = this.counts[i] ? this.sums[i]! / this.counts[i]! : NaN;
    }
    const x = (e - this.e0) / this.blockM - 0.5,
      y = (n - this.n0) / this.blockM - 0.5;
    const col = Math.floor(x),
      row = Math.floor(y),
      dx = x - col,
      dy = y - row;
    let sum = 0,
      weight = 0;
    for (const [c, r, w] of [
      [col, row, (1 - dx) * (1 - dy)],
      [col + 1, row, dx * (1 - dy)],
      [col, row + 1, (1 - dx) * dy],
      [col + 1, row + 1, dx * dy],
    ] as const) {
      if (c < 0 || r < 0 || c >= this.cols || r >= this.rows || w === 0) continue;
      const h = this.heights[r * this.cols + c]!;
      if (Number.isNaN(h)) continue;
      sum += h * w;
      weight += w;
    }
    return weight > 0 ? sum / weight : NaN;
  }
}
