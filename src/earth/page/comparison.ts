/** The town under the place's own rules beside the one on screen: when it is built, shown and given
 * up. No page here: compare.ts draws the divider and the button. */
import {
  tileKey,
  type Camera,
  type Rules,
  type Stream,
  type StreamChange,
  type TileBuilt,
  type TileId,
} from '../contract';
import { tilesInView } from './footprint';

/** After this long the comparison is shown though some tiles are not at their level yet. */
const PATIENCE_MS = 10_000;
/** Tiles that failed are asked for again. */
const AGAIN_MS = 5000;

/** What draws a town (town-layer.ts). */
export interface Side {
  add(built: TileBuilt): void;
  remove(tile: TileId): void;
  /** Draws only this part of the view's width, 0 to 1 from the left. */
  clipTo(from: number, to: number): void;
}

interface Options {
  /** The town on screen, "after". */
  town: Pick<Side, 'clipTo'>;
  /** A new layer for "before", and its end. */
  open(): Side;
  close(before: Side): void;
  /** A new loader of tiles under these rules. */
  stream(own: Rules): Stream;
  camera(): Camera;
  /** `state`, `own` or `possible` is another one now. */
  onNews(): void;
}

const levelsAfter = (levels: Map<string, string>, change: StreamChange) => {
  for (const tile of change.dropped) levels.delete(tileKey(tile));
  for (const { tile, detail = 'town' } of [...change.added, ...change.rebuilt])
    levels.set(tileKey(tile), detail);
};

export class Comparison {
  /** `preparing`: the town "before" is being built, and nothing of it is shown. */
  state: 'off' | 'preparing' | 'on' = 'off';
  own?: Rules;
  /** Whether there is a difference to show. */
  possible = false;
  private at = 0.5;
  private before?: Side;
  private stream?: Stream;
  private late = false;
  private timer?: ReturnType<typeof setTimeout>;
  private again?: ReturnType<typeof setTimeout>;
  /** The level of each tile that is shown, after and before. */
  private readonly levels = new Map<string, string>();
  private readonly levelsBefore = new Map<string, string>();
  private readonly failed = new Set<string>();
  private pending = 1;

  constructor(private readonly options: Options) {}

  /** The place's own rules, and the visitor's while they differ: without both, or in another
   * place, there is nothing to compare. */
  setRules(own?: Rules, changed?: Rules) {
    const possible = !!own && !!changed;
    if (!possible || own.version !== this.own?.version) this.end();
    this.own = own;
    this.possible = possible;
    this.options.onNews();
  }

  toggle() {
    if (this.state !== 'off') this.end();
    else if (this.possible) this.begin(this.own!);
    this.options.onNews();
  }

  /** Puts the divider at a part of the view's width. */
  divide(at: number) {
    this.at = at;
    if (this.state !== 'on') return;
    this.before!.clipTo(0, at);
    this.options.town.clipTo(at, 1);
  }

  setView(camera: Camera) {
    this.stream?.setView(camera);
  }

  /** To be told of each change of the town on screen. */
  heard(change: StreamChange) {
    levelsAfter(this.levels, change);
    this.look();
  }

  private begin(own: Rules) {
    const { open, stream, camera } = this.options;
    this.state = 'preparing';
    this.at = 0.5;
    const before = (this.before = open());
    // It goes to the graphics card tile by tile, unseen, and not all at once when it is shown.
    before.clipTo(0, 0);
    this.stream = stream(own);
    this.stream.onChange = (change) => {
      for (const tile of change.dropped) before.remove(tile);
      for (const built of [...change.added, ...change.rebuilt]) {
        before.add(built);
        this.failed.delete(tileKey(built.tile));
      }
      levelsAfter(this.levelsBefore, change);
      this.pending = change.pending;
      for (const { tile } of change.failed) this.failed.add(tileKey(tile));
      if (change.failed.length) {
        clearTimeout(this.again);
        this.again = setTimeout(() => this.setView(camera()), AGAIN_MS);
      }
      this.look();
    };
    this.stream.setView(camera());
    this.timer = setTimeout(() => {
      this.late = true;
      this.look();
    }, PATIENCE_MS);
  }

  private end() {
    clearTimeout(this.timer);
    clearTimeout(this.again);
    this.stream?.dispose();
    if (this.before) this.options.close(this.before);
    if (this.state === 'on') this.options.town.clipTo(0, 1);
    this.stream = this.before = undefined;
    this.levelsBefore.clear();
    this.failed.clear();
    this.late = false;
    this.pending = 1;
    this.state = 'off';
  }

  /** Shows "before" once it stands as "after" does. */
  private look() {
    if (this.state !== 'preparing' || !this.ready()) return;
    this.state = 'on';
    this.divide(this.at);
    this.options.onNews();
  }

  private ready() {
    if (this.pending) return false;
    return (
      this.late ||
      tilesInView(this.options.camera())
        .map(tileKey)
        .every(
          (key) =>
            !this.levels.has(key) ||
            this.failed.has(key) ||
            this.levels.get(key) === this.levelsBefore.get(key),
        )
    );
  }
}
