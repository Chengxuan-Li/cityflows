/** Stand-in for `src/earth/tiles` until it lands: OpenFreeMap's buildings, cut at tile edges. */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { frameOf, type FetchTile, type TileFeatures } from '../contract';

let urls: Promise<string> | undefined;
const urlOf = () =>
  (urls ??= fetch('https://tiles.openfreemap.org/planet')
    .then((answer) => answer.json() as Promise<{ tiles: string[] }>)
    .then(({ tiles }) => tiles[0]!));

export const fetchTile: FetchTile = async (z, x, y, signal) => {
  const url = (await urlOf()).replace('{z}', `${z}`).replace('{x}', `${x}`).replace('{y}', `${y}`);
  const answer = await fetch(url, { signal });
  if (!answer.ok) throw new Error(`${answer.status} for ${url}`);
  const layer = new VectorTile(new PbfReader(await answer.arrayBuffer())).layers.building;
  const frame = frameOf({ z, x, y });
  const features: TileFeatures['features'] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    const { render_height: heightM, render_min_height: minHeightM } = feature.properties;
    const scale = frame.sideM / feature.extent;
    const at = (n: number) => (n - feature.extent / 2) * scale;
    const rings = feature
      .loadGeometry()
      .map((ring) => ring.slice(0, -1).map((p) => ({ x: at(p.x), y: at(p.y) })));
    // Outer rings and holes in one list: an outer ring turns the other way than its holes.
    const area = (ring: { x: number; y: number }[]) =>
      ring.reduce((sum, p, k) => {
        const q = ring[(k + 1) % ring.length]!;
        return sum + p.x * q.y - q.x * p.y;
      }, 0);
    const bodies: (typeof rings)[] = [];
    for (const ring of rings)
      if (area(ring) > 0) bodies.push([ring]);
      else bodies.at(-1)?.push(ring);
    bodies.forEach((body, k) =>
      features.push({
        kind: 'area',
        class: 'building',
        rings: body,
        ref: `ofm:building/${x}-${y}-${i}-${k}`,
        ...(typeof heightM === 'number' ? { heightM } : {}),
        ...(typeof minHeightM === 'number' && minHeightM > 0 ? { minHeightM } : {}),
      }),
    );
  }
  return { tile: { z, x, y }, frame, features, source: 'openfreemap', release: 'stand-in' };
};
