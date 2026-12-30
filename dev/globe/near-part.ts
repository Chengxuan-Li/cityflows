// Prototype (not for main): the parts of a near detail, and the bench on which a block's are made: its
// stages timed, its surfaces cut at its edge, its layers packed. The two halves of the work share it: that
// of the streets (detail.ts), which needs the imported city, and that of the buildings and all else that goes
// by them (near-local.ts), which does not.
import { Mesh, type BufferGeometry, type Material, type Object3D } from 'three';
import type { Vec2 } from '../../src/geo/vec2';
import type { City } from '../../src/schema/city';
import type { LaneStreet } from './lanes';
import type { OsmCounts } from './osm';
import { lonLatToUnit, toLocal, type TileFrame } from './overture';
import { Packer, type LayerSize, type PackedLayer } from './pack';
import { cutObject } from './quarters';
import { boxOf, boxOfUnit, holds, settled } from './units';

/** The layers of a tile's detail, in the order they are listed and switched. They are made and sent so too,
 * but that the first part of the bridges and the rail go before the buildings, as all that is made without
 * one, and the second part of the decor right after them. */
export const detailLayers = [
  'streets',
  'ground',
  'buildings',
  'water',
  'trees',
  'bridges',
  'rail',
  'greenery',
  'airport',
  'decor',
] as const;
export type DetailLayer = (typeof detailLayers)[number];

export interface DetailStats {
  ok: boolean;
  /** Why there is no detail, or what a layer failed with. */
  errors: string[];
  /** How many of `errors` say what was left out because the importer stops on these facts: it does so
   * each time, and the near detail is as whole as it can be if all of them do. Counted where they are
   * made, since two errors can read alike and only one of them last. */
  lasting?: number;
  /** What its own summary has past a limit for those of a host (near-limits.ts), each once: which list, how much,
   * and the limit. No error: it is built whole, but it can have no street pack. */
  past?: string[];
  /** Milliseconds a stage, named `layer: what`. Of quarters, the sum. No stage counts what another
   * one within it does, and what is in none is `core: the rest`, so together they are all the work. */
  stages: Record<string, number>;
  sizes: Record<string, LayerSize>;
  totalMs: number;
  osm?: OsmCounts;
  counts: Record<string, number>;
  /** The streets it was built with that a rule gave their lanes, those past the tile's edge too. */
  lanes: LaneStreet[];
}

export interface Density {
  data: Uint8Array;
  width: number;
  height: number;
  /** As `BuiltDensity.rect`, in the part's own frame. */
  rect: [number, number, number, number];
}

/** Where a part's own frame lies in the tile's: the importer centres its own, at the scale of its
 * centre's latitude. */
export interface PartPlace extends Vec2 {
  scale: number;
}

/** A layer of the near detail, made and ready to be sent. It may hold nothing. */
export interface DetailPart {
  name: DetailLayer;
  /** The block it is of, and how many there are: the tile (0 of 1), or a quarter of it (`quarterAt`). */
  block: number;
  blocks: number;
  /** The second part of its layer, which comes besides the first: of the `streets`, all but the
   * carriageway, its paint and the crossings; of the `bridges`, the footbridges; of the `decor`, what does
   * not stand by a street: masts, tanks and towers, cliffs and boulders, power lines. */
  rest?: true;
  layer: PackedLayer;
  transfer: Transferable[];
  place: PartPlace;
  /** Bytes it holds on the GPU. */
  bytes: number;
  /** With a block's buildings: it is a picture of where the tile's own stand. */
  density?: Density;
}

/** What a job makes: `layers`, and of those that are `seconds` too the second part alone. */
export interface Asked {
  layers: readonly DetailLayer[];
  seconds?: readonly DetailLayer[];
}
/** Whether it makes a layer, or the first part of it; and whether it makes a second part. */
export const firstOf = ({ layers, seconds = [] }: Asked, name: DetailLayer) =>
  layers.includes(name) && !seconds.includes(name);
export const secondOf = ({ layers }: Asked, name: DetailLayer) => layers.includes(name);

/** Where a city's own frame lies in the tile's. */
export const placeOf = (
  frame: TileFrame,
  { origin, scale }: Pick<NonNullable<City['geo']>, 'origin' | 'scale'>,
): PartPlace => ({
  ...toLocal(frame, lonLatToUnit(origin.lon, origin.lat)),
  scale: frame.scale / scale,
});
export const intoOwn =
  ({ x, y, scale }: PartPlace) =>
  (p: Vec2) => ({ x: (p.x - x) / scale, y: (p.y - y) / scale });

