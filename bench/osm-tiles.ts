import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

// TASK-523: a place fetched in tiles of the app's Overpass query (Lübeck and surroundings:
// fixtures/osm/luebeck-region/, 4 x 4 tiles, gzipped). The tiles overlap where a way crosses a
// tile's edge (Overpass returns such a way whole, with all its nodes, in each tile it touches), so
// the merge keeps each element once, by type and id, and sorts them by id as Overpass does; the
// snapshot is the earliest tile's.

const element = /<(node|way|relation) id="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/g;

/** One extract of the tiles' elements, each once. */
export function mergeOsmTiles(tiles: readonly string[]): string {
  const maps = { node: new Map<number, string>(), way: new Map(), relation: new Map() };
  const bases: string[] = [];
  for (const xml of tiles) {
    for (const m of xml.matchAll(/<meta osm_base="([^"]+)"/g)) bases.push(m[1]!);
    for (const m of xml.matchAll(element)) {
      const map = maps[m[1] as keyof typeof maps] as Map<number, string>;
      const id = Number(m[2]);
      if (!map.has(id)) map.set(id, m[0]);
    }
  }
  const sorted = (map: Map<number, string>) =>
    [...map].sort((a, b) => a[0] - b[0]).map(([, text]) => text);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<osm version="0.6" generator="Overpass API, tiles merged">',
    '<note>The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.</note>',
    `<meta osm_base="${bases.sort()[0] ?? ''}"/>`,
    ...sorted(maps.node),
    ...sorted(maps.way),
    ...sorted(maps.relation),
    '</osm>',
    '',
  ].join('\n');
}

/** The merged extract of a directory of gzipped tiles (`*.osm.gz`), in name order, then of any
 * `supplements` (gzipped extracts). The tiles' elements come first, so a supplement fetched later
 * only adds what they lack: an element in both, a node a field shares with a road, keeps the
 * tiles' version, and the roads, places and ids built from them do not change. */
export function readOsmTiles(dir: string, supplements: readonly string[] = []): string {
  return mergeOsmTiles(
    [
      ...readdirSync(dir)
        .filter((name) => name.endsWith('.osm.gz'))
        .sort()
        .map((name) => `${dir}/${name}`),
      ...supplements,
    ].map((path) => gunzipSync(readFileSync(path)).toString('utf8')),
  );
}
