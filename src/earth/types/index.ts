/** Building types (docs/building-types.md): what is known of a building, which type it gets, and how
 * that type looks. */
import type { ContextAreaFeature } from '../../schema/city';
import type { BuildingTheme } from '../../schema';
import type { Rgb, ThemeFacade, ThemeRoof } from '../../render3d/themes';
import type { RuleRoof } from '../contract';
import type { BuildingFacts } from './facts';
import { typeFiles } from './files';
import { readType } from './read';

export type { BuildingFacts } from './facts';

/** A building with what the reader measured of it, and the id of the type it was given. */
export type TypedBuilding = ContextAreaFeature & { facts?: BuildingFacts; type?: string };

/** Numbers of something, each with its share. */
export type Shares = [value: number, share: number][];

/** Something added to a building. `share`: how many of the type have it, 0 to 1. Sizes in metres; which
 * ones a kind reads is in src/render3d/themes/parts.ts. */
export type Part = { kind: string; share: number; colour?: Rgb; [size: string]: unknown };

/** How a building looks, whatever the place: a file of `library/`, read. */
export interface BuildingType {
  id: string;
  name: string;
  author: string;
  source: string;
  licence: string;
  like?: BuildingTheme;
  facade: ThemeFacade;
  roof: ThemeRoof & {
    shapes: Partial<Record<RuleRoof, number>>;
    pitchDeg: number;
    /** The ridge runs towards the walls that touch a neighbour. */
    ridge?: 'street';
  };
  parts: Part[];
  /** Floors over the ground where neither height nor floors are mapped. */
  floors: Shares;
}

/** All types of the library, sorted by id. */
export const allTypes: readonly BuildingType[] = typeFiles
  .map(readType)
  .sort((a, b) => (a.id < b.id ? -1 : 1));
const byId = new Map(allTypes.map((type) => [type.id, type]));
export const typeNamed = (id: string | undefined) => (id === undefined ? undefined : byId.get(id));

/** The type that a building was given (`ruledBuildings`); undefined without one. */
export const typeOf = ({ type }: Pick<TypedBuilding, 'type'>): BuildingType | undefined =>
  typeNamed(type);
