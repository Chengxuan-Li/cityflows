// Prototype (not for main): how much the tiles may hold, what goes when they hold more, and how
// much joins the scene in one frame. Learned from Frankfurt's budgets (src/tiled/view3d.ts and the
// loader of src/tiled/tiles.ts on claude/a2-round2). Counts bytes; knows nothing of three.js.
import type { Level } from './select';

/** The levels that share a budget. */
export type Group = 'N' | 'L1' | 'coarse';
export const groupOf = (level: Level): Group =>
  level === 'N' ? 'N' : level === 'L1' || level === 'L1-plain' ? 'L1' : 'coarse';

/** Bytes the tiles of a group may hold: geometry and textures, as the GPU has them. */
export const BUDGET_BYTES: Readonly<Record<Group, number>> = { N: 300e6, L1: 300e6, coarse: 120e6 };

/** What a tile is taken to hold before any of its level is held. `N`: a town's (the bench found 4 MB
 * on farmland to 296 MB at Zurich main station). `L1`: a 2048 px picture with its smaller copies,
 * 22 MB, and 13 to 17 MB of a town's buildings; plain, a 1024 px one, 6 MB, and up to 9 MB. Coarse: a
 * 256 px picture and a ground of 64 by 64 cells, with some boxes at `L2`. */
const EXPECTED_BYTES: Readonly<Record<Level, number>> = {
  N: 150e6,
  L1: 36e6,
  'L1-plain': 10e6,
  L2: 0.8e6,
  L3: 0.6e6,
  L4: 0.6e6,
  L5: 0.6e6,
};

/** The most the factor can be; 1 is no change. */
const FACTOR_MOST = 8;
/** The factor goes by steps of a tenth, so that where it comes to rest does not hang on where it
 * came from. */
const FACTOR_STEP = 1.1;
const STEPS = Math.ceil(Math.log(FACTOR_MOST) / Math.log(FACTOR_STEP));
const factorAt = (step: number) => Math.min(FACTOR_MOST, FACTOR_STEP ** step);
/** While the camera moves the factor comes down only once the wanted bytes are under this share of
 * the budget, a step a selection, so that it does not swing. */
const SLACK = 0.6;

/** Tiles whose sizes are remembered after they are let go. */
const REMEMBERED = 1000;

export interface BudgetTile {
  /** Names what is held; the same tile at two levels has two keys. */
  key: string;
  level: Level;
}

interface Held {
  level: Level;
  bytes: number;
  /** It is still being made, and this much is here of what it will be. */
  soFar?: number;
}

/** What is held, by key, the least recently wanted first. */
export class Budget {
  private readonly tiles = new Map<string, Held>();
  /** What each tile came to, kept when it is let go: a tile dropped for its size must not be taken
   * for a lighter one, wanted again and built again. Of one that was stopped, what had come of it if that
   * was more than expected; never what was only expected. */
  private readonly sizes = new Map<string, number>();
  private wanted: readonly BudgetTile[] = [];
  /** The keys that must stay: those wanted, and those drawn until the wanted ones are ready. */
  private kept = new Set<string>();
  /** Of the factor (`factorAt`). */
  private step = 0;
  /** This factor was too little for the view as it is, 0 if none was: without it the factor would
   * come down, find the view too heavy and go up again, for ever. */
  private failed = 0;

  constructor(private readonly limits = BUDGET_BYTES) {}

  /** The factor for the next selection, 1 to 8: it multiplies the error a tile may have on screen,
   * so that fewer and coarser tiles are wanted. */
  get factor() {
    return factorAt(this.step);
  }

  /** A selection was made with `factor`: what it wants, the most important first, and the keys of
   * tiles that are still drawn although not wanted. Call it once for each selection, since the
   * factor is corrected by what the selection came to. `rests`: the camera stands, and the factor
   * comes down by `rest` alone. Returns the keys to let go of. */
  want(tiles: readonly BudgetTile[], drawn: Iterable<string> = [], rests = false): string[] {
    this.wanted = tiles;
    this.kept = new Set(drawn);
    for (const { key } of tiles) this.kept.add(key);
    // The most important is the most recently wanted.
    for (const key of [...this.kept].reverse()) {
      const held = this.tiles.get(key);
      if (!held) continue;
      this.tiles.delete(key);
      this.tiles.set(key, held);
    }
    this.steer(rests);
    return this.evict();
  }

