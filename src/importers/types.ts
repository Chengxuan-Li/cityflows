import type { Diagnostic } from '../network';
import type { City, DrivingSide } from '../schema';

export type ImportResult =
  { ok: true; city: City; diagnostics: Diagnostic[] } | { ok: false; diagnostics: Diagnostic[] };

export interface ImportOptions {
  /** West, south, east, north in degrees. Overrides the extract's bounds. */
  bbox?: [number, number, number, number];
  /** OSM only (TASK-198): a boundary ring of [longitude, latitude] in degrees, open or closed.
   * Replaces the bbox: everything is clipped to the ring, the local frame and `geo.bbox` come
   * from its bounding box, and `geo.boundary` keeps the ring. */
  polygon?: [number, number][];
  /** Absent: inferred with the marking theme, from the country tags or the location (TASK-268). */
  drivingSide?: DrivingSide;
  context?: boolean;
  terrain?: boolean;
  importerVersion: string;
  /** OSM only: largest displacement of the relaxation of overlapping roads, m (TASK-084);
   * internal, not shown in the UI. 0 turns it off; `Infinity` leaves it unbounded. */
  relaxMaxM?: number;
  /** OSM only (TASK-131): nodes joined by roads of at most this length form a junction group;
   * default `DEFAULT_JUNCTION_GROUP_MAX_M` (30 m). */
  junctionGroupMaxM?: number;
  /** OSM only (TASK-451): also read the bus stops into `City.transit`. Off by default; on in the
   * builds of the bundled cities (`bench/bundled-cities.ts`). */
  busStops?: boolean;
  /** OSM only: false leaves out the last compile of the finished city, and with it what follows
   * from it (car parks the compiler rejects are not dropped, guessed capacities stay as guessed, no
   * bus stops, no diagnostics of the network). For a caller that compiles the city itself, as
   * `compileDroppingParking` does. On by default. */
  finalCompile?: boolean;
}
