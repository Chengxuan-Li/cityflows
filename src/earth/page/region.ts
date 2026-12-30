/** The rules of the region under the middle of the view, before a place is chosen: for the look of
 * its towns from afar. */
import type { Rules } from '../contract';
import type { Where } from '../tiles';
import type { rulesFor } from '../rules/regional';
import { awayKm } from './arrival';

/** From this zoom on a region fills enough of the view to have one look. */
export const REGION_ZOOM = 7.5;
/** It is asked for again after so much of the view's width, which is this many km at zoom 8. */
const AGAIN_KM = 60;

interface Options {
  countryAt(lon: number, lat: number): Promise<Where>;
  regional(): Promise<{ rulesFor: typeof rulesFor }>;
  onRules(rules: Rules): void;
}

export class Region {
  private at?: { lon: number; lat: number };
  private version?: string;
  private asked = 0;

  constructor(private readonly options: Options) {}

  look(view: { lon: number; lat: number; zoom: number }) {
    if (view.zoom < REGION_ZOOM) return;
    const step = Math.max(3, AGAIN_KM * 2 ** (8 - view.zoom));
    if (this.at && awayKm(this.at, view) < step) return;
    this.at = { lon: view.lon, lat: view.lat };
    void this.ask(++this.asked, this.at);
  }

  /** The visitor is on the way to a place: its region's towns are what comes into view. */
  goTo(at: { lon: number; lat: number }, known?: Where) {
    this.at = { lon: at.lon, lat: at.lat };
    void this.ask(++this.asked, this.at, known?.country ? known : undefined);
  }

  private async ask(mine: number, at: { lon: number; lat: number }, known?: Where) {
    const { countryAt, regional, onRules } = this.options;
    try {
      const [{ country, subdivision }, sets] = await Promise.all([
        known ?? countryAt(at.lon, at.lat),
        regional(),
      ]);
      if (mine !== this.asked || !country) return;
      const rules = sets.rulesFor(country, subdivision, undefined, at);
      if (rules.version === this.version) return;
      this.version = rules.version;
      onRules(rules);
    } catch {
      // The next look asks again.
      if (mine === this.asked) this.at = undefined;
    }
  }
}
