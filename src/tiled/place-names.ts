/**
 * Large regions: the names a map of the region shows from high up, the settlements (OSM
 * `place=city` to `hamlet`), the summits (`natural=peak` with a height) and the railway stations
 * (`railway=station` or `halt`, but the underground's and the like), from the release's
 * pinned OSM snapshot. The join writes them once for the whole release (a gzipped JSON file in the
 * release's `join`: `join.placeNames`); a tiled 3D view labels them with the app's 3D labels
 * (`placeNameCandidates`), lying on the ground like the others, but at a size on screen
 * of their own (`emPx`) and over a band of map scales for each kind (px a metre at the label's own
 * depth, so in a tilted view the far ground shows the larger places), as a printed map's names:
 * a city's from the whole region down to its districts, a district's or a village's from a few
 * kilometres up, a hamlet's from street level, a main station's from far and the others' from a few
 * kilometres down to street level (the tiled view draws no station chips). Nearer still the
 * place-labels layer's names of squares and buildings take over. Bigger places first, then by
 * population.
 *
 * TASK-719: a settlement's name (city, town, suburb, village) keeps its kind's em from far, and
 * nearer than its kind's `nearZoom` shrinks towards its kind's `minEmPx` (`placeNameNear`;
 * render3d/labels.ts `screenEm`: the more important the kind, the nearer it keeps its size and the
 * larger its floor), so a large place's name does not lie across the streets near the camera. The
 * small kinds' names (stations, summits, quarters, hamlets, neighbourhoods) keep their em, already
 * small: shrunk, the italic lying on the ground would no longer read. Every name is never wider
 * than a share of the view; the region's and the city's views keep their sizes.
 */

export type PlaceNameKind =
  | 'city'
  | 'town'
  | 'suburb'
  | 'village'
  | 'quarter'
  | 'hamlet'
  | 'neighbourhood'
  | 'peak'
  | 'station';

export interface PlaceName {
  name: string;
  kind: PlaceNameKind;
  /** x, y in the release's frame, metres (to the decimetre). */
  pos: [number, number];
  /** People (OSM `population`), a summit's height in metres, 1 for a main station (its name says
   * Hauptbahnhof); 0 where untagged. */
  size: number;
}

/** Each kind's placement order, its em on screen and its band of map scales (px a metre: shown
 * from `minZoom`, fading in over the first 30 %, up to `maxZoom`); a settlement's em, nearer than
 * `nearZoom`, shrinks towards `minEmPx`. */
export const PLACE_NAME_KINDS: Record<
  PlaceNameKind,
  {
    order: number;
    emPx: number;
    minZoom: number;
    maxZoom: number;
    nearZoom?: number;
    minEmPx?: number;
  }
> = {
  city: { order: 0, emPx: 24, minZoom: 0.003, maxZoom: 0.4, nearZoom: 0.15, minEmPx: 17 },
  town: { order: 1, emPx: 19, minZoom: 0.01, maxZoom: 0.8, nearZoom: 0.2, minEmPx: 14 },
  suburb: { order: 2, emPx: 16, minZoom: 0.04, maxZoom: 1.2, nearZoom: 0.25, minEmPx: 12 },
  village: { order: 3, emPx: 15, minZoom: 0.025, maxZoom: 1.2, nearZoom: 0.25, minEmPx: 12 },
  /** A summit of 800 m from `minZoom`, each 100 m lower from twice as near (`peakMinZoom`). */
  /** A main station from `MAIN_STATION_ZOOM`. */
  station: { order: 4, emPx: 13, minZoom: 0.15, maxZoom: 8 },
  peak: { order: 5, emPx: 14, minZoom: 0.012, maxZoom: 0.8 },
  quarter: { order: 6, emPx: 14, minZoom: 0.12, maxZoom: 1.6 },
  hamlet: { order: 7, emPx: 13, minZoom: 0.12, maxZoom: 2.5 },
  neighbourhood: { order: 8, emPx: 13, minZoom: 0.3, maxZoom: 2.5 },
};

