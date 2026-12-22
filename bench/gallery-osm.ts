import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { fetchedBy, queryStatements, type OsmType, type Tags } from './gallery-census';
import type { Box } from './gallery-samples';

// The gallery's OSM from the pinned Germany extract (handoff step 4) in place of Overpass: each
// sample's box plus a margin is clipped with osmium-tool (one pass over the file for all samples,
// multipolygons and the other relation types the app's query follows completed), written as OSM
// XML without metadata, and then reduced to what the app's Overpass query (`buildQuery`) returns
// for the box, so the importer reads the same elements it reads from Overpass:
// - every element some tag statement of the query fetches (bench/gallery-census.ts
//   `queryStatements`), inside the box as Overpass reads `(bbox)`: a node inside it, a way with a
//   node inside it or a segment crossing it, a relation with such a member node or way;
// - the two statements on other sets: turn restrictions on the fetched roads
//   (`rel(bw.roads)[type=restriction]`) and the driveways through a fetched parking entrance
//   (`way(bn.parkingEntrances)[highway=service][service=driveway]`);
// - then all that recursed down (`>>`): relations' members, ways' nodes.
// Elements are written in Overpass's order (nodes, ways, relations, each by id) with its
// `out body` content. osmium is the separate program the handoff names (OSMIUM, or on the PATH).

/** The margin clipped round a box, metres: ways crossing the box with no node in it have their
 * nodes in the margin, and multipolygons are completed by osmium. */
const MARGIN_M = 1500;

const marginBox = ([w, s, e, n]: Box, m: number): Box => {
  const dLat = m / 111_200,
    dLon = m / (111_320 * Math.cos((((s + n) / 2) * Math.PI) / 180));
  return [w - dLon, s - dLat, e + dLon, n + dLat];
};

/** The OSM header's replication timestamp (the extract's data date). */
export function pbfTimestamp(pbf: string): string {
  const info = spawnSync(process.env.OSMIUM ?? 'osmium', ['fileinfo', pbf], {
    encoding: 'utf8',
  });
  if (info.status !== 0) throw new Error(`osmium fileinfo ${pbf}: ${info.stderr}`);
  const stamp = /osmosis_replication_timestamp=(\S+)/.exec(info.stdout)?.[1];
  if (!stamp) throw new Error(`${pbf} names no replication timestamp`);
  return stamp;
}

/** Clips each box plus the margin from `pbf` in one osmium pass, to `<dir>/<id>.osm` (XML). */
export function clipBoxes(pbf: string, boxes: { id: string; box: Box }[], dir: string): void {
  mkdirSync(dir, { recursive: true });
  const config = `${dir}/extracts.json`;
  writeFileSync(
    config,
    JSON.stringify(
      {
        directory: dir,
        extracts: boxes.map(({ id, box }) => ({
          output: `${id}.osm`,
          output_format: 'osm,add_metadata=false',
          bbox: marginBox(box, MARGIN_M),
        })),
      },
      null,
      1,
    ),
  );
  const run = spawnSync(
    process.env.OSMIUM ?? 'osmium',
    [
      'extract',
      '--overwrite',
      '--strategy',
      'smart',
      '-S',
      'types=multipolygon,restriction,public_transport,building',
      '-c',
      config,
      pbf,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'] },
  );
  if (run.status !== 0) throw new Error(`osmium extract failed (${run.status})`);
}

interface Element {
  type: OsmType;
  id: number;
  /** The element's XML lines as osmium wrote them. */
  lines: string[];
  tags: Tags;
  lat?: number;
  lon?: number;
  nodes?: number[];
  members?: { type: OsmType; ref: number }[];
}

const unescape = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
    e === 'amp'
      ? '&'
      : e === 'lt'
        ? '<'
        : e === 'gt'
          ? '>'
          : e === 'quot'
            ? '"'
            : e === 'apos'
              ? "'"
              : String.fromCodePoint(
                  e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)),
                ),
  );

/** osmium's XML (one tag or member per line) as elements. */
function parseOsmium(xml: string) {
  const byType: Record<OsmType, Map<number, Element>> = {
    node: new Map(),
    way: new Map(),
    relation: new Map(),
  };
  let open: Element | undefined;
  for (const line of xml.split('\n')) {
    const t = line.trim();
    const start = /^<(node|way|relation) id="(-?\d+)"(.*?)(\/?)>$/.exec(t);
    if (start) {
      const [, type, id, rest, closed] = start;
      const element: Element = { type: type as OsmType, id: Number(id), lines: [line], tags: {} };
      if (type === 'node') {
        element.lat = Number(/lat="([^"]+)"/.exec(rest!)![1]);
        element.lon = Number(/lon="([^"]+)"/.exec(rest!)![1]);
      } else if (type === 'way') element.nodes = [];
      else element.members = [];
      byType[element.type].set(element.id, element);
      open = closed ? undefined : element;
      continue;
    }
    if (!open) continue;
    open.lines.push(line);
    if (t.startsWith('</')) {
      open = undefined;
      continue;
    }
    const tag = /^<tag k="([^"]*)" v="([^"]*)"\/>$/.exec(t);
    if (tag) open.tags[unescape(tag[1]!)] = unescape(tag[2]!);
    const nd = /^<nd ref="(-?\d+)"\/>$/.exec(t);
    if (nd) open.nodes!.push(Number(nd[1]));
    const member = /^<member type="(node|way|relation)" ref="(-?\d+)"/.exec(t);
    if (member) open.members!.push({ type: member[1] as OsmType, ref: Number(member[2]) });
  }
  return byType;
}

