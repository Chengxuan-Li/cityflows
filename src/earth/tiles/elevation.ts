/** How high the ground lies: Mapterhorn's tiles, open elevation data of many surveys as pictures that
 * anyone may read without a key. The whole world to zoom 12 (Copernicus GLO-30, 30 m) and where a
 * country gives its own survey away on to 17. Where the finer tiles end, this makes them from the coarser
 * ones, so that the map finds one at every place. No DOM: it runs in a worker. */
import type { CoarseId } from '../page/footprint';
import { BadStatus, Host, Kept, netDefaults, type NetOptions } from './net';

const ELEVATION_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';

/** The map's source, which the page answers itself (`fetchElevation`), by this protocol. The finest is 3 m
 * to a point in central Europe and 5 m at the equator: finer ones are four times as many for kerbs. */
export const ELEVATION = {
  protocol: 'elevation',
  minzoom: 8,
  maxzoom: 14,
  tileSize: 512,
  encoding: 'terrarium',
} as const;
/** To this zoom there is a tile of every place. */
const WHOLE_Z = 12;

/** Metres above the sea, as the tiles' red, green and blue have them (Terrarium). */
export const heightOf = (red: number, green: number, blue: number) =>
  red * 256 + green + blue / 256 - 32768;

export function heightsOf(rgba: Uint8ClampedArray) {
  const heights = new Float32Array(rgba.length / 4);
  for (let i = 0; i < heights.length; i++)
    heights[i] = heightOf(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
  return heights;
}
export function pictureOf(heights: Float32Array) {
  const rgba = new Uint8ClampedArray(heights.length * 4);
  heights.forEach((height, i) => {
    const whole = Math.round((height + 32768) * 256);
    rgba.set([whole >> 16, (whole >> 8) & 255, whole & 255, 255], i * 4);
  });
  return rgba;
}

/** A quarter of a tile as a tile of the next zoom: `east` and `south` are 0 or 1. A point's place is its
 * north-west corner, as the map reads them, so every other one is a point of the coarse tile. */
export function quarterOf(heights: Float32Array, side: number, east: number, south: number) {
  const out = new Float32Array(side * side);
  const at = (x: number, y: number) =>
    heights[Math.min(y, side - 1) * side + Math.min(x, side - 1)]!;
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const [px, py] = [(east * side + x) / 2, (south * side + y) / 2];
      const [x0, y0, x1, y1] = [Math.floor(px), Math.floor(py), Math.ceil(px), Math.ceil(py)];
      out[y * side + x] = (at(x0, y0) + at(x1, y0) + at(x0, y1) + at(x1, y1)) / 4;
    }
  return out;
}

const parentOf = ({ z, x, y }: CoarseId): CoarseId => ({ z: z - 1, x: x >> 1, y: y >> 1 });

/** The heights of a tile, row by row from the north, and how many there are to a row. */
export interface Heights {
  heights: Float32Array;
  side: number;
}
export type Decode = (picture: ArrayBuffer) => Promise<Heights>;
const decodeHere: Decode = async (picture) => {
  // Numbers, not colours: nothing may change them.
  const image = await createImageBitmap(new Blob([picture]), {
    ...{ colorSpaceConversion: 'none', premultiplyAlpha: 'none' },
  });
  const { width: side } = image;
  const canvas = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true })!;
  canvas.drawImage(image, 0, 0);
  image.close();
  return { heights: heightsOf(canvas.getImageData(0, 0, side, side).data), side };
};

/** A tile as it was served, or the heights it was made of. */
export type ElevationTile = ArrayBuffer | Heights;

export class Elevation {
  readonly host: Host;
  /** What is not there is no failure here, and is not asked for twice. */
  private readonly fineHost: Host;
  private readonly pictures = new Kept<ArrayBuffer | undefined>(24);
  private readonly heights: Kept<Heights>;
  private readonly none = new Set<string>();

  constructor(
    net: NetOptions = netDefaults,
    private readonly decode: Decode = decodeHere,
    /** So many tiles stay taken apart, a megabyte each. */
    keep = 6,
  ) {
    this.heights = new Kept(keep);
    this.host = new Host(net);
    this.fineHost = new Host({ ...net, pausesMs: [] });
  }

  get requests() {
    return this.host.requests + this.fineHost.requests;
  }
  get bytes() {
    return this.host.bytes + this.fineHost.bytes;
  }

  async read(tile: CoarseId, signal?: AbortSignal): Promise<ElevationTile> {
    const picture = await this.picture(tile, signal);
    // Who asks takes it away.
    return picture ? picture.slice(0) : this.heightsIn(tile, signal);
  }

  /** As it is served; undefined where no survey is as fine. */
  private async picture(tile: CoarseId, signal?: AbortSignal): Promise<ArrayBuffer | undefined> {
    const { z, x, y } = tile;
    const key = `${z}/${x}/${y}`;
    for (let up = tile; up.z > WHOLE_Z; up = parentOf(up))
      if (this.none.has(`${up.z}/${up.x}/${up.y}`)) return undefined;
    return this.pictures.get(
      key,
      async (stop) => {
        const url = ELEVATION_URL.replace('{z}', `${z}`)
          .replace('{x}', `${x}`)
          .replace('{y}', `${y}`);
        try {
          return await (z > WHOLE_Z ? this.fineHost : this.host).read(url, stop);
        } catch (error) {
          if (z <= WHOLE_Z || !(error instanceof BadStatus && error.status === 404)) throw error;
          this.none.add(key);
          return undefined;
        }
      },
      signal,
    );
  }

  /** The same as numbers. Who asks shares them. */
  heightsIn(tile: CoarseId, signal?: AbortSignal): Promise<Heights> {
    return this.heights.get(
      `${tile.z}/${tile.x}/${tile.y}`,
      async (stop) => {
        const picture = await this.picture(tile, stop);
        if (picture) return this.decode(picture);
        const { heights, side } = await this.heightsIn(parentOf(tile), stop);
        return { heights: quarterOf(heights, side, tile.x & 1, tile.y & 1), side };
      },
      signal,
    );
  }
}
