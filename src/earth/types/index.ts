/** Building types (docs/building-types.md): what is known of a building, which type it gets, and how
 * that type looks. */
import type { ContextAreaFeature } from '../../schema/city';
import type { BuildingFacts } from './facts';

export type { BuildingFacts } from './facts';

/** A building with what the reader measured of it, and the id of the type it was given. */
export type TypedBuilding = ContextAreaFeature & { facts?: BuildingFacts; type?: string };