/** Whether segment a-b (lon, lat) meets the box. */
function segmentMeetsBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  [w, s, e, n]: Box,
): boolean {
  // Liang-Barsky clipping of the segment against the box.
  let t0 = 0,
    t1 = 1;
  const dx = bx - ax,
    dy = by - ay;
  for (const [p, q] of [
    [-dx, ax - w],
    [dx, e - ax],
    [-dy, ay - s],
    [dy, n - ay],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * What the app's query returns for `box` (see the head of this file), from osmium's XML of the
 * box plus a margin. `query` is `buildQuery(box)`; `osmBase` goes in the reply's `<meta>` as
 * Overpass puts its database date there (the importer takes the snapshot date from it).
 */
export function overpassLike(xml: string, box: Box, query: string, osmBase: string): string {
  const elements = parseOsmium(xml);
  const statements = queryStatements(query);
  const [w, s, e, n] = box;
  const nodeInside = (id: number) => {
    const node = elements.node.get(id);
    return !!node && node.lon! >= w && node.lon! <= e && node.lat! >= s && node.lat! <= n;
  };
  const wayInside = (way: Element) => {
    const points = way.nodes!.map((id) => elements.node.get(id)).filter((p) => p !== undefined);
    if (way.nodes!.some(nodeInside)) return true;
    for (let i = 1; i < points.length; i++)
      if (
        segmentMeetsBox(
          points[i - 1]!.lon!,
          points[i - 1]!.lat!,
          points[i]!.lon!,
          points[i]!.lat!,
          box,
        )
      )
        return true;
    return false;
  };
  const inside = (element: Element) =>
    element.type === 'node'
      ? nodeInside(element.id)
      : element.type === 'way'
        ? wayInside(element)
        : element.members!.some((m) =>
            m.type === 'node'
              ? nodeInside(m.ref)
              : m.type === 'way' && elements.way.has(m.ref) && wayInside(elements.way.get(m.ref)!),
          );

  const chosen: Record<OsmType, Set<number>> = {
    node: new Set(),
    way: new Set(),
    relation: new Set(),
  };
  const roads = new Set<number>();
  const entrances = new Set<number>();
  // The first statement is the roads (`->.roads`), as `buildQuery` writes it.
  const roadStatement = statements[0]!;
  if (!/^way\[highway~/.test(query.slice(query.indexOf(';') + 1)))
    throw new Error('The app`s query no longer starts with its roads');
  for (const type of ['node', 'way', 'relation'] as const)
    for (const element of elements[type].values()) {
      if (!fetchedBy(statements, type, element.tags) || !inside(element)) continue;
      chosen[type].add(element.id);
      if (type === 'way' && fetchedBy([roadStatement], 'way', element.tags)) roads.add(element.id);
      if (type === 'node' && element.tags.amenity === 'parking_entrance') entrances.add(element.id);
    }
  for (const relation of elements.relation.values())
    if (
      relation.tags.type === 'restriction' &&
      relation.members!.some((m) => m.type === 'way' && roads.has(m.ref))
    )
      chosen.relation.add(relation.id);
  for (const way of elements.way.values())
    if (
      way.tags.highway === 'service' &&
      way.tags.service === 'driveway' &&
      way.nodes!.some((id) => entrances.has(id))
    )
      chosen.way.add(way.id);

  // `>>`: relations' members (recursively), then every chosen way's nodes.
  const stack = [...chosen.relation];
  while (stack.length) {
    const relation = elements.relation.get(stack.pop()!);
    for (const m of relation?.members ?? []) {
      if (!elements[m.type].has(m.ref) || chosen[m.type].has(m.ref)) continue;
      chosen[m.type].add(m.ref);
      if (m.type === 'relation') stack.push(m.ref);
    }
  }
  for (const id of chosen.way)
    for (const node of elements.way.get(id)!.nodes!)
      if (elements.node.has(node)) chosen.node.add(node);

  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<osm version="0.6" generator="cityflows gallery: the app`s query over an osmium clip">',
    `<meta osm_base="${osmBase}"/>`,
  ];
  for (const type of ['node', 'way', 'relation'] as const)
    for (const id of [...chosen[type]].sort((a, b) => a - b))
      out.push(...elements[type].get(id)!.lines);
  out.push('</osm>', '');
  return out.join('\n');
}

/** The clipped XML of one box, read back. */
export const clippedXml = (dir: string, id: string) => readFileSync(`${dir}/${id}.osm`, 'utf8');
