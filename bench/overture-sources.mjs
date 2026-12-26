// Prototype (not for main): what Overture's `sources` attribute names for the buildings of the
// z14 tile at each place. Reads by range request; stores nothing.
//   node bench/overture-sources.mjs "name,lon,lat" ...
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const release = '2026-12-16.0';
const archive = new PMTiles(`https://tiles.overturemaps.org/${release}/buildings.pmtiles`);
for (const arg of process.argv.slice(2)) {
  const [name, lon, lat] = arg.split(',');
  const n = 2 ** 14;
  const x = Math.floor(((+lon + 180) / 360) * n);
  const s = Math.sin((+lat * Math.PI) / 180);
  const y = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
  const got = await archive.getZxy(14, x, y);
  if (!got) {
    console.log(`${name}: 14/${x}/${y} no tile`);
    continue;
  }
  const layer = new VectorTile(new PbfReader(new Uint8Array(got.data))).layers.building;
  const seen = new Set();
  const by = {};
  const count = {
    buildings: 0,
    osmId: 0,
    way: 0,
    relation: 0,
    node: 0,
    noRecord: 0,
    height: 0,
    floors: 0,
    roof: 0,
    several: 0,
  };
  const heightBy = {};
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const p = layer.feature(i).properties;
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    count.buildings++;
    const sources = JSON.parse(p.sources ?? '[]');
    if (sources.length > 1) count.several++;
    const whole = sources.find((e) => !e.property) ?? sources[0];
    const dataset = whole?.dataset ?? whole?.provider ?? 'none';
    by[dataset] = (by[dataset] ?? 0) + 1;
    const m = /^([nwr])(\d+)(?:@\d+)?$/.exec(whole?.record_id ?? '');
    if (m && (whole.provider === 'osm' || /openstreetmap/i.test(dataset))) {
      count.osmId++;
      count[{ w: 'way', r: 'relation', n: 'node' }[m[1]]]++;
    } else if (!whole?.record_id) count.noRecord++;
    if (p.height !== undefined) {
      count.height++;
      const hs = p['@height_source'] ?? 'unstated';
      heightBy[hs] = (heightBy[hs] ?? 0) + 1;
    }
    if (p.num_floors !== undefined) count.floors++;
    if (p.roof_shape !== undefined) count.roof++;
  }
  console.log(`${name}: 14/${x}/${y} ${got.data.byteLength} bytes`);
  console.log('  ', JSON.stringify(count));
  console.log('   datasets', JSON.stringify(by), 'height from', JSON.stringify(heightBy));
  const other = [];
  for (let i = 0; i < (layer?.length ?? 0) && other.length < 1; i++) {
    const p = layer.feature(i).properties;
    if (!/"provider":"osm"/.test(p.sources ?? '')) other.push(p.sources);
  }
  if (other.length) console.log('   non-OSM example', String(other[0]).slice(0, 330));
}
