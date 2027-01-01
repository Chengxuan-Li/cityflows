// Building ids in two Overture releases over a block of z14 tiles: in both, only in the old, only in
// the new; and for ids in both, how many changed height. Usage: node ids-diff.mjs <x> <y> [r=1]
import { PMTiles } from 'file:///E:/cl_github/cityflows-scratch/wt-stream/node_modules/pmtiles/dist/esm/index.js';
import { VectorTile } from 'file:///E:/cl_github/cityflows-scratch/wt-stream/node_modules/@mapbox/vector-tile/index.js';
import * as PbfMod from 'file:///E:/cl_github/cityflows-scratch/wt-stream/node_modules/pbf/index.js';
const Pbf = PbfMod.default ?? PbfMod.Pbf ?? PbfMod.PbfReader;
const [cx, cy, rr] = process.argv.slice(2).map(Number);
const r = rr || 1;
const rel = (v) => new PMTiles(`https://tiles.overturemaps.org/${v}/buildings.pmtiles`);
async function ids(v) {
  const p = rel(v),
    out = new Map();
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++) {
      const t = await p.getZxy(14, cx + dx, cy + dy);
      if (!t) continue;
      const vt = new VectorTile(new Pbf(new Uint8Array(t.data)));
      for (const name of Object.keys(vt.layers)) {
        const L = vt.layers[name];
        for (let i = 0; i < L.length; i++) {
          const f = L.feature(i).properties;
          const id = f.id ?? f['@id'];
          if (id != null)
            out.set(String(id), {
              layer: name,
              height: f.height ?? null,
              sources: f.sources ?? null,
            });
        }
      }
    }
  return out;
}
const a = await ids('2026-11-18.0'),
  b = await ids('2026-12-16.0');
const layers = (m) => [...new Set([...m.values()].map((v) => v.layer))].join(',');
let both = 0,
  onlyA = 0,
  onlyB = 0,
  heightChanged = 0,
  nullToValue = 0,
  valueToNull = 0,
  bigChange = 0;
for (const [k, v] of a) {
  if (b.has(k)) {
    both++;
    const h0 = v.height,
      h1 = b.get(k).height;
    if (h1 !== h0) {
      heightChanged++;
      if (h0 == null) nullToValue++;
      else if (h1 == null) valueToNull++;
      else if (Math.abs(h1 - h0) > 1) bigChange++;
    }
  } else onlyA++;
}
for (const k of b.keys()) if (!a.has(k)) onlyB++;
console.log(
  JSON.stringify({
    tiles: `${cx},${cy} ±${r}`,
    layers: layers(b),
    old: a.size,
    new: b.size,
    both,
    onlyOld: onlyA,
    onlyNew: onlyB,
    changedShare: +(((onlyA + onlyB) / Math.max(1, a.size + onlyB)) * 100).toFixed(2),
    heightChangedOfBoth: heightChanged,
    nullToValue,
    valueToNull,
    changedOver1m: bigChange,
  }),
);
