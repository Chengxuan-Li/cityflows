import type { PointCandidate } from '../render/labels';

/**
 * Large regions: the names a map of the region shows from high up, the settlements (OSM
 * `place=city` to `hamlet`) and the summits (`natural=peak` with a height), from the release's
 * pinned OSM snapshot. The join writes them once for the whole release (bench/tiles-pack.ts
 * `--place-names`, a file in the release's `join`); the tiled 3D view labels them with the app's
 * 3D labels (layers/labels/view.ts), lying on the ground like the others, but at a size on screen
 * of their own (`emPx`) and over a band of map scales for each kind (px a metre at the label's own
 * depth, so in a tilted view the far ground shows the larger places), as a printed map's names:
 * a city's from the whole region down to its districts, a district's or a village's from a few
 * kilometres up, a hamlet's from street level. Nearer still the place-labels layer's names of
 * stations, squares and buildings take over. Bigger places first, then by population.
 */

export type PlaceNameKind =
  'city' | 'town' | 'suburb' | 'village' | 'quarter' | 'hamlet' | 'neighbourhood' | 'peak';

export interface PlaceName {
  name: string;
  kind: PlaceNameKind;
  /** x, y in the release's frame, metres (to the decimetre). */
  pos: [number, number];
  /** People (OSM `population`), or a summit's height in metres; 0 where untagged. */
  size: number;
}

/** Each kind's placement order, its em on screen and its band of map scales (px a metre: shown
 * from `minZoom`, fading in over the first 30 %, up to `maxZoom`). */
export const PLACE_NAME_KINDS: Record<
  PlaceNameKind,
  { order: number; emPx: number; minZoom: number; maxZoom: number }
> = {
  city: { order: 0, emPx: 24, minZoom: 0.003, maxZoom: 0.4 },
  town: { order: 1, emPx: 19, minZoom: 0.01, maxZoom: 0.8 },
  suburb: { order: 2, emPx: 16, minZoom: 0.04, maxZoom: 1.2 },
  village: { order: 3, emPx: 15, minZoom: 0.025, maxZoom: 1.2 },
  /** A summit of 800 m from `minZoom`, each 100 m lower from twice as near (`peakMinZoom`). */
  peak: { order: 4, emPx: 14, minZoom: 0.012, maxZoom: 0.8 },
  quarter: { order: 5, emPx: 14, minZoom: 0.12, maxZoom: 1.6 },
  hamlet: { order: 6, emPx: 13, minZoom: 0.12, maxZoom: 2.5 },
  neighbourhood: { order: 7, emPx: 13, minZoom: 0.3, maxZoom: 2.5 },
};

/** A summit lower than this is left to the place-labels layer's landforms (street level). */
const PEAK_MIN_M = 250;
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
    const kind = (peak ? 'peak' : node.tag.place) as PlaceNameKind | undefined;
    if (!kind || !(kind in PLACE_NAME_KINDS)) continue;
    const number = Number.parseFloat((peak ? node.tag.ele : node.tag.population) ?? '');
    const size = Number.isFinite(number) ? number : 0;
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

/** The names as the 3D labels' candidates, placed before every other label. */
export function placeNameCandidates(names: readonly PlaceName[]): PointCandidate[] {
  return names.map((n, i) => {
    const k = PLACE_NAME_KINDS[n.kind];
    return {
      kind: n.kind === 'peak' ? 'landform' : 'place',
      text: n.name,
      style: 'place',
      // Lower first: the kind's order, then the list's (by size).
      rank: -1e7 + k.order * 1e5 + i,
      key: `name/${n.kind}/${n.name}/${n.pos[0]},${n.pos[1]}`,
      pos: { x: n.pos[0], y: n.pos[1] },
      minZoom: n.kind === 'peak' ? peakMinZoom(n.size) : k.minZoom,
      maxZoom: k.maxZoom,
      emPx: k.emPx,
    };
  });
}