/** A summit lower than this is left to the place-labels layer's landforms (street level). */
const PEAK_MIN_M = 250;
const MAIN_STATION_ZOOM = 0.015;
/** Stations of these kinds (OSM `station`) are left out: the underground's, the toys'. */
const NOT_RAILWAY = new Set(['subway', 'miniature', 'monorail', 'funicular']);
/** A summit's name shows from this map scale: the higher, the farther (a range's few highest from
 * the whole region, its lesser tops only kilometres away). */
const peakMinZoom = (eleM: number) =>
  PLACE_NAME_KINDS.peak.minZoom * Math.pow(2, Math.max(0, 800 - eleM) / 100);

/** The region's names from OSM nodes (their tags as the importer reads them) inside `box`. */
export function placeNamesOf(
  nodes: readonly { lat: number; lon: number; tag: Record<string, string | undefined> }[],
  toLocal: (lon: number, lat: number) => { x: number; y: number },
  box: { minX: number; minY: number; maxX: number; maxY: number },
): PlaceName[] {
  const out: PlaceName[] = [];
  for (const node of nodes) {
    const name = node.tag.name?.trim();
    if (!name) continue;
    const peak = node.tag.natural === 'peak';
    const station =
      (node.tag.railway === 'station' || node.tag.railway === 'halt') &&
      !NOT_RAILWAY.has(node.tag.station ?? '');
    const kind = (peak ? 'peak' : station ? 'station' : node.tag.place) as
      PlaceNameKind | undefined;
    if (!kind || !(kind in PLACE_NAME_KINDS)) continue;
    const number = Number.parseFloat((peak ? node.tag.ele : node.tag.population) ?? '');
    const size = station
      ? Number(/Hauptbahnhof|\bHbf\b/.test(name))
      : Number.isFinite(number)
        ? number
        : 0;
    if (peak && size < PEAK_MIN_M) continue;
    const p = toLocal(node.lon, node.lat);
    if (p.x < box.minX || p.x > box.maxX || p.y < box.minY || p.y > box.maxY) continue;
    out.push({ name, kind, pos: [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10], size });
  }
  return out.sort(
    (a, b) =>
      PLACE_NAME_KINDS[a.kind].order - PLACE_NAME_KINDS[b.kind].order ||
      b.size - a.size ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : a.pos[0] - b.pos[0]),
  );
}

/** A name as a point label's candidate (render/labels.ts `PointCandidate`, by its fields). */
export interface PlaceNameCandidate {
  kind: 'station' | 'place' | 'landform';
  text: string;
  style: 'station' | 'place';
  rank: number;
  key: string;
  pos: { x: number; y: number };
  minZoom: number;
  maxZoom: number;
  emPx: number;
}

/** The names as the 3D labels' candidates, placed before every other label. */
export function placeNameCandidates(names: readonly PlaceName[]): PlaceNameCandidate[] {
  return names.map((n, i) => {
    const k = PLACE_NAME_KINDS[n.kind];
    return {
      kind: n.kind === 'peak' ? 'landform' : n.kind === 'station' ? 'station' : 'place',
      text: n.name,
      style: n.kind === 'station' ? 'station' : 'place',
      // Lower first: the kind's order, then the list's (by size).
      rank: -1e7 + k.order * 1e5 + i,
      key: `name/${n.kind}/${n.name}/${n.pos[0]},${n.pos[1]}`,
      pos: { x: n.pos[0], y: n.pos[1] },
      minZoom:
        n.kind === 'peak'
          ? peakMinZoom(n.size)
          : n.kind === 'station' && n.size
            ? MAIN_STATION_ZOOM
            : k.minZoom,
      maxZoom: k.maxZoom,
      emPx: k.emPx,
    };
  });
}

/** TASK-719: where a settlement's name starts to shrink and its floor, as a point candidate's
 * `emNearZoom` and `emMinPx` (render/labels.ts), for the 3D labels to add to its candidate (the
 * candidates themselves are pinned: T703); none for the kinds that keep their em. */
export const placeNameNear = (kind: PlaceNameKind): { emNearZoom?: number; emMinPx?: number } => {
  const { nearZoom, minEmPx } = PLACE_NAME_KINDS[kind];
  return nearZoom === undefined ? {} : { emNearZoom: nearZoom, emMinPx: minEmPx };
};
