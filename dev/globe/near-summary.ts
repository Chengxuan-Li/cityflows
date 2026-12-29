// Prototype (not for main): what the buildings of a near detail need of its streets (near-buildings.ts).
// near-live.ts makes it of an imported city.
import type { Vec2 } from '../../src/geo/vec2';
import type { WalkGraph } from '../../src/network/walk';
import type { Terrain } from '../../src/render3d/terrain';
import type { City, ContextFeature } from '../../src/schema/city';
import type { Region } from './units';

/** Of a block, in its own frame but for the region. */
export interface Summary {
  /** Where that frame lies (near-part.ts `placeOf`): the import laid it out. */
  geo: Pick<NonNullable<City['geo']>, 'origin' | 'scale'>;
  country?: City['country'];
  /** The ground that was read, in units: which buildings beside the tile count hangs on it. */
  region: Region;
  /** The ground as the streets graded it. Buildings read its heights, and none of its patches. */
  terrain: Terrain;
  /** The centre lines of the streets. */
  lines: readonly (readonly Vec2[])[];
  /** The mapped land, without the buildings, in its order. */
  land: readonly ContextFeature[];
  /** Roofs on posts that stand over a footbridge, by their ref: how high the app raises them, metres. */
  canopies: ReadonlyMap<string, number>;
  /** What is cut from the ground near a cliff besides the buildings: water, and what is opened for rails. */
  cuts: readonly Vec2[][][];
  /** The mapped paths that end at an elevator. */
  walks: readonly Pick<WalkGraph['links'][number], 'line' | 'layer'>[];
  /** Whether the block has rails, and an airport. */
  rail: boolean;
  airport: boolean;
}
