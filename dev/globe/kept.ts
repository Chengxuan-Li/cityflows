// Prototype (not for main): what a worker keeps of the near detail that it built last, for the next edit of
// that tile: the imported and compiled city of each of its blocks (detail.ts `Core`), so that an edit of a
// roof or a height begins where the drawing does; and once the streets were done, what they left for it
// (`Left`), so that none of them is made again. Of one tile at a time, since a city is a hundred megabytes
// and more, and the page and its workers share one heap.
import type { BufferGeometry } from 'three';
import type { Vec2 } from '../../src/geo/vec2';
import type { Core } from './detail';
import { tileKey, type TileId } from './overture';
import type { Region } from './seams';

/** To a worker: the tile whose near detail it built last is not the near one any more. */
export interface ForgetMessage {
  type: 'forget';
  id: 0;
  tile: TileId;
}
export const forgetMessage = (tile: TileId): ForgetMessage => ({ type: 'forget', id: 0, tile });

/** What a city hangs on beside the lanes, which `lanesFit` compares: the facts, which are the same for a
 * tile of a release, and which of them are read. */
export interface Basis {
  tile: TileId;
  release: string;
  landCover: boolean;
  quartered: boolean;
}
const keyOf = ({ tile, release, landCover, quartered }: Basis) =>
  [tileKey(tile), release, landCover, quartered].join('|');

/** Bytes in Chromium of a corner of a line, and of a thing (a road, a crossing's node) with what else is
 * said of it. Set from what a worker's heap lost as it let go of its city, at eleven places with 9 to 240 MB:
 * within 5 % of that in towns, 8 % at an airport. */
const CORNER_BYTES = 75;
const THING_BYTES = 300;
/** And of a node of the terrain's grid, with all else that a build left there: 35 to 105 at three places
 * with 2 to 16 MB. */
const NODE_BYTES = 80;
const sizeOf = (sum: number, { geometry: { attributes, index } }: { geometry: BufferGeometry }) =>
  Object.values(attributes).reduce(
    (all, { array }) => all + array.byteLength,
    sum + (index?.array.byteLength ?? 0),
  );
/** About how much heap a city takes: reckoned from its lines, since looking at every object of it takes as
 * long as many a stage (0.2 to 0.6 s). */
function bytesOf({ city, compiled, waters, left }: Core) {
  let corners = 0,
    things = 0;
  const add = (...lines: (readonly Vec2[])[]) => {
    things++;
    for (const line of lines) corners += line.length;
  };
  for (const { surface, corridorSurface, reference } of compiled.roads)
    add(surface, reference, ...corridorSurface);
  for (const { polyline, normals } of compiled.lanes) add(polyline, normals);
  for (const { polyline } of compiled.movements) add(polyline);
  const { walk, rail, airside } = compiled;
  for (const { line } of walk.links) add(line);
  for (const { outline } of compiled.nodes) add(outline);
  for (const { line } of rail?.tracks ?? []) add(line);
  for (const { line } of airside?.edges ?? []) add(line);
  // Without a line that is worth a look.
  for (const list of [
    walk.nodes,
    compiled.parking,
    compiled.parkingSpaces,
    rail?.nodes,
    airside?.nodes,
  ])
    things += list?.length ?? 0;
  for (const feature of [...(city.context?.features ?? []), ...waters])
    if (feature.kind === 'area') add(...feature.rings);
    else if (feature.kind === 'line') add(feature.line);
  const leftBytes = left
    ? left.terrain.cols * left.terrain.rows * NODE_BYTES + (left.airside ?? []).reduce(sizeOf, 0)
    : 0;
  return corners * CORNER_BYTES + things * THING_BYTES + leftBytes;
}

/** No more is kept than this, by `bytesOf`. The most that was found, Osaka's main station, is 240 MB: with it
 * the page and its workers held 1,860 MB at most, of the 2,600 that they may. */
const MOST_BYTES = 300e6;

export class KeptCity {
  /** The tile whose near detail this worker built last, or is building. */
  private near?: { tile: string; key: string };
  /** The ground its facts were read of, for the buildings beside it. */
  private region?: Region;
  private readonly cores = new Map<number, Core>();
  /** It was more than may be kept. */
  private over = false;
  /** About how much is kept. */
  bytes = 0;

  constructor(private readonly most: number) {}

  /** The near detail of a tile begins, or is taken from the store: what is of another goes. Whether
   * something went. */
  claim(basis: Basis) {
    const key = keyOf(basis);
    if (this.near?.key === key) return false;
    const had = this.letGo();
    this.near = { tile: tileKey(basis.tile), key };
    return had;
  }

  /** Keeps a block of the tile that was claimed, in place of what is kept of it: nothing of one that was let
   * go meanwhile, and all that its tile has or nothing, since an edit mostly reaches all. What the streets
   * left (`Core.left`) is the first to go where there is no room for all: without it an edit makes the
   * streets again, without the city it imports and compiles them too. */
  keep(basis: Basis, region: Region, block: number, core: Core) {
    if (this.near?.key !== keyOf(basis) || this.over) return;
    this.drop([block]);
    this.region = region;
    this.put(block, core);
    // The block's own first: it is there anew with each build of the streets.
    for (const at of [block, ...this.cores.keys()]) {
      if (this.bytes <= this.most) return;
      const { left, ...city } = this.cores.get(at)!;
      if (!left) continue;
      this.drop([at]);
      this.put(at, city);
    }
    if (this.bytes <= this.most) return;
    this.empty();
    this.over = true;
  }

  private put(block: number, core: Core) {
    this.cores.set(block, core);
    this.bytes += bytesOf(core);
  }

  /** What is kept of these blocks of a tile, if all are: those alone, whatever is kept beside them. */
  of(basis: Basis, blocks: readonly number[]) {
    const { region } = this;
    if (this.near?.key !== keyOf(basis) || !region) return undefined;
    // A list of its own: the job that asks goes on with it, also if the tile is let go of meanwhile.
    const cores = new Map<number, Core>();
    for (const block of blocks) {
      const core = this.cores.get(block);
      if (!core) return undefined;
      cores.set(block, core);
    }
    return { region, cores };
  }

  /** Lets go of these blocks, before others are made in their place. The rest of the tile stays: an edit
   * may ask for one quarter, and the next for another. */
  drop(blocks: readonly number[]) {
    for (const block of blocks) {
      const core = this.cores.get(block);
      if (core && this.cores.delete(block)) this.bytes -= bytesOf(core);
    }
  }

  /** Lets go of what is kept, though the tile stays the one that is near. */
  private empty() {
    const had = this.cores.size > 0;
    this.cores.clear();
    this.region = undefined;
    this.bytes = 0;
    return had;
  }

  /** The tile, or whichever it is, is not the near one any more: what a job under way still makes of it is
   * not kept either. Whether something went. */
  letGo(tile?: TileId) {
    if (tile && this.near?.tile !== tileKey(tile)) return false;
    this.near = undefined;
    this.over = false;
    return this.empty();
  }
}

/** What this worker keeps, of the jobs that ask for it (job-detail.ts `keepsCity`). */
export const kept = new KeptCity(MOST_BYTES);
