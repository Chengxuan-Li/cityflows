// Prototype (not for main): read one tile of Overture's published PMTiles and print what is in it.
//   node bench/overture-probe.mjs <theme> <z> <x> <y> [release]
// Reads by range request; stores nothing.
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const [theme = 'buildings', z = '14', x = '8549', y = '5695', release = '2026-12-16.0'] =
  process.argv.slice(2);
const url = `https://tiles.overturemaps.org/${release}/${theme}.pmtiles`;
const archive = new PMTiles(url);
const header = await archive.getHeader();
console.log(url);
console.log('zooms', header.minZoom, header.maxZoom, 'tile type', header.tileType);
const got = await archive.getZxy(+z, +x, +y);
if (!got) {
  console.log('no tile');
  process.exit(0);
}
console.log('tile bytes (unpacked)', got.data.byteLength);
const tile = new VectorTile(new PbfReader(new Uint8Array(got.data)));
for (const [name, layer] of Object.entries(tile.layers)) {
  const keys = {};
  const samples = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    for (const [k, v] of Object.entries(feature.properties)) {
      keys[k] ??= { n: 0, example: v };
      keys[k].n++;
    }
    if (samples.length < 3)
      samples.push({ type: feature.type, id: feature.id, ...feature.properties });
  }
  console.log(`\nlayer ${name}: ${layer.length} features, extent ${layer.extent}`);
  for (const [k, v] of Object.entries(keys))
    console.log(`  ${k}: ${v.n}  e.g. ${String(v.example).slice(0, 160)}`);
  for (const s of samples) console.log('  sample', JSON.stringify(s).slice(0, 700));
}
