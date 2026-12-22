// TASK-523 (plan Task 5a, D1/D2): a region too large for one browser tab is served as overlapping
// square windows of full detail, each a place of its own built from the same extract. The app
// opens the window whose centre is nearest the focus. Windows are laid out in degrees, edge to
// edge over the region's box, `count` a side, each `sizeKm` square (the east-west extent at the
// window's own latitude), so neighbours overlap where `count * sizeKm` exceeds the region.

export interface LonLatBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface RegionWindow {
  /** `<region>-w<column>-<row>`, columns west to east, rows south to north. */
  id: string;
  column: number;
  row: number;
  box: LonLatBox;
  centre: { lon: number; lat: number };
  /** The box as the importer's polygon, [longitude, latitude], counter-clockwise from south-west. */
  polygon: [number, number][];
}

const kmPerDegreeLat = 111.32;

/** The windows of `region`: `count` x `count`, each `sizeKm` square, spread over `box`. */
export function regionWindows(
  region: string,
  box: LonLatBox,
  sizeKm: number,
  count: number,
): RegionWindow[] {
  const halfLat = sizeKm / kmPerDegreeLat / 2;
  // The first and last centres sit half a window in from the box's edges.
  const at = (from: number, to: number, half: number, i: number) =>
    count === 1 ? (from + to) / 2 : from + half + ((to - from - 2 * half) * i) / (count - 1);
  const windows: RegionWindow[] = [];
  for (let row = 0; row < count; row++) {
    const lat = at(box.south, box.north, halfLat, row);
    const halfLon = sizeKm / (kmPerDegreeLat * Math.cos((lat * Math.PI) / 180)) / 2;
    for (let column = 0; column < count; column++) {
      const lon = at(box.west, box.east, halfLon, column);
      const own: LonLatBox = {
        west: column === 0 ? box.west : lon - halfLon,
        east: column === count - 1 ? box.east : lon + halfLon,
        south: row === 0 ? box.south : lat - halfLat,
        north: row === count - 1 ? box.north : lat + halfLat,
      };
      windows.push({
        id: `${region}-w${column}-${row}`,
        column,
        row,
        box: own,
        centre: { lon, lat },
        polygon: [
          [own.west, own.south],
          [own.east, own.south],
          [own.east, own.north],
          [own.west, own.north],
        ],
      });
    }
  }
  return windows;
}

/** The window whose centre is nearest `focus` (in kilometres), the first on a tie, of those `has`
 * (a window with no drivable road is not built). */
export function windowFor(
  windows: readonly RegionWindow[],
  focus: { lon: number; lat: number },
  has: (id: string) => boolean = () => true,
): RegionWindow | undefined {
  const kmPerLon = kmPerDegreeLat * Math.cos((focus.lat * Math.PI) / 180);
  let best: RegionWindow | undefined;
  let bestKm = Infinity;
  for (const w of windows) {
    if (!has(w.id)) continue;
    const km = Math.hypot(
      (w.centre.lon - focus.lon) * kmPerLon,
      (w.centre.lat - focus.lat) * kmPerDegreeLat,
    );
    if (km < bestKm) [best, bestKm] = [w, km];
  }
  return best;
}

/** The bundled regions served as windows: Lübeck and surroundings' 22 km square in 8 x 8 windows of
 * 3 km (TASK-523, plan Task 5a D2: 4 km windows peaked at 3.6 GB of the tab's heap after 3D). */
export const bundledRegionWindows: Record<string, RegionWindow[]> = {
  'luebeck-region': regionWindows(
    'luebeck-region',
    { west: 10.532417, south: 53.769186, east: 10.867583, north: 53.966814 },
    3,
    8,
  ),
};

/** Where a bundled region opens when nothing names a focus: Lübeck's Altstadt. */
export const bundledRegionFocus: Record<string, { lon: number; lat: number }> = {
  'luebeck-region': { lon: 10.687, lat: 53.866 },
};
