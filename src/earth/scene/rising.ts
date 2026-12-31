/** How the plain town comes in the place of the blocks from afar (../page/blocks-layer.ts), and goes: each
 * tile fades in over its blocks as it stands, and what lies beyond the tiles, the bare ground, the haze and
 * the sky, once they are all there. Then the scene hides the map whole. Which tiles are to stand, the
 * blocks' own hand-over says (../page/handover.ts). Pure numbers; veil.ts draws by them. */
import { tileKey, type TileId } from '../contract';
import { isNear } from '../page/handover';
import type { Drawing, Standing } from './outskirts';

/** How long a tile takes to come or go, and what lies beyond them, ms. */
const TILE_MS = 500;
const WHOLE_MS = 600;

interface Tile {
  tile: TileId;
  /** How much of it is there, 0 to 1. */
  is: number;
  /** Absent: as the zoom has it. */
  up?: boolean;
}

export interface Now {
  zoom: number;
  /** Since the step before. */
  ms: number;
  /** The scene can be drawn. */
  ready: boolean;
  /** The tiles come all in one, with what lies beyond them: in another light than that of the blocks a
   * single one would stand out. */
  together: boolean;
  /** All there will be for this view is there. */
  complete: boolean;
}

export class Rising implements Drawing {
  /** How much of what lies beyond the tiles is there, 0 to 1. */
  whole = 0;
  /** Another number after each change of what is seen. */
  version = 0;
  private near = false;
  private readonly tiles = new Map<string, Tile>();

  add(key: string, { made: { tile } }: Pick<Standing, 'made'>) {
    this.tiles.set(key, { tile, is: 0 });
    this.version++;
  }
  remove(key: string) {
    if (this.tiles.delete(key)) this.version++;
  }

  /** The hand-over wants a tile to stand, or its blocks have come back for it. */
  setUp(key: string, up: boolean) {
    const tile = this.tiles.get(key);
    if (tile) tile.up = up;
  }

  /** The tiles there are, and how much of each. */
  *standing() {
    for (const [key, { tile, is }] of this.tiles)
      yield { key, tile, risen: Math.max(is, this.whole) };
  }
  /** The same of each tile alone. */
  cells(): Iterable<{ tile: TileId; is: number }> {
    return this.tiles.values();
  }
  hasRisen = (tile: TileId) => Math.max(this.tiles.get(tileKey(tile))?.is ?? 0, this.whole) === 1;

  /** Whether any of the scene is seen. */
  get seen() {
    return this.whole > 0 || [...this.tiles.values()].some(({ is }) => is > 0);
  }

  /** Nothing is seen of it any more. */
  reset() {
    this.whole = 0;
    this.near = false;
    for (const tile of this.tiles.values()) Object.assign(tile, { is: 0, up: undefined });
    this.version++;
  }

  /** One frame; gives whether anything still changes. */
  step({ zoom, ms, ready, together, complete }: Now): boolean {
    this.near = isNear(zoom, this.near);
    let changes = false;
    const towards = (goal: boolean, is: number, took: number) => {
      if (is !== Number(goal)) changes = true;
      return goal ? Math.min(1, is + ms / took) : Math.max(0, is - ms / took);
    };
    let all = true;
    for (const tile of this.tiles.values()) {
      const up = ready && !together && (tile.up ?? this.near);
      // Under the whole scene nobody sees it come.
      tile.is = up && this.whole === 1 ? 1 : towards(up, tile.is, TILE_MS);
      all &&= tile.is === 1;
    }
    // What stands once stays while the visitor goes about the town, though new tiles come.
    const enough = this.whole === 1 || (complete && (together || all));
    this.whole = towards(ready && this.near && enough, this.whole, WHOLE_MS);
    if (changes) this.version++;
    return changes;
  }
}
