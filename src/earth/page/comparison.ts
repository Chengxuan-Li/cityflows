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

/** After this long the comparison is shown though some tiles are not there yet. */
const PATIENCE_MS = 10_000;
/** The town "before" is built ahead when nothing has changed for this long. */
const REST_MS = 500;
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
  /** A new loader of tiles under these rules, that builds each once, at the level it is to have. */
  stream(own: Rules): Stream;
  camera(): Camera;
  /** Whether "before" is built as soon as the rules differ, before it is asked for. */
  ahead: boolean;
  /** `state`, `own` or `possible` is another one now. */
  onNews(): void;
}

export class Comparison {
  /** `preparing`: the town "before" is asked for and not all there. */
  state: 'off' | 'preparing' | 'on' = 'off';
  own?: Rules;
  /** The visitor's rules, while they differ from the place's own: then there is a difference to
   * show. */
  private changed?: Rules;
  private at = 0.5;
  private before?: Side;
  private stream?: Stream;
  private late = false;
  private patience?: ReturnType<typeof setTimeout>;
  private again?: ReturnType<typeof setTimeout>;
  private rest?: ReturnType<typeof setTimeout>;
  /** The visitor closed the comparison of these rules: it is not built ahead once more. */
  private closed = false;
  /** The rules that each tile on screen was built with. */
  private readonly drawn = new Map<string, string>();
  private pending = 1;

  constructor(private readonly options: Options) {}

  get possible() {
    return !!this.changed;
  }

  /** The place's own rules, and the visitor's while they differ: without both, or in another
   * place, there is nothing to compare. */
  setRules(own?: Rules, changed?: Rules) {
    this.changed = own && changed;
    if (!this.changed || own!.version !== this.own?.version) {
      this.end();
      this.closed = false;
    }
    this.own = own;
    this.buildAhead();
    this.options.onNews();
  }

  toggle() {
    if (this.state !== 'off') {
      this.end();
      this.closed = true;
    } else if (this.changed) {
      this.state = 'preparing';
      this.patience = setTimeout(() => {
        this.late = true;
        this.look();
      }, PATIENCE_MS);
      this.build();
      this.look();
    }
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
  heard({ added, rebuilt, dropped }: StreamChange) {
    for (const tile of dropped) this.drawn.delete(tileKey(tile));
    for (const { tile, rules } of [...added, ...rebuilt]) this.drawn.set(tileKey(tile), rules);
    this.buildAhead();
  }

  /** Builds "before" unseen, once the town on screen stands as the visitor wants it: that goes
   * first. */
  private buildAhead() {
    clearTimeout(this.rest);
    const { ahead, camera } = this.options;
    if (!ahead || this.closed || this.stream || !this.changed) return;
    const { version } = this.changed;
    if (tilesInView(camera()).every((tile) => this.drawn.get(tileKey(tile)) === version))
      this.rest = setTimeout(() => this.build(), REST_MS);
  }

  private build() {
    clearTimeout(this.rest);
    if (this.stream) return;
    const { open, stream, camera } = this.options;
    const before = (this.before = open());
    // It goes to the graphics card tile by tile, unseen, and not all at once when it is shown.
    before.clipTo(0, 0);
    this.stream = stream(this.own!);
    this.stream.onChange = ({ dropped, added, rebuilt, failed, pending }) => {
      for (const tile of dropped) before.remove(tile);
      for (const built of [...added, ...rebuilt]) before.add(built);
      this.pending = pending;
      if (failed.length) {
        clearTimeout(this.again);
        this.again = setTimeout(() => this.setView(camera()), AGAIN_MS);
      }
      this.look();
    };
    this.stream.setView(camera());
  }

  private end() {
    for (const timer of [this.patience, this.again, this.rest]) clearTimeout(timer);
    this.stream?.dispose();
    if (this.before) this.options.close(this.before);
    if (this.state === 'on') this.options.town.clipTo(0, 1);
    this.stream = this.before = undefined;
    this.late = false;
    this.pending = 1;
    this.at = 0.5;
    this.state = 'off';
  }

  /** Shows "before" once it is asked for and stands. */
  private look() {
    if (this.state !== 'preparing' || (this.pending && !this.late)) return;
    this.state = 'on';
    this.divide(this.at);
    this.options.onNews();
  }
}
