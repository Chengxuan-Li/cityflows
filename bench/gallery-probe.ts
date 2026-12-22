import { localToLonLat } from '../src/geo/projection';
import type { Vec2 } from '../src/geo/vec2';
import { importOsm } from '../src/importers/osm';
import { landCoverOf } from '../src/render/land-cover';
import type { ContextFeature } from '../src/schema';
import type { ProbeShapes, Tags } from './gallery-census';

// The census's importer probe (bench/gallery-census.ts): each tag set to be judged is put in a
// small synthetic extract as a closed way (an area), an open way (a line) and a node, each in a
// cell of its own beside one residential road, and the real importer (importOsm) is run on it once.
// What context features come out in each cell is what the import makes of the tags.

const CELL_M = 250;
const SIDE_M = 140;
const LON0 = 8.5,
  LAT0 = 50.1;
const M_PER_DEG_LAT = 111_195;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((LAT0 * Math.PI) / 180);

export type Shape = 'area' | 'line' | 'point';
export interface Probe {
  id: string;
  tags: Tags;
  shapes: Shape[];
}

const lonLat = (x: number, y: number) => ({
  lon: LON0 + x / M_PER_DEG_LON,
  lat: LAT0 + y / M_PER_DEG_LAT,
});
const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** How a context feature reads in the census: its kind, class and sub, and for land use and green
 * areas whether the renderer has a land cover look for it or draws it in its class colour. */
export function describe(f: ContextFeature): string {
  const name = `${f.kind} ${f.class}${f.sub ? `:${f.sub}` : ''}`;
  if (f.kind !== 'area' || (f.class !== 'green' && f.class !== 'landuse')) return name;
  return `${name} (${landCoverOf(f) ? 'own look' : 'class colour'})`;
}

/** Runs the probe: for each probe id, the context features made of it, by shape. */
export function probeContext(probes: Probe[]): Map<string, ProbeShapes> {
  const cells = probes.flatMap((p) => p.shapes.map((shape) => ({ probe: p, shape })));
  const cols = Math.ceil(Math.sqrt(cells.length));
  const rows = Math.ceil(cells.length / cols) + 1;
  let nextId = 1;
  const nodes: string[] = [],
    ways: string[] = [];
  const node = (x: number, y: number, tags: Tags = {}) => {
    const id = nextId++;
    const { lon, lat } = lonLat(x, y);
    const tagXml = Object.entries(tags)
      .map(([k, v]) => `<tag k="${escape(k)}" v="${escape(v)}"/>`)
      .join('');
    nodes.push(`<node id="${id}" lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}">${tagXml}</node>`);
    return id;
  };
  const way = (refs: number[], tags: Tags) => {
    const id = nextId++;
    ways.push(
      `<way id="${id}">${refs.map((r) => `<nd ref="${r}"/>`).join('')}${Object.entries(tags)
        .map(([k, v]) => `<tag k="${escape(k)}" v="${escape(v)}"/>`)
        .join('')}</way>`,
    );
  };
  // The road along the bottom row, which the importer needs to make a city at all.
  way([node(20, CELL_M / 2), node(cols * CELL_M - 20, CELL_M / 2)], {
    highway: 'residential',
    name: 'Probe Street',
  });
  const centre = (k: number) => ({
    x: (k % cols) * CELL_M + CELL_M / 2,
    y: (Math.floor(k / cols) + 1) * CELL_M + CELL_M / 2,
  });
  cells.forEach(({ probe, shape }, k) => {
    const { x, y } = centre(k);
    const h = SIDE_M / 2;
    if (shape === 'point') node(x, y, probe.tags);
    else if (shape === 'line') way([node(x - h, y), node(x, y + 10), node(x + h, y)], probe.tags);
    else {
      const ring = [node(x - h, y - h), node(x + h, y - h), node(x + h, y + h), node(x - h, y + h)];
      way([...ring, ring[0]!], probe.tags);
    }
  });
  const sw = lonLat(0, 0),
    ne = lonLat(cols * CELL_M, rows * CELL_M);
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?><osm version="0.6">` +
    `<bounds minlat="${sw.lat}" minlon="${sw.lon}" maxlat="${ne.lat}" maxlon="${ne.lon}"/>` +
    nodes.join('') +
    ways.join('') +
    `</osm>`;
  const result = importOsm(xml, { importerVersion: '1', terrain: false });
  if (!result.ok)
    throw new Error(`Probe import failed: ${JSON.stringify(result.diagnostics.slice(-3))}`);
  const geo = result.city.geo!;
  const out = new Map<string, ProbeShapes>(probes.map((p) => [p.id, {}]));
  for (const { probe, shape } of cells) out.get(probe.id)![shape] = [];
  const at = (p: Vec2) => {
    const { lon, lat } = localToLonLat(geo, p);
    const x = (lon - LON0) * M_PER_DEG_LON,
      y = (lat - LAT0) * M_PER_DEG_LAT;
    const i = Math.floor(x / CELL_M),
      j = Math.floor(y / CELL_M) - 1;
    return j >= 0 && i >= 0 && i < cols ? cells[j * cols + i] : undefined;
  };
  const middle = (points: Vec2[]) => ({
    x: points.reduce((s, p) => s + p.x, 0) / points.length,
    y: points.reduce((s, p) => s + p.y, 0) / points.length,
  });
  for (const f of result.city.context?.features ?? []) {
    const cell = at(
      f.kind === 'area' ? middle(f.rings[0]!) : f.kind === 'line' ? middle(f.line) : f.pos,
    );
    if (!cell) continue;
    const list = out.get(cell.probe.id)![cell.shape]!;
    const name = describe(f);
    if (!list.includes(name)) list.push(name);
  }
  return out;
}
