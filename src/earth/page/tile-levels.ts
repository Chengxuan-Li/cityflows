/** Which of the map's tiles a flight asks for. It is over the country and the region for a moment
 * only: a tile of every zoom would be given up before it is drawn. So it stays with a few levels on
 * the way, each enlarged until the next one is worth its tiles. It takes a second until a tile is drawn. */
import type { Map as GlMap, Source } from 'maplibre-gl';

/** The levels of the way, and the zoom from which each is asked for: late, when few tiles fill the
 * view. A slow link has no time for the first two, which are the heavy ones. */
export const LEVELS = [
  { level: 4, from: 4.6, slow: false },
  { level: 7, from: 6.6, slow: false },
  { level: 10, from: 9.9, slow: true },
] as const;
const SLOW_FROM = 9.6;
/** From here on the visitor sees streets, and every zoom has its own tiles. On a slow link the tile
 * under the first buildings is there before (`readAhead` in main.ts), and is shown sooner. */
const STREETS_Z = 12;
/** Of the distance from the eye to the middle, on the ground. */
const NEAR = 0.35;

/** The level of the map's tiles for a zoom in a flight; 0, of which the source has none, for no
 * tiles yet. */
export function levelInFlight(zoom: number, slow = false) {
  if (zoom >= STREETS_Z) return zoom;
  if (slow) return zoom >= STREETS_Z - 1 ? STREETS_Z : zoom >= SLOW_FROM ? 10 : 0;
  return LEVELS.findLast(({ from }) => zoom >= from)?.level ?? 0;
}

/** The level for a visitor who zooms out so fast that in a moment the view is `wider` by so many zooms:
 * that of the way in whose tiles cover the view of then. Of the own zoom's most would come when the view is
 * past them. Among the streets MapLibre does not ask: it has one level for the whole view there. */
export const levelOnWayOut = (zoom: number, wider: number) =>
  LEVELS.findLast(({ level }) => zoom - wider >= level)?.level ?? LEVELS[0].level;

/** Has a source in a flight ask only for the tiles round the middle of the view. */
export function nearOnly(map: GlMap, id: string, flight: () => boolean) {
  map.setSourceTileLodParams(9.314, 3, id);
  const source = map.getSource<Source>(id);
  const usual = source?.calculateTileZoom;
  if (!source || !usual) return;
  source.calculateTileZoom = (...view) => {
    const [, aside, , away] = view;
    return flight() && aside > NEAR * away ? 0 : usual(...view);
  };
}

/** The same for the heights of the ground, whose tiles are larger and begin later. */
export const heightLevelInFlight = (zoom: number) =>
  zoom >= STREETS_Z ? zoom : zoom < 10 ? 8 : 10;

/** Has a source keep to those levels while `flight` says that there is one, or how much wider the view of a
 * visitor who zooms out fast is in a moment. */
export function sparing(
  map: GlMap,
  id: string,
  flight: () => { slow: boolean } | { wider: number } | undefined,
  levelOf = levelInFlight,
) {
  // Maplibre's own numbers: this only has it hand out the function that is its default.
  map.setSourceTileLodParams(9.314, 3, id);
  const source = map.getSource<Source>(id);
  const usual = source?.calculateTileZoom;
  if (!source || !usual) return;
  source.calculateTileZoom = (...view) => {
    const zoom = usual(...view);
    const now = flight();
    if (!now) return zoom;
    return 'wider' in now ? levelOnWayOut(zoom, now.wider) : levelOf(zoom, now.slow);
  };
}