/** The stages of a block's work: each timed, and with `attempt` one whose failure costs its layer only. */
export function timer({
  stages,
  errors,
  counts,
}: Pick<DetailStats, 'stages' | 'errors' | 'counts'>) {
  /** Milliseconds of the stages that ended within the one that runs. */
  let within = 0;
  const stage = <T>(name: string, work: () => T): T => {
    const start = performance.now(),
      outer = within;
    within = 0;
    try {
      return work();
    } finally {
      const ms = performance.now() - start;
      stages[name] = (stages[name] ?? 0) + ms - within;
      within = outer + ms;
    }
  };
  const failed = (name: string, error: unknown) =>
    void errors.push(`${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  return {
    stage,
    failed,
    /** What a stage took that the caller timed itself. */
    spent: (name: string, ms: number) => void (stages[name] = (stages[name] ?? 0) + ms),
    count: (name: string, n: number) => void (counts[name] = (counts[name] ?? 0) + n),
    attempt: <T>(name: string, work: () => T): T | undefined => {
      try {
        return stage(name, work);
      } catch (error) {
        return failed(name, error);
      }
    },
    /** Likewise for a generator of the app, with a pause wherever it makes one. */
    *attemptAll<T>(name: string, start: () => Generator<unknown, T>) {
      try {
        const parts = start();
        for (;;) {
          const next = stage(name, () => parts.next());
          if (next.done) return next.value;
          yield;
        }
      } catch (error) {
        return failed(name, error);
      }
    },
  };
}
export type Timer = ReturnType<typeof timer>;

/** The work that is in no stage of its own. */
const REST = 'core: the rest';
const staged = ({ stages }: DetailStats) => Object.values(stages).reduce((sum, ms) => sum + ms, 0);

/** Some steps of the work, with what they take besides their stages. */
export function* counted<T, U>(stats: DetailStats, steps: Generator<T, U>): Generator<T, U> {
  for (;;) {
    const from = performance.now(),
      before = staged(stats);
    const step = steps.next();
    stats.stages[REST] =
      (stats.stages[REST] ?? 0) + performance.now() - from - (staged(stats) - before);
    if (step.done) return step.value;
    yield step.value;
  }
}

export const newStats = (): DetailStats => ({
  ok: false,
  errors: [],
  stages: {},
  sizes: {},
  totalMs: 0,
  counts: {},
  lanes: [],
});

/** The bench of a block: the tile, or a quarter of it, whose own frame lies at `place`. */
export function benchOf(
  frame: TileFrame,
  quarter: number | undefined,
  place: PartPlace,
  stats: DetailStats,
  times: Timer,
) {
  const own = boxOfUnit(frame.tile, quarter);
  /** Into the block's own frame from the tile's, and back. */
  const toOwn = intoOwn(place);
  const toTile = (p: Vec2) => ({ x: p.x * place.scale + place.x, y: p.y * place.scale + place.y });
  /** A place in units, of a point of the block's own frame. */
  const toWorld = (p: Vec2) => {
    const { x, y } = toTile(p);
    return { x: frame.cx + x / frame.mPerUnit, y: frame.cy + y / frame.mPerUnit };
  };
  /** What stands at a place belongs to the one block that holds it. */
  const inBlock = (p: Vec2) => holds(own, settled(toWorld(p)));
  const limits = boxOf([
    toOwn(toLocal(frame, [own[0], own[1]])),
    toOwn(toLocal(frame, [own[2], own[3]])),
  ]);
  return {
    ...times,
    ...{ frame, quarter, place, own, limits, toOwn, toTile, toWorld, inBlock },
    /** For what the app draws round a camera: here for the whole block. */
    centre: toOwn(toLocal(frame, [(own[0] + own[2]) / 2, (own[1] + own[3]) / 2])),
    extent: (own[2] - own[0]) * frame.mPerUnit,
    /** Surfaces end at the block's own edge, whatever is drawn beyond it. */
    cut: <T extends Object3D>(object: T): T =>
      times.stage('core: cut at the edge', () => cutObject(object, limits, inBlock) as T),
    packing: () => {
      const packer = new Packer();
      const add = packer.add.bind(packer);
      packer.add = (...args) => times.stage('core: hand-over', () => add(...args));
      return packer;
    },
    /** A layer that is made. */
    part: (name: DetailLayer, packer: Packer): DetailPart => {
      const { layer, transfer } = times.stage('core: hand-over', () => packer.done());
      const size = layer.sizes[name];
      const total = (stats.sizes[name] ??= { objects: 0, triangles: 0, bytes: 0, skipped: 0 });
      if (size)
        for (const key of Object.keys(total) as (keyof LayerSize)[]) total[key] += size[key];
      if (!total.objects && !total.skipped) delete stats.sizes[name];
      return {
        name,
        block: quarter ?? 0,
        blocks: quarter === undefined ? 1 : 4,
        ...{ layer, transfer, place },
        bytes: size?.bytes ?? 0,
      };
    },
  };
}
export type Bench = ReturnType<typeof benchOf>;

export const meshOf = (shape: BufferGeometry, material: Material, shadow = false) => {
  const made = new Mesh(shape, material);
  made.receiveShadow = true;
  made.castShadow = shadow;
  return made;
};
