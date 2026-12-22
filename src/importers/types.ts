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
  /** OSM only, the builders' bulk path (2026-12-11): lifts the 50 km² area cap and raises the side cap
   * from 25 to 40 km (`BULK_SIDE_M`, Stage 1: a z10 shard with its margin). Not offered in the UI. */
  bulk?: boolean;
  /** OSM only, the builders' bulk path (Stage 1, 2026-12-21): the local frame's origin in place of
   * the box's centre, so that every shard of a region shares one frame. Absent: the centre. */
  origin?: { lon: number; lat: number };
  /** OSM only, the builders' bulk path (Stage 1): a polygon import keeps the road network's
   * pieces apart from its largest (a shard's, joined through its neighbours: the Ried east of the
   * Rhine where no bridge lies in the shard). Absent: only the largest stays (TASK-198). */
  keepPieces?: boolean;
  /** OSM only (TASK-523): a ring of [longitude, latitude]; building footprints and land use give
   * residents and jobs only inside it, and are drawn but house nobody outside it. Absent: all. */
  demandArea?: [number, number][];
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
}
