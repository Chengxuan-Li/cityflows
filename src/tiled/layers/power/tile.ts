import type { YardPart } from '../../../render/power-layout';
import type { SupportModel } from '../../../render3d/power-towers';

/** Tiled region, step 3: what a `power` tile holds (build.ts makes it, view.ts draws it). */

export const POWER = 'power';
export const YARD_PARTS: YardPart[] = ['fence', 'mesh', 'steel', 'plinth', 'transformer', 'kiosk'];

/** A support model of the tile: its key (power-layout.ts `PowerSupport.template`) and its
 * parameters. */
export interface PowerTemplate {
  key: string;
  model: SupportModel;
}

export interface PowerExtra {
  templates: PowerTemplate[];
  supports: number;
  wires: number;
  yardBoxes: number;
}
