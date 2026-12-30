/** How many buildings in view a change of the rules drew otherwise.
 *
 * It is reckoned here from the tiles themselves, not from the stream's `buildingsChanged`: that
 * sums each step of a dragged slider by itself and counts tiles kept just out of view, and the
 * stream's `pending` does not count the tiles that are being built again. */
import { tileKey, type StreamChange, type TileBuilt, type TileId } from '../contract';

type Drawn = Pick<TileBuilt, 'ids' | 'drawn' | 'rules' | 'detail'>;

interface Shown {
  now: Drawn;
  /** As it was before the change. */
  before: Drawn;
  /** The buildings that look otherwise. */
  changed: string[];
  /** The rules when the change began; none if it was not there yet. */
  began?: string;
  /** Some of it could not be compared with what stood before the change: it came later, or with
   * another level or more buildings in one build. */
  unknown?: boolean;
  /** The rules it could not be built with. */
  failed?: string;
}

const levelOf = ({ detail = 'town' }: Drawn) => detail;

/** The buildings of both that look otherwise. Those that only one has came with a fuller answer of
 * the tile, not with the rules. */
function changedIn(before: Drawn, after: Drawn) {
  const was = new Map(before.ids.map((id, i) => [id, before.drawn[i]]));
  return after.ids.filter((id, i) => was.has(id) && was.get(id) !== after.drawn[i]);
}

export class ChangeCount {
  private readonly tiles = new Map<string, Shown>();
  /** The version of the rules the tiles are to be built with; none before the first change. */
  private wanted?: string;

  /** A change begins: what stands now is what it is compared with. */
  begin() {
    for (const tile of this.tiles.values()) {
      const { now } = tile;
      Object.assign(tile, { before: now, changed: [], began: now.rules, unknown: false });
    }
  }

  /** The rules of the change so far. */
  want(version: string) {
    this.wanted = version;
  }

  /** Forgets the change. */
  clear() {
    this.wanted = undefined;
  }

  heard({ added, rebuilt, dropped, failed }: StreamChange) {
    for (const tile of dropped) this.tiles.delete(tileKey(tile));
    for (const built of [...added, ...rebuilt]) this.show(built);
    for (const { tile } of failed) {
      const shown = this.tiles.get(tileKey(tile));
      if (shown) shown.failed = this.wanted;
    }
  }

  /** The buildings changed in these tiles, those that are `seen`; whether some are still to be built
   * again, and whether there may be more than could be counted. */
  in(
    view: TileId[],
    seen: (tile: TileId, id: string) => boolean = () => true,
  ): { changed: number; counting: boolean; atLeast?: true } | undefined {
    if (this.wanted === undefined) return;
    const shown = view.flatMap((tile) => this.tiles.get(tileKey(tile)) ?? []);
    return {
      changed: view.reduce((sum, tile) => {
        const { changed = [] } = this.tiles.get(tileKey(tile)) ?? {};
        return sum + changed.filter((id) => seen(tile, id)).length;
      }, 0),
      counting: shown.some(
        ({ now, failed }) => now.rules !== this.wanted && failed !== this.wanted,
      ),
      ...(shown.some(({ unknown }) => unknown) && { atLeast: true as const }),
    };
  }

  private show({ tile, ids, drawn, rules, detail }: TileBuilt) {
    const key = tileKey(tile);
    const now: Drawn = { ids, drawn, rules, detail };
    const shown = this.tiles.get(key);
    if (!shown) {
      this.tiles.set(key, { now, before: now, changed: [], unknown: this.wanted !== undefined });
      return;
    }
    if (rules === shown.began) {
      Object.assign(shown, { now, before: now, changed: [], unknown: false });
      return;
    }
    // A fuller answer of the tile: its further buildings were never seen under the earlier rules.
    if (ids.length > shown.before.ids.length) shown.unknown = true;
    // Another level draws every building otherwise: it is compared from here on.
    const otherLevel = levelOf(shown.before) !== levelOf(now);
    if (shown.now.rules !== rules) {
      const changed = otherLevel ? [] : changedIn(shown.before, now);
      const whole = !otherLevel && shown.before.rules === shown.began;
      if (whole || changed.length > shown.changed.length) shown.changed = changed;
      if (!whole) shown.unknown = true;
    }
    if (shown.now.rules === rules || otherLevel) shown.before = now;
    shown.now = now;
  }
}
