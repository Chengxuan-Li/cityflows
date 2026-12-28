// Prototype (not for main): the shader programs of the page by look. What is to join the scene waits
// for those of the look that is drawn (warm.ts); another look is drawn once its own are ready.
import type { Material, Object3D } from 'three';
import { inTime } from './in-time';
import { WAIT_MS, type Joined, type Sample, type Warm } from './warm';

/** A part of the near detail waits this long for its programs before stand-ins draw it, milliseconds:
 * longer than a tile, whose own view is drawn meanwhile and shows more than the stand-ins would. */
export const NEAR_WAIT_MS = 10_000;

/** What joins the scene waits this long at most for the page's own start (`LookPrograms`),
 * milliseconds. */
export const START_WAIT_MS = 10_000;

/** What the tiles need to know of the programs. */
export interface Programs {
  /** Resolves when an object, with all under it, may join the scene (warm.ts `whenReady`). */
  whenReady(object: Object3D, waitMs?: number): Promise<Joined>;
  /** Before an object that was waited for is let go of. */
  forget(object: Object3D): void;
  /** An object's own material, also while a stand-in draws it. */
  materialOf(object: Object3D): Material;
  /** How many programs an object, with all under it, is drawn with. */
  programsOf(object: Object3D): number;
  report(): ReturnType<Warm['report']>;
}

/** While stand-ins are drawn a change of the look looks again after this, milliseconds. */
const LOOK_AGAIN_MS = 50;

/** Each look draws with programs of its own, so each has a `Warm`, made when it is first needed.
 * A look that was drawn once keeps its programs. */
export class LookPrograms<Look extends string> implements Programs {
  private readonly made = new Map<Look, Warm>();
  /** The last wait for an object: one that was forgotten, or asked for again, is not in it. */
  private readonly waits = new Map<Object3D, symbol>();
  private changes = 0;
  private readonly started: Promise<void>;

  /** `look`: the one that is drawn. `started`: until it resolves the page does not draw as `look`
   * says, and nothing joins; if it fails or takes too long, which is logged, things join without it. */
  constructor(
    private readonly look: () => Look,
    private readonly make: (look: Look) => Warm,
    started: Promise<unknown> = Promise.resolve(),
  ) {
    const ended = started.then(
      () => {},
      (error: unknown) => console.error('globe: the look did not start', error),
    );
    this.started = inTime(() => ended.then(() => true), START_WAIT_MS, false).then((soon) => {
      if (!soon) console.error(`globe: the look had not started after ${START_WAIT_MS} ms`);
    });
  }

  private of(look: Look) {
    let warm = this.made.get(look);
    if (!warm) this.made.set(look, (warm = this.make(look)));
    return warm;
  }

  /** Compiles the kinds of `samples` for the look that is drawn. */
  ahead(samples: readonly Sample[]) {
    return this.of(this.look()).ahead(samples);
  }

  async whenReady(object: Object3D, waitMs = WAIT_MS): Promise<Joined> {
    const wait = Symbol();
    this.waits.set(object, wait);
    const gone = () => this.waits.get(object) !== wait;
    await this.started;
    for (;;) {
      if (gone()) return 'dropped';
      const look = this.look();
      const joined = await this.of(look).whenReady(object, waitMs);
      if (gone()) return 'dropped';
      if (look === this.look()) {
        this.waits.delete(object);
        return joined;
      }
      // The look changed meanwhile: it needs those of the new one.
      this.of(look).forget(object);
    }
  }

  forget(object: Object3D) {
    this.waits.delete(object);
    for (const warm of this.made.values()) warm.forget(object);
  }

  materialOf(object: Object3D) {
    return this.of(this.look()).materialOf(object);
  }

  programsOf(object: Object3D) {
    return this.of(this.look()).programsOf(object);
  }

  report() {
    return this.of(this.look()).report();
  }

  /** Compiles what another look draws `samples` and `objects` with; `objects` gives all that is in the
   * scene or is to join it. Resolves with true when the look can be changed, at once, without a frame
   * that waits; with false if another was chosen meanwhile. */
  async change(
    look: Look,
    samples: readonly Sample[],
    objects: () => Iterable<Object3D>,
  ): Promise<boolean> {
    const change = ++this.changes;
    if (look === this.look()) return true;
    const next = this.of(look);
    await next.ahead(samples);
    const asked = new Set<Object3D>();
    for (;;) {
      if (change !== this.changes) return false;
      // A stand-in is made for the look that is drawn.
      if (this.of(this.look()).report().standIns) {
        await new Promise((done) => setTimeout(done, LOOK_AGAIN_MS));
        continue;
      }
      const fresh = [...objects()].filter((object) => !asked.has(object));
      if (!fresh.length) return true;
      for (const object of fresh) asked.add(object);
      await next.ahead(fresh.map((object) => ({ object })));
    }
  }
}
