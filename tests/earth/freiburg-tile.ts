import { createHash } from 'node:crypto';
import { openBundled } from '../../bench/bundled-cities';
import { frameOf, tileAt, type TileBuilt, type TileFeatures } from '../../src/earth/contract';

/** The bundled Freiburg as one tile, for `buildTile`: its buildings and land in the city's frame. */
export async function freiburgTile(): Promise<TileFeatures> {
  const { city } = await openBundled('freiburg');
  const { lon, lat } = city.geo!.origin!;
  const tile = tileAt(lon, lat);
  return {
    ...{ tile, frame: { ...frameOf(tile), lon, lat }, country: 'DE', subdivision: 'DE-BW' },
    ...{ source: 'overture', release: 'bundled' },
    features: city.context!.features.filter(
      (f) => f.kind === 'area' && (f.class === 'building' || f.class === 'landuse') && f.ref,
    ),
  };
}

/** Everything that is drawn of a tile, to the byte. */
export function pictureHash(built: TileBuilt) {
  const hash = createHash('sha256');
  const add = (a?: ArrayBufferView) =>
    a && hash.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  for (const m of built.meshes) {
    hash.update(m.material);
    [m.positions, m.normals, m.colours, m.index, m.owner].forEach(add);
    for (const [name, a] of Object.entries(m.attributes ?? {})) add((hash.update(name), a.array));
  }
  add(built.drawn);
  return hash.digest('hex');
}
