import type { Rules } from './contract';

/** How much of a building is built. `town`, where nothing is said: walls, roofs, every window, shops and
 * doors, and what stands on the roofs. `full` adds balconies, which the app draws within 400 m of the
 * camera only: they are four fifths of a dense town's triangles. `light`, for a phone: walls, roofs
 * and a band of windows a storey; nothing on the roofs. */
export type Detail = 'full' | 'town' | 'light';

/** The rules as `buildTile` reads them. */
export interface EarthRules extends Rules {
  detail?: Detail;
}

/** The app's own look. An empty list of colours and a pitch of 0 keep the generator's own. */
export const current: EarthRules = {
  version: 'current',
  name: 'current',
  defaultHeightM: 10,
  roofShape: 'mixed',
  roofPitchDeg: 0,
  roofColours: [],
  wallColours: [],
};
export const currentLight: EarthRules = { ...current, version: 'light', detail: 'light' };
export const currentFull: EarthRules = { ...current, version: 'full', detail: 'full' };
