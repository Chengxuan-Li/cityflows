// Prototype (not for main): when the page is at rest, for the scripts that measure it and take its
// pictures.
import type { Flight } from './flight';
import type { Handover } from './handover';
import type { Tiles } from './tiles';
import type { View } from './view';

/** What the page is made of, as far as it may still change by itself. */
export interface Moving {
  flight: Pick<Flight, 'on'>;
  handover: Pick<Handover, 'moving'>;
  tiles: Pick<Tiles, 'pending' | 'running' | 'painting' | 'report'>;
  view: Pick<View, 'chosenLook' | 'style'> & { programs: Pick<View['programs'], 'report'> };
}

/** Every tile is drawn, in the colours of the rules in force, and every near detail in (or failed),
 * each with its own programs and its trees in their steps, and the camera, the look and the side that
 * shows are where they are to stay. */
export function settled({ flight, handover, tiles, view }: Moving): boolean {
  if (flight.on || handover.moving || view.chosenLook !== view.style) return false;
  if (tiles.pending().complete || tiles.running() || tiles.painting) return false;
  if (view.programs.report().waiting) return false;
  const { detailPending, trees } = tiles.report();
  return !detailPending && !trees.due;
}