  /** While the camera stands: takes the least factor that fits the view, found by trying.
   * `selected`: what would be wanted with a factor. */
  rest(selected: (factor: number) => readonly BudgetTile[]) {
    const fits = (step: number) => this.shareOf(selected(factorAt(step))) <= 1;
    let least = 0;
    while (least < this.step && factorAt(least) <= this.failed) least++;
    // Too much as it is: `want` sees to it.
    if (least === this.step || !fits(this.step)) return;
    while (least < this.step) {
      const middle = (least + this.step) >> 1;
      if (fits(middle)) this.step = middle;
      else {
        this.failed = factorAt(middle);
        least = middle + 1;
      }
    }
  }

  /** A tile came to hold `bytes` in all, or its bytes changed. `soFar`: it is still being made, and
   * this much of it is here; until it is all there it counts for no less than it did, or than a tile
   * of its level is expected to. Returns the keys to let go of. */
  hold(key: string, level: Level, bytes: number, soFar?: number): string[] {
    const was = this.bytesOf(key, level);
    const isMeasured = soFar === undefined || soFar > (this.sizes.get(key) ?? this.expected(level));
    this.tiles.delete(key);
    this.tiles.set(key, { level, bytes, soFar });
    if (isMeasured) {
      this.sizes.delete(key);
      this.sizes.set(key, soFar ?? bytes);
      if (this.sizes.size > REMEMBERED) this.sizes.delete(this.sizes.keys().next().value!);
    }
    // What the view comes to is known better now.
    if (this.bytesOf(key, level) !== was) this.failed = 0;
    return this.evict();
  }

  /** The view changed, a little (`share` of what failed still counts) or altogether (0): the factor
   * may be lower than the last view needed. */
  loosen(share: number) {
    this.failed *= share;
  }

  /** A tile was let go for another reason than the budget. */
  release(key: string) {
    this.tiles.delete(key);
  }

  /** Nothing is held or wanted any more: a new place. */
  clear() {
    this.tiles.clear();
    this.sizes.clear();
    this.wanted = [];
    this.kept.clear();
    this.step = this.failed = 0;
  }

  /** How many of the tiles that would get the near detail fit its budget, counted from the first
   * (`nearest`: their keys, the nearest first); at least one. The caller wants no more than these.
   * The factor does not follow their bytes: their number is a setting, so a larger factor would
   * coarsen the rest of the view and hardly lower them. `none`: those of them that will hold nothing. */
  nearLimit(nearest: readonly string[], none: ReadonlySet<string> = new Set()) {
    const expected = this.expected('N');
    let bytes = 0,
      n = 0;
    for (const key of nearest) {
      if (!none.has(key)) {
        // The first that holds anything is let through whatever it comes to.
        const first = bytes === 0;
        bytes += this.sizeOf(key, expected);
        if (bytes > this.limits.N && !first) break;
      }
      n++;
    }
    return Math.max(1, n);
  }

  /** Bytes a tile holds now. */
  held(key: string) {
    return this.tiles.get(key)?.bytes ?? 0;
  }

  /** What a tile holds or held, else what one of its level is expected to. */
  bytesOf(key: string, level: Level) {
    return this.sizeOf(key, this.expected(level));
  }

  private sizeOf(key: string, expected: number) {
    const held = this.tiles.get(key);
    if (held && held.soFar === undefined) return held.bytes;
    return Math.max(held?.soFar ?? 0, this.sizes.get(key) ?? expected);
  }

  /** Bytes by group: held, held by wanted tiles, and wanted (as last seen, or expected). */
  report() {
    const group = () => ({ held: 0, wantedHeld: 0, wanted: 0 });
    const sums = { N: group(), L1: group(), coarse: group() };
    for (const { level, bytes } of this.tiles.values()) sums[groupOf(level)].held += bytes;
    for (const { key, level } of this.wanted)
      sums[groupOf(level)].wantedHeld += this.tiles.get(key)?.bytes ?? 0;
    const wanted = this.bytesIn(this.wanted);
    for (const name of ['N', 'L1', 'coarse'] as const) sums[name].wanted = wanted[name];
    return sums;
  }

