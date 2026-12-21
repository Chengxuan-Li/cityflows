import type { MarkingThemeId } from '../../../schema';
import type { LightPlan } from './plans';

/** Tiled region, phase D (street): what the street layers' builders and views share. */

/** A `street` tile's own JSON. */
export interface StreetExtra {
  /** The place's marking theme (the signs' faces are drawn in it). */
  theme: MarkingThemeId;
  /** The sign faces' kinds (`signFaces` `k`): their rules joined with `|`. */
  signKinds: string[];
  /** The signal lamps' plans (`signalLamps` and `walkHeads` `plan`). */
  plans: LightPlan[];
}

/** The footbridges' meshes, in the order `buildFootbridgesSteps` adds them. */
export const FOOTBRIDGE_MESHES = ['deck', 'rails', 'canopy'] as const;

/** A `footbridges` tile's own JSON: each part's colour and shadow flags, as the app built them. */
export interface FootbridgesExtra {
  looks: Record<string, { color: number; cast: boolean; receive: boolean }>;
  counts?: unknown;
}
