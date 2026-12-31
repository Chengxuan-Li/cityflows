import { COARSE_LAYER } from './format';
import { AIRFIELD } from './layers/airfield/tile';
import { openSource, type Extension, type TileSource } from './release';

/**
 * What Frankfurt's page ships beside the tiles, registered on the shared release reader
 * (release.ts `Extension`; docs/decisions/2026-12-28-shared-basis.md, "The release"): the car
 * traffic (its manifest, core, map tiles, cells and the day's slices, at the folder layout's root),
 * the trains and trams of the day (TASK-578: `trains/index.bin.gz`, `trains/geo/<c>_<r>.bin.gz`) and
 * FRA's day (TASK-579: `airport/manifest.json`, an hour file each). Release version 2 names their
 * folders `join.traffic`, `join.trains` and `join.airport`.
 */

/** The layers whose archives open with the coarse levels besides the coarse levels themselves:
 * TASK-589's airfields, drawn at every level (a few tens of kB a pack that has an airport). The
 * page (`openA2Source`) and the packer (bench/tiles-pack.ts) pass the same set. */
export const EVERY_LEVEL: readonly string[] = [AIRFIELD];
/** The packer's set for pack-open.ts `archiveGroup`: the coarse levels and `EVERY_LEVEL`. */
export const EVERY_LEVEL_GROUP: ReadonlySet<string> = new Set([COARSE_LAYER, ...EVERY_LEVEL]);

/** TASK-584: the bytes of the trains' and the airport's files kept for the session (the 3D view's
 * `LayerViewContext.files`, which their views let go and ask for again): A2's whole day of both is
 * some 6.6 MB (the airport's 24 hours 3.1 MB, the trains' 501 geometry tiles 3.4 MB). One cache
 * holds both, its size the extensions' sum. */
export const SIDE_FILE_BYTES = 8e6;

export const TRAFFIC: Extension = {
  name: 'traffic',
  mount: '',
  // TASK-734: a day's parts by block (`parts/`, day.ts).
  isPath: (p) => p === 'manifest.json' || p === 'core.bin.gz' || /^(map|cells|day|parts)\//.test(p),
  // A place's folder has no release notices: its traffic manifest's.
  credits: 'manifest.json',
  // TASK-726: the cars come once the view's own tiles are in (TASK-734: the view's parts first,
  // where the day has them; else the core, the whole region's network, waits whole).
  afterView: true,
};

/** TASK-712: the buildings' facts and footprints (facts.ts; `16/<x>-<y>.facts.json.gz`,
 * `.footprints.json.gz` and an index a z12 tile, `index/12-<x>-<y>.json`), read when a building is
 * picked: fetched at once, beside the queue, never opened with the packs nor kept. */
export const FACTS: Extension = { name: 'facts', mount: 'facts/' };

/** The trains' tiles wait in the queue as the far layers' do (class 4), an hour of the airport as
 * the streets (class 2); TASK-726: both once the view's own tiles are in, as the cars. */
export const EXTENSIONS: readonly Extension[] = [
  TRAFFIC,
  {
    name: 'trains',
    mount: 'trains/',
    priorityClass: 4,
    keepBytes: SIDE_FILE_BYTES / 2,
    afterView: true,
  },
  {
    name: 'airport',
    mount: 'airport/',
    priorityClass: 2,
    keepBytes: SIDE_FILE_BYTES / 2,
    afterView: true,
  },
  FACTS,
];

/** The tile host at `base` (release.ts `openSource`) with Frankfurt's extensions registered. */
export async function openA2Source(base: string): Promise<TileSource> {
  const source = await openSource(base, { everyLevel: EVERY_LEVEL });
  for (const ext of EXTENSIONS) source.register(ext);
  return source;
}