  /** What tiles come to by group, as last seen or as expected. */
  private bytesIn(tiles: readonly BudgetTile[]) {
    const sums: Record<Group, number> = { N: 0, L1: 0, coarse: 0 };
    const expected = new Map<Level, number>();
    for (const { key, level } of tiles) {
      if (!expected.has(level)) expected.set(level, this.expected(level));
      sums[groupOf(level)] += this.sizeOf(key, expected.get(level)!);
    }
    return sums;
  }

  /** What tiles come to as a share of the budget that is the tightest for them. */
  private shareOf(tiles: readonly BudgetTile[]) {
    const { L1, coarse } = this.bytesIn(tiles);
    return Math.max(L1 / this.limits.L1, coarse / this.limits.coarse);
  }

  /** The mean of the tiles of a level that are held and whole, with the table's figure as one of them. */
  private expected(level: Level) {
    let sum = EXPECTED_BYTES[level],
      n = 1;
    for (const held of this.tiles.values())
      if (held.level === level && held.soFar === undefined) {
        sum += held.bytes;
        n++;
      }
    return sum / n;
  }

  /** The wanted tiles were chosen with the factor as it is, so it is corrected, not set. Their
   * number falls with about the square of it, as the area seen at a given detail does. */
  private steer(rests: boolean) {
    const share = this.shareOf(this.wanted);
    if (share > 1) {
      this.failed = this.factor;
      const more = Math.ceil(Math.log(Math.sqrt(share)) / Math.log(FACTOR_STEP));
      this.step = Math.min(STEPS, this.step + Math.max(1, more));
    } else if (!rests && share < SLACK && this.step && factorAt(this.step - 1) > this.failed)
      this.step--;
  }

  private evict() {
    const over = this.report();
    const gone: string[] = [];
    for (const [key, { level, bytes }] of this.tiles) {
      const group = groupOf(level);
      if (over[group].held <= this.limits[group] || this.kept.has(key)) continue;
      over[group].held -= bytes;
      this.tiles.delete(key);
      gone.push(key);
    }
    return gone;
  }
}

/** Bytes that may join the scene in one frame: the first frame that draws a buffer or a picture
 * waits for it to reach the GPU. */
export const STAGE_GEOMETRY_BYTES = 6e6;
export const STAGE_TEXTURE_BYTES = 8e6;

/** Bytes of a square RGBA texture on the GPU, with its smaller copies (mipmaps) or without. */
export const textureBytes = (px: number, mipmaps = true) => px * px * 4 * (mipmaps ? 4 / 3 : 1);

/** Something that joins the scene in one go: a mesh, or a tile's picture. */
export interface Piece {
  /** The tile it belongs to, by the caller's key. */
  key: string;
  geometry: number;
  textures: number;
}

/** What is made and waits to join the scene, in the order it came. */
export class Staging<P extends Piece = Piece> {
  private waiting: P[] = [];

  get size() {
    return this.waiting.length;
  }

  add(piece: P) {
    this.waiting.push(piece);
  }

  /** The pieces that join in this frame, within both caps. One that is larger than a cap could
   * never join within it: it has a frame of its own. */
  frame(): P[] {
    let geometry = 0,
      textures = 0,
      n = 0;
    for (const piece of this.waiting) {
      geometry += piece.geometry;
      textures += piece.textures;
      if (n && (geometry > STAGE_GEOMETRY_BYTES || textures > STAGE_TEXTURE_BYTES)) break;
      n++;
    }
    return this.waiting.splice(0, n);
  }

  /** Takes out the pieces of a tile that is let go, for the caller to dispose of. */
  drop(key: string): P[] {
    const gone = this.waiting.filter((piece) => piece.key === key);
    this.waiting = this.waiting.filter((piece) => piece.key !== key);
    return gone;
  }
}
