/** What the page and the worker that reads tiles say to each other. */
import type { SourceState, TilesStats } from '.';
import type { TileId } from '../contract';
import type { Blocks } from '../build/blocks';
import type { CoarseId } from '../page/footprint';
import type { FarLand } from '../scene/land';
import type { Where } from './country';
import type { PackedFeatures } from './packed';

/** What the page asks for, by name: what it gives and what it gets. */
export interface Asked {
  tile: { give: TileId; get: PackedFeatures };
  first: { give: TileId; get: PackedFeatures };
  /** One building of a tile, by its ref: the tile's features are that one alone. */
  building: { give: { tile: TileId; ref: string }; get: PackedFeatures };
  /** The built ground of a coarse tile, raised; nothing where nobody has it. */
  blocks: { give: CoarseId; get: Blocks | undefined };
  /** The land cover of a tile, as a vector tile. */
  cover: { give: CoarseId; get: ArrayBuffer };
  /** The archive's towns in a tile, as a vector tile. */
  towns: { give: CoarseId; get: ArrayBuffer };
  /** How high the ground of a tile lies (elevation.ts), as a picture for the map. */
  elevation: { give: CoarseId; get: ArrayBuffer | ImageBitmap };
  /** The land round a town as far as it is seen (scene/land.ts). */
  farLand: { give: { lon: number; lat: number; reachM: number }; get: FarLand };
  country: { give: { lon: number; lat: number }; get: Where };
  warm: { give: undefined; get: undefined };
}
export type Question = keyof Asked;

export type ReadRequest =
  | { [Q in Question]: { id: number; ask: Q; give: Asked[Q]['give'] } }[Question]
  | { id: number; ask: 'stop' };

export type ReadReply =
  | { id: number; value: Asked[Question]['get']; stats: TilesStats }
  | { id: number; error: string; stats: TilesStats }
  | { source: SourceState };
