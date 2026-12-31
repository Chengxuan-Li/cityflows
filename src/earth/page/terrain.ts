/** The map's own terrain: its ground draped over the heights of the land, from the zoom where they begin
 * to show down to the streets. Behind the address's `terrain=1`: without it none of this is done, and no
 * height is asked for. */
import { addProtocol, type Map as GlMap } from 'maplibre-gl';
import { ELEVATION } from '../tiles/elevation';
import { fetchElevation } from '../tiles/remote';
import type { Ground } from './ground';
import { heightLevelInFlight, sparing } from './tile-levels';

/** Further out a mountain is a few pixels high, and the globe is drawn as it always is. A view that zooms
 * out keeps the terrain a little longer. */
export const TERRAIN_FROM = 9;
const TERRAIN_LEAVE = 8.6;
export const hasTerrainAt = (zoom: number, had: boolean) =>
  zoom >= (had ? TERRAIN_LEAVE : TERRAIN_FROM);

const SLOPES = 'slopes';

/** `flight` as for `sparing`. */
export function wireTerrain(
  map: GlMap,
  ground: Ground,
  flight: () => { slow: boolean } | undefined,
) {
  addProtocol(ELEVATION.protocol, async ({ url }, { signal }) => {
    const [z, x, y] = url.split('://')[1]!.split('/').map(Number) as [number, number, number];
    return { data: await fetchElevation({ z, x, y }, signal) };
  });
  const { protocol, ...form } = ELEVATION;
  let on = false;
  const turn = () => {
    if (hasTerrainAt(map.getZoom(), on) === on) return;
    on = !on;
    map.setTerrain(on ? { source: protocol } : null);
    ground.changed();
  };
  map.once('load', () => {
    // What stands on the ground learns its height from pictures of such numbers (ground.ts). Without
    // them the ground stays level too.
    const gl = map.getCanvas().getContext('webgl2');
    if (!gl?.getExtension('EXT_color_buffer_float')) return;
    const source = { type: 'raster-dem' as const, ...form, tiles: [`${protocol}://{z}/{x}/{y}`] };
    map.addSource(protocol, source);
    // The map lights no slope by itself. It wants a source of its own for that. By this size it asks for
    // the tiles that the ground has, which are read once.
    map.addSource(SLOPES, { ...source, tileSize: 2 * form.tileSize });
    for (const id of [protocol, SLOPES]) sparing(map, id, flight, heightLevelInFlight);
    const above = map.getStyle().layers;
    map.addLayer(
      {
        id: SLOPES,
        type: 'hillshade',
        source: SLOPES,
        minzoom: TERRAIN_FROM,
        paint: {
          'hillshade-illumination-anchor': 'map',
          // Where the page's sun stands (light.ts).
          'hillshade-illumination-direction': 220,
          // It comes in as the view does: from afar whole ranges would be black and white.
          'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 9, 0, 11, 0.25, 14, 0.45],
          'hillshade-shadow-color': '#26344a',
          'hillshade-highlight-color': '#ffe6c4',
          'hillshade-accent-color': '#26344a',
        },
      },
      above.find(({ id }) => id === 'waterways')?.id,
    );
    turn();
    map.on('zoom', turn);
    map.on('data', (event) => {
      if ('sourceId' in event && event.sourceId === protocol && 'tile' in event) ground.changed();
    });
  });
}
