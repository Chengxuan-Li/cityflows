import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { distance, polylineLength } from '../src/geo/polyline';
import { createGeoReference, localToLonLat, type GeoReference } from '../src/geo/projection';
import type { Vec2 } from '../src/geo/vec2';
import { generateAirport, planAirport } from '../src/citygen/airport';
import { syntheticAirport } from '../src/fixtures/synthetic-airport';
import { generatedImportOptions } from '../src/importers/generated';
import { defaultScenario } from '../src/fixtures/scenarios';
import { saveProjectJson } from '../src/project/save';
import { makeGeneratedCity } from '../src/ui/new-city/city';
import { importOsm } from '../src/importers/osm';
import { compile } from '../src/network';
import type { City } from '../src/schema';
import type { Airport, AirsideEdge } from '../src/schema/airport';
import { createAircraftFleet } from '../src/sim/aircraft';
import { createFlightOperations } from '../src/sim/flight-operations';

// TASK-466 phase 1: the synthetic airport's two layouts written as OSM with the tags the importer
// reads, imported, and compared with the builder's `Airport`; then an hour of flights on each.
//   node --experimental-strip-types --import ./bench/register.ts bench/airport-round-trip.ts OUTDIR
// Writes OUTDIR/<layout>.osm, OUTDIR/differences.md (one row per difference), OUTDIR/airports.svg.
// TASK-466 phase 2, `--generated`: the generator's airports (`src/citygen/airport.ts`, runways of
// 1,200, 2,000 and 2,800 m with 4, 8 and 12 stands) imported as generated cities are, each code
// against the one the generator intends; writes OUTDIR/generated.md and OUTDIR/generated.json.
// Phase 4, `--project FILE`: a generated city with an airport saved as a project, for
//   node ... bench/airside-delay.ts FILE 1 OUT.json --to 1 --checks   (an hour; no --to: the day)

type Layout = 'parallel' | 'backtrack';
type Row = { kind: string; id: string; builder: string; importer: string; field: string };

const outDir = process.argv[2];
if (!outDir) throw new Error('Expected an output directory');
mkdirSync(outDir, { recursive: true });

/** Builder frame point at the centre of the written extract. */
const centre = { x: 1400, y: 290 };
const half = { x: 1700, y: 500 };
const provisional = createGeoReference({ lon: 11, lat: 48 });
const corner = (x: number, y: number) => localToLonLat(provisional, { x, y });
const nw = corner(-half.x, -half.y);
const se = corner(half.x, half.y);
const bbox: [number, number, number, number] = [nw.lon, se.lat, se.lon, nw.lat];
// The importer's frame is the bbox centre's; writing with the same reference keeps the frames equal
// up to `centre`.
const ref: GeoReference = createGeoReference({
  lon: (bbox[0] + bbox[2]) / 2,
  lat: (bbox[1] + bbox[3]) / 2,
});
const toImported = (p: Vec2) => ({ x: p.x - centre.x, y: p.y - centre.y });
const fromImported = (p: Vec2) => ({ x: p.x + centre.x, y: p.y + centre.y });

/** OSM XML of the builder's airport and its access roads. `widths`: tag runway and taxi ways
 * with the builder's widths. */
function writeOsm(city: City, widths: boolean) {
  const airport = city.airport!;
  let next = 1;
  const nodes: string[] = [];
  const ways: string[] = [];
  const tags = (t: Record<string, string | undefined>) =>
    Object.entries(t)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `<tag k="${k}" v="${v}"/>`)
      .join('');
  const addNode = (p: Vec2, t: Record<string, string | undefined> = {}) => {
    const id = next++;
    const { lon, lat } = localToLonLat(ref, toImported(p));
    nodes.push(
      `<node id="${id}" lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}">${tags(t)}</node>`,
    );
    return id;
  };
  const addWay = (nd: number[], t: Record<string, string | undefined>) => {
    const id = next++;
    ways.push(`<way id="${id}">${nd.map((r) => `<nd ref="${r}"/>`).join('')}${tags(t)}</way>`);
    return id;
  };
  const area = (ring: Vec2[], t: Record<string, string | undefined>) => {
    const ids = ring.map((p) => addNode(p));
    return addWay([...ids, ids[0]!], t);
  };

  const holdAt = new Map(Object.values(airport.holdingPositions).map((h) => [h.node, h]));
  const padAt = new Set(airport.turnPads.map((t) => t.node));
  const osmNode = new Map<string, number>();
  for (const n of Object.values(airport.nodes)) {
    const hold = holdAt.get(n.id);
    osmNode.set(
      n.id,
      addNode(n.pos, {
        ...(hold && {
          aeroway: 'holding_position',
          'holding_position:type': hold.kind,
          ref: hold.ref,
        }),
        ...(padAt.has(n.id) && { aeroway: 'turn_pad' }),
      }),
    );
  }
  // One way per runway, per taxiway or taxilane ref, and per lead-in.
  const groups = new Map<string, AirsideEdge[]>();
  for (const e of Object.values(airport.edges)) {
    const key = e.kind === 'lead_in' ? e.id : `${e.kind}|${e.ref}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  for (const list of groups.values()) {
    const degree = new Map<string, number>();
    for (const e of list) for (const k of [e.from, e.to]) degree.set(k, (degree.get(k) ?? 0) + 1);
    const starts = [...degree].filter(([, d]) => d === 1).map(([k]) => k);
    if (starts.length !== 2 || [...degree.values()].some((d) => d > 2))
      throw new Error(`Edges ${list.map((e) => e.id).join(', ')} are not one path`);
    const first = list[0]!;
    if (first.kind === 'lead_in') {
      const stand = airport.stands[first.stand!]!;
      // The lead-in runs from the taxi network to the stop position.
      const stop = Object.values(airport.nodes).find((n) => distance(n.pos, stand.pos) < 1e-6)!;
      const root = first.from === stop.id ? first.to : first.from;
      addWay([osmNode.get(root)!, osmNode.get(stop.id)!], {
        aeroway: 'parking_position',
        ref: stand.ref,
        surface: first.surface,
      });
      continue;
    }
    // Start at the western (then northern) end, so the runway runs from 09.
    starts.sort((a, b) => {
      const p = airport.nodes[a]!.pos,
        q = airport.nodes[b]!.pos;
      return p.x - q.x || p.y - q.y;
    });
    const path = [starts[0]!];
    const left = new Set(list);
    while (left.size) {
      const at = path.at(-1)!;
      const e = [...left].find((edge) => edge.from === at || edge.to === at)!;
      left.delete(e);
      path.push(e.from === at ? e.to : e.from);
    }
    const width = new Set(list.map((e) => e.widthM));
    if (width.size !== 1) throw new Error(`Ways of ${first.ref} differ in width`);
    addWay(
      path.map((k) => osmNode.get(k)!),
      {
        aeroway: first.kind,
        ref: first.ref,
        ...(widths && { width: String(first.widthM) }),
        surface: first.surface,
      },
    );
  }
  for (const g of Object.values(airport.gates)) addNode(g.pos, { aeroway: 'gate', ref: g.ref });
  area(airport.boundary![0]!, { aeroway: 'aerodrome', name: airport.name ?? undefined });
  for (const s of airport.surfaces) {
    if (s.kind === 'helipad') continue;
    area(s.rings[0]!, {
      aeroway: s.kind,
      ...(s.kind !== 'apron' && { area: 'yes' }),
      name: s.name,
      ref: s.ref,
    });
  }
  for (const t of Object.values(airport.terminals))
    area(t.rings[0]!, {
      aeroway: 'terminal',
      building: 'terminal',
      name: t.name,
      height: String(14),
    });
  for (const h of airport.hangars)
    area(h.rings[0]!, {
      aeroway: 'hangar',
      building: 'hangar',
      name: h.name,
      ref: h.ref,
      height: String(12),
    });
  for (const h of Object.values(airport.helipads))
    area(h.ring!, { aeroway: 'helipad', ref: h.ref, name: h.name });
  // The landside access loop, as the roads the importer needs to load a city at all.
  const roadNode = new Map<string, number>();
  for (const n of Object.values(city.nodes)) roadNode.set(n.id, addNode(n.pos));
  for (const r of Object.values(city.roads))
    addWay([roadNode.get(r.from)!, roadNode.get(r.to)!], {
      highway: 'service',
      name: r.name,
      maxspeed: '30',
    });
  const [w, s, e, n] = bbox;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<osm version="0.6" generator="cityflows airport-round-trip"><bounds minlat="${s}" minlon="${w}" maxlat="${n}" maxlon="${e}"/>\n${nodes.join('\n')}\n${ways.join('\n')}\n</osm>\n`;
}

function load(xml: string) {
  const result = importOsm(xml, { importerVersion: 'round-trip', bbox, terrain: false });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  // A copy of the airport back in the builder's frame; the city stays as imported.
  const airport = structuredClone(result.city.airport!);
  const move = (p: Vec2) => Object.assign(p, fromImported(p));
  const seen = new Set<Vec2>();
  const once = (p: Vec2) => {
    if (!seen.has(p)) {
      seen.add(p);
      move(p);
    }
  };
  for (const n of Object.values(airport.nodes)) once(n.pos);
  for (const e of Object.values(airport.edges)) e.line.forEach(once);
  for (const r of Object.values(airport.runways))
    for (const end of r.ends) [end.pos, end.threshold.pos].forEach(once);
  for (const s of Object.values(airport.stands)) once(s.pos);
  for (const g of Object.values(airport.gates)) once(g.pos);
  for (const h of Object.values(airport.helipads)) [h.pos, ...(h.ring ?? [])].forEach(once);
  for (const t of Object.values(airport.terminals)) t.rings.flat().forEach(once);
  for (const h of airport.hangars) h.rings.flat().forEach(once);
  for (const s of airport.surfaces) s.rings.flat().forEach(once);
  for (const t of airport.turnPads) once(t.pos);
  airport.boundary?.flat().forEach(once);
  for (const c of airport.roadCrossings) once(c.pos);
  return { city: result.city, airport, diagnostics: result.diagnostics };
}

const tol = 0.05;
const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2));
const at = (p: Vec2) => `(${fmt(p.x)}, ${fmt(p.y)})`;
const deg = (a: number) => `${((a * 180) / Math.PI).toFixed(1)}°`;
const ringText = (ring: Vec2[]) =>
  ring.length === 4 && ring[0]!.x === ring[3]!.x
    ? `${at(ring[0]!)}–${at(ring[2]!)}`
    : `${ring.length} points`;
const ringsDiffer = (a: Vec2[], b: Vec2[]) =>
  a.length !== b.length || a.some((p, i) => distance(p, b[i]!) > tol);
const angleDiff = (a: number, b: number) => {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
};

/** One row per element and field that differs. */
function compare(built: Airport, got: Airport): { rows: Row[]; nodeMatch: Map<string, string> } {
  const rows: Row[] = [];
  const row = (kind: string, id: string, field: string, builder: unknown, importer: unknown) =>
    rows.push({ kind, id, field, builder: String(builder), importer: String(importer) });

  // Nodes by position.
  const nodeMatch = new Map<string, string>();
  const gotNodes = Object.values(got.nodes);
  const matched = new Set<string>();
  for (const n of Object.values(built.nodes)) {
    const m = gotNodes.find((g) => distance(g.pos, n.pos) < tol);
    if (m) {
      nodeMatch.set(n.id, m.id);
      matched.add(m.id);
    } else row('node', n.id, 'position', at(n.pos), 'missing');
  }
  for (const g of gotNodes)
    if (!matched.has(g.id))
      row('node', g.id, 'position', 'none', `${at(g.pos)} (${g.provenance.source})`);

  const elementKind = (e: AirsideEdge) =>
    e.kind === 'runway' ? 'runway' : e.kind === 'lead_in' ? 'lead-in' : 'taxiway/taxilane';
  const name = (e: AirsideEdge, nodes: Airport['nodes']) =>
    `${e.id} ${e.ref ?? ''} ${at(nodes[e.from]!.pos)}–${at(nodes[e.to]!.pos)}`;
  const gotEdges = Object.values(got.edges);
  const usedEdges = new Set<string>();
  const edgeMatch = new Map<string, string>();
  for (const e of Object.values(built.edges)) {
    const ends = [nodeMatch.get(e.from), nodeMatch.get(e.to)];
    const m = gotEdges.find(
      (g) => (g.from === ends[0] && g.to === ends[1]) || (g.from === ends[1] && g.to === ends[0]),
    );
    const id = name(e, built.nodes);
    if (!m) {
      row(elementKind(e), id, 'link', 'edge', 'missing');
      continue;
    }
    usedEdges.add(m.id);
    edgeMatch.set(e.id, m.id);
    if (m.kind !== e.kind) row(elementKind(e), id, 'kind', e.kind, m.kind);
    if ((m.ref ?? '') !== (e.ref ?? '')) row(elementKind(e), id, 'ref', e.ref, m.ref);
    if (Math.abs(m.widthM - e.widthM) > 1e-6)
      row(
        elementKind(e),
        id,
        'width',
        `${e.widthM} m`,
        `${m.widthM} m${m.provenance.inferred?.includes('widthM') ? ' (inferred)' : ''}`,
      );
    if (m.maxCode !== e.maxCode) row(elementKind(e), id, 'code', e.maxCode, m.maxCode);
    if (m.surface !== e.surface) row(elementKind(e), id, 'surface', e.surface, m.surface);
    if (m.layer !== e.layer) row(elementKind(e), id, 'layer', e.layer, m.layer);
    if (m.oneway !== e.oneway) row(elementKind(e), id, 'oneway', e.oneway, m.oneway);
    if ((e.stand ? built.stands[e.stand]!.ref : '') !== (m.stand ? got.stands[m.stand]!.ref : ''))
      row(elementKind(e), id, 'link', `stand ${e.stand}`, `stand ${m.stand}`);
    const dl = Math.abs(polylineLength(m.line) - polylineLength(e.line));
    if (dl > tol)
      row(
        elementKind(e),
        id,
        'position',
        `${fmt(polylineLength(e.line))} m long`,
        `${fmt(polylineLength(m.line))} m long`,
      );
  }
  for (const g of gotEdges)
    if (!usedEdges.has(g.id))
      row(elementKind(g), name(g, got.nodes), 'link', 'none', `${g.kind} (${g.provenance.source})`);

  // Runways.
  const [br] = Object.values(built.runways);
  const [gr, ...moreRunways] = Object.values(got.runways);
  if (!gr) row('runway', br!.id, 'link', br!.ref, 'missing');
  else {
    const id = `${br!.id} ${br!.ref}`;
    if (moreRunways.length) row('runway', id, 'count', 1, 1 + moreRunways.length);
    if (gr.ref !== br!.ref) row('runway', id, 'ref', br!.ref, gr.ref);
    if (Math.abs(gr.lengthM - br!.lengthM) > tol)
      row('runway', id, 'position', `${br!.lengthM} m long`, `${fmt(gr.lengthM)} m long`);
    if (gr.widthM !== br!.widthM) row('runway', id, 'width', br!.widthM, gr.widthM);
    if (gr.maxCode !== br!.maxCode) row('runway', id, 'code', br!.maxCode, gr.maxCode);
    if (gr.surface !== br!.surface) row('runway', id, 'surface', br!.surface, gr.surface);
    const edges = (list: string[], match?: Map<string, string>) =>
      list.map((e) => (match ? match.get(e) : e)).join(' ');
    if (edges(br!.edges, edgeMatch) !== edges(gr.edges))
      row('runway', id, 'link', `edges ${br!.edges.length}`, `edges ${gr.edges.length}`);
    br!.ends.forEach((end, i) => {
      const g = gr.ends[i]!;
      const endId = `${id} end ${end.designator}`;
      if (g.designator !== end.designator)
        row('threshold/turn pad', endId, 'ref', end.designator, g.designator);
      if (nodeMatch.get(end.node) !== g.node)
        row('threshold/turn pad', endId, 'position', at(end.pos), at(g.pos));
      if (nodeMatch.get(end.threshold.node) !== g.threshold.node)
        row(
          'threshold/turn pad',
          endId,
          'position',
          `threshold ${at(end.threshold.pos)}`,
          `threshold ${at(g.threshold.pos)}`,
        );
      if (Math.abs(g.displacedM - end.displacedM) > tol)
        row(
          'threshold/turn pad',
          endId,
          'position',
          `displaced ${end.displacedM} m`,
          `displaced ${fmt(g.displacedM)} m`,
        );
      if (angleDiff(g.heading, end.heading) > 1e-4)
        row('threshold/turn pad', endId, 'heading', deg(end.heading), deg(g.heading));
    });
  }

  // Holding positions by node.
  const gotHolds = Object.values(got.holdingPositions);
  const usedHolds = new Set<string>();
  for (const h of Object.values(built.holdingPositions)) {
    const id = `${h.id} ${h.ref ?? ''}`;
    const m = gotHolds.find((g) => g.node === nodeMatch.get(h.node));
    if (!m) {
      row('holding position', id, 'link', at(built.nodes[h.node]!.pos), 'missing');
      continue;
    }
    usedHolds.add(m.id);
    if ((m.ref ?? '') !== (h.ref ?? '')) row('holding position', id, 'ref', h.ref, m.ref);
    if (m.kind !== h.kind) row('holding position', id, 'kind', h.kind, m.kind);
    if ((m.runway === null) !== (h.runway === null))
      row('holding position', id, 'link', `runway ${h.runway}`, `runway ${m.runway}`);
    if (m.side !== h.side) row('holding position', id, 'side', h.side, m.side);
    if ((h.toward ? edgeMatch.get(h.toward) : null) !== m.toward)
      row('holding position', id, 'link', `toward ${h.toward}`, `toward ${m.toward}`);
  }
  for (const g of gotHolds)
    if (!usedHolds.has(g.id))
      row('holding position', g.id, 'link', 'none', at(got.nodes[g.node]!.pos));

  // Gates and stands by ref.
  const gateRef = (a: Airport, id: string | null) => (id ? (a.gates[id]?.ref ?? id) : 'none');
  const gotGates = Object.values(got.gates);
  for (const g of Object.values(built.gates)) {
    const m = gotGates.find((x) => x.ref === g.ref);
    const id = `${g.id} ${g.ref}`;
    if (!m) {
      row('gate', id, 'link', at(g.pos), 'missing');
      continue;
    }
    if (distance(m.pos, g.pos) > tol) row('gate', id, 'position', at(g.pos), at(m.pos));
    if ((m.terminal === null) !== (g.terminal === null))
      row('gate', id, 'link', `terminal ${g.terminal}`, `terminal ${m.terminal}`);
  }
  if (gotGates.length !== Object.keys(built.gates).length)
    row('gate', 'all', 'count', Object.keys(built.gates).length, gotGates.length);
  const gotStands = Object.values(got.stands);
  for (const s of Object.values(built.stands)) {
    const m = gotStands.find((x) => x.ref === s.ref);
    const id = `${s.id} ${s.ref}`;
    if (!m) {
      row('stand', id, 'link', at(s.pos), 'missing');
      continue;
    }
    if (m.kind !== s.kind) row('stand', id, 'kind', s.kind, m.kind);
    if (m.maxCode !== s.maxCode) row('stand', id, 'code', s.maxCode, m.maxCode);
    if (distance(m.pos, s.pos) > tol) row('stand', id, 'position', at(s.pos), at(m.pos));
    if (angleDiff(m.heading, s.heading) > 1e-3)
      row('stand', id, 'heading', deg(s.heading), deg(m.heading));
    if (gateRef(built, s.gate) !== gateRef(got, m.gate))
      row('stand', id, 'link', `gate ${gateRef(built, s.gate)}`, `gate ${gateRef(got, m.gate)}`);
    if (s.leadIn.map((e) => edgeMatch.get(e)).join() !== m.leadIn.join())
      row('stand', id, 'link', `lead-in ${s.leadIn.join(' ')}`, `lead-in ${m.leadIn.join(' ')}`);
  }
  if (gotStands.length !== Object.keys(built.stands).length)
    row('stand', 'all', 'count', Object.keys(built.stands).length, gotStands.length);

  // Helipads, hangars, terminals, surfaces, turn pads, crossings, the aerodrome.
  const builtPads = Object.values(built.helipads);
  const gotPads = Object.values(got.helipads);
  if (gotPads.length !== builtPads.length)
    row('helipad', 'all', 'count', builtPads.length, gotPads.length);
  for (const h of builtPads) {
    const m = gotPads.find((x) => x.ref === h.ref);
    const id = `${h.id} ${h.ref}`;
    if (!m) row('helipad', id, 'link', at(h.pos), 'missing');
    else {
      if (distance(m.pos, h.pos) > tol) row('helipad', id, 'position', at(h.pos), at(m.pos));
      if (ringsDiffer(h.ring ?? [], m.ring ?? []))
        row('helipad', id, 'position', ringText(h.ring ?? []), ringText(m.ring ?? []));
      if ((m.name ?? '') !== (h.name ?? '')) row('helipad', id, 'name', h.name, m.name);
    }
  }
  if (got.hangars.length !== built.hangars.length)
    row('hangar', 'all', 'count', built.hangars.length, got.hangars.length);
  for (const h of built.hangars) {
    const m = got.hangars.find((x) => x.ref === h.ref);
    const id = `${h.ref} ${h.name}`;
    if (!m) row('hangar', id, 'link', ringText(h.rings[0]!), 'missing');
    else {
      if (ringsDiffer(h.rings[0]!, m.rings[0]!))
        row('hangar', id, 'position', ringText(h.rings[0]!), ringText(m.rings[0]!));
      if (m.name !== h.name) row('hangar', id, 'name', h.name, m.name);
    }
  }
  const builtTerminals = Object.values(built.terminals);
  const gotTerminals = Object.values(got.terminals);
  if (gotTerminals.length !== builtTerminals.length)
    row('apron', 'terminals', 'count', builtTerminals.length, gotTerminals.length);
  for (const t of builtTerminals) {
    const m = gotTerminals.find((x) => x.name === t.name);
    const id = `${t.id} ${t.name} (terminal)`;
    if (!m) row('apron', id, 'link', ringText(t.rings[0]!), 'missing');
    else {
      if (ringsDiffer(t.rings[0]!, m.rings[0]!))
        row('apron', id, 'position', ringText(t.rings[0]!), ringText(m.rings[0]!));
      if (m.group !== t.group) row('apron', id, 'link', `group ${t.group}`, `group ${m.group}`);
    }
  }
  const surfaceKey = (s: Airport['surfaces'][number]) => `${s.kind} ${s.name ?? s.ref ?? ''}`;
  for (const s of built.surfaces) {
    const kind =
      s.kind === 'turn_pad' ? 'threshold/turn pad' : s.kind === 'helipad' ? 'helipad' : 'apron';
    const m = got.surfaces.find((x) => surfaceKey(x) === surfaceKey(s));
    if (!m) row(kind, surfaceKey(s), 'link', ringText(s.rings[0]!), 'missing');
    else if (ringsDiffer(s.rings[0]!, m.rings[0]!))
      row(kind, surfaceKey(s), 'position', ringText(s.rings[0]!), ringText(m.rings[0]!));
  }
  for (const s of got.surfaces)
    if (!built.surfaces.some((x) => surfaceKey(x) === surfaceKey(s)))
      row('apron', surfaceKey(s), 'link', 'none', ringText(s.rings[0]!));
  if (got.turnPads.length !== built.turnPads.length)
    row(
      'threshold/turn pad',
      'turn pad nodes',
      'count',
      built.turnPads.length,
      got.turnPads.length,
    );
  for (const t of built.turnPads) {
    const m = got.turnPads.find((x) => distance(x.pos, t.pos) < tol);
    if (!m) row('threshold/turn pad', `turn pad ${at(t.pos)}`, 'link', 'node', 'missing');
    else if ((t.node ? nodeMatch.get(t.node) : undefined) !== m.node)
      row('threshold/turn pad', `turn pad ${at(t.pos)}`, 'link', t.node, m.node);
  }
  if (got.roadCrossings.length !== built.roadCrossings.length)
    row('crossing', 'all', 'count', built.roadCrossings.length, got.roadCrossings.length);
  if (got.name !== built.name) row('apron', 'aerodrome', 'name', built.name, got.name);
  if (ringsDiffer(built.boundary![0]!, got.boundary?.[0] ?? []))
    row(
      'apron',
      'aerodrome boundary',
      'position',
      ringText(built.boundary![0]!),
      ringText(got.boundary?.[0] ?? []),
    );
  return { rows, nodeMatch };
}

const counts = (a: Airport) => ({
  nodes: Object.keys(a.nodes).length,
  edges: Object.keys(a.edges).length,
  runway: Object.values(a.edges).filter((e) => e.kind === 'runway').length,
  taxiway: Object.values(a.edges).filter((e) => e.kind === 'taxiway').length,
  taxilane: Object.values(a.edges).filter((e) => e.kind === 'taxilane').length,
  leadIn: Object.values(a.edges).filter((e) => e.kind === 'lead_in').length,
  stands: Object.keys(a.stands).length,
  holds: Object.keys(a.holdingPositions).length,
  gates: Object.keys(a.gates).length,
  helipads: Object.keys(a.helipads).length,
  hangars: a.hangars.length,
  terminals: Object.keys(a.terminals).length,
  surfaces: a.surfaces.length,
  turnPads: a.turnPads.length,
  crossings: a.roadCrossings.length,
});

/** An hour of the default schedule from 07:00, the airside as the app compiles it. */
function flightHour(city: City) {
  const compiled = compile(city);
  if (!compiled.ok || !compiled.compiled.airside) return { loaded: false as const };
  const fleet = compiled.compiled.airside;
  const aircraft = createAircraftFleet(fleet, 1);
  const startS = 7 * 3600;
  const events = { landed: 0, parked: 0, offBlock: 0, departed: 0, goAround: 0 };
  const drain = aircraft.drainEvents;
  aircraft.drainEvents = () => {
    const list = drain();
    for (const e of list) {
      if (e.kind === 'landed') events.landed++;
      if (e.kind === 'parked') events.parked++;
      if (e.kind === 'off-block') events.offBlock++;
      if (e.kind === 'departed') events.departed++;
      if (e.kind === 'go-around') events.goAround++;
    }
    return list;
  };
  const wall = performance.now();
  const operations = createFlightOperations(aircraft, 1, startS);
  for (let t = startS; t <= startS + 3600; t++) {
    operations.step(t);
    aircraft.step(t);
  }
  const m = operations.metrics();
  return {
    loaded: true as const,
    wallS: (performance.now() - wall) / 1000,
    ...events,
    scheduledDay: m.scheduled,
    completed: m.completed,
    diverted: m.diverted,
    meanDelayS: Math.round(m.meanDelayS),
    worstDelayS: Math.round(m.worstDelayS),
  };
}

// The picture: each layout, builder above and import below; edges coloured by code.
const codeColour: Record<string, string> = {
  A: '#8e8e93',
  B: '#8e8e93',
  C: '#34c759',
  D: '#ff9500',
  E: '#007aff',
  F: '#af52de',
  null: '#ff3b30',
};
function panel(a: Airport, title: string, y0: number) {
  const s = 0.3;
  const X = (x: number) => ((x + 150) * s).toFixed(1);
  const Y = (y: number) => (y0 + 24 + (y + 130) * s).toFixed(1);
  const poly = (ring: Vec2[], fill: string, stroke = 'none') =>
    `<polygon points="${ring.map((p) => `${X(p.x)},${Y(p.y)}`).join(' ')}" fill="${fill}" stroke="${stroke}" stroke-width="0.6"/>`;
  const out: string[] = [
    `<text x="6" y="${y0 + 16}" font-size="13" font-weight="bold">${title}</text>`,
  ];
  if (a.boundary) out.push(poly(a.boundary[0]!, 'none', '#c7c7cc'));
  for (const sf of a.surfaces)
    out.push(
      poly(
        sf.rings[0]!,
        sf.kind === 'apron' ? '#e5e5ea' : sf.kind === 'helipad' ? '#d1d1d6' : '#d8d8dc',
      ),
    );
  for (const t of Object.values(a.terminals)) out.push(poly(t.rings[0]!, '#aeaeb2'));
  for (const h of a.hangars) out.push(poly(h.rings[0]!, '#aeaeb2'));
  for (const e of Object.values(a.edges)) {
    const pts = e.line.map((p) => `${X(p.x)},${Y(p.y)}`).join(' ');
    const colour = e.kind === 'runway' ? '#3a3a3c' : codeColour[String(e.maxCode)]!;
    out.push(
      `<polyline points="${pts}" fill="none" stroke="${colour}" stroke-width="${(e.widthM * s).toFixed(1)}" stroke-linecap="round" opacity="${e.kind === 'runway' ? 1 : 0.85}"/>`,
    );
  }
  for (const r of Object.values(a.runways))
    out.push(
      `<text x="${X(1400)}" y="${Y(-40)}" font-size="9" text-anchor="middle">runway ${r.ref} ${r.widthM} m code ${r.maxCode}</text>`,
    );
  for (const h of Object.values(a.holdingPositions)) {
    const p = a.nodes[h.node]!.pos;
    out.push(
      `<line x1="${X(p.x - 18)}" y1="${Y(p.y)}" x2="${X(p.x + 18)}" y2="${Y(p.y)}" stroke="#ff9500" stroke-width="2"/>`,
      `<text x="${X(p.x + 22)}" y="${Y(p.y + 4)}" font-size="8">${h.ref ?? ''} ${h.kind}</text>`,
    );
  }
  for (const st of Object.values(a.stands))
    out.push(
      `<circle cx="${X(st.pos.x)}" cy="${Y(st.pos.y)}" r="2.2" fill="${codeColour[String(st.maxCode)]}"/>`,
      `<text x="${X(st.pos.x)}" y="${Y(st.pos.y)}" dx="-5" dy="2.5" font-size="7" text-anchor="end" transform="rotate(-90 ${X(st.pos.x)} ${Y(st.pos.y)})">${st.ref} ${st.maxCode} ${st.kind}</text>`,
    );
  for (const g of Object.values(a.gates))
    out.push(
      `<rect x="${(+X(g.pos.x) - 1.5).toFixed(1)}" y="${(+Y(g.pos.y) - 1.5).toFixed(1)}" width="3" height="3" fill="#5856d6"/>`,
    );
  for (const h of Object.values(a.helipads))
    out.push(`<circle cx="${X(h.pos.x)}" cy="${Y(h.pos.y)}" r="3" fill="none" stroke="#ff2d55"/>`);
  return out.join('\n');
}

/** Phase 2: each generated airport's codes against the intended ones, and its diagnostics. */
function generatedRoundTrip() {
  const lines = [
    '| Runway | Stands | Element | Ref | Intended | Imported |',
    '|---|---|---|---|---|---|',
  ];
  const results: Record<string, unknown>[] = [];
  for (const runwayM of [1200, 2000, 2800])
    for (const stands of [4, 8, 12]) {
      const options = { seed: 1, runwayM, stands };
      const xml = generateAirport(options);
      const { intent } = planAirport(options);
      const result = importOsm(xml, generatedImportOptions());
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
      const got = result.city.airport!;
      const rows: { kind: string; ref: string; intended: string; imported: string }[] = [];
      const runways = Object.values(got.runways);
      rows.push({
        kind: 'runway',
        ref: intent.runway.ref,
        intended: intent.runway.code,
        imported: runways.map((r) => `${r.maxCode} (${r.ref}, ${r.widthM} m)`).join(' '),
      });
      for (const t of intent.taxi) {
        const codes = new Set(
          Object.values(got.edges)
            .filter((e) => e.kind === t.kind && e.ref === t.ref)
            .map((e) => String(e.maxCode)),
        );
        rows.push({ kind: t.kind, ref: t.ref, intended: t.code, imported: [...codes].join('/') });
      }
      for (const s of intent.stands) {
        const stand = Object.values(got.stands).find((x) => x.ref === s.ref);
        rows.push({
          kind: 'stand',
          ref: s.ref,
          intended: s.code,
          imported: stand ? `${stand.maxCode} (${stand.kind})` : 'missing',
        });
      }
      const differ = rows.filter((r) => r.imported.split(' ')[0] !== r.intended);
      const holds = Object.values(got.holdingPositions)
        .map((h) => h.ref ?? '')
        .sort();
      results.push({
        runwayM,
        stands,
        sameXml: generateAirport(options) === xml,
        airportDiagnostics: result.diagnostics.filter((d) => d.code.startsWith('airport')),
        diagnostics: result.diagnostics.map((d) => d.code),
        runwayLengthM: runways.map((r) => Math.round(r.lengthM * 10) / 10),
        holds: { intended: intent.holds, imported: holds },
        gates: Object.keys(got.gates).length,
        crossings: got.roadCrossings.length,
        codesDiffer: differ,
        counts: counts(got),
      });
      for (const r of rows)
        lines.push(
          `| ${runwayM} | ${stands} | ${r.kind} | ${r.ref} | ${r.intended} | ${r.imported} |`,
        );
    }
  writeFileSync(join(outDir!, 'generated.md'), lines.join('\n') + '\n');
  writeFileSync(join(outDir!, 'generated.json'), JSON.stringify(results, null, 2));
  console.log(
    JSON.stringify(
      results.map((r) => ({ ...r, counts: undefined, diagnostics: undefined })),
      null,
      1,
    ),
  );
}

function syntheticRoundTrip() {
  const report: string[] = [];
  const panels: string[] = [];
  const summary: Record<string, unknown> = {};
  let y = 0;
  for (const layout of ['parallel', 'backtrack'] as Layout[]) {
    const city = syntheticAirport(1, layout);
    const built = city.airport!;
    const xml = writeOsm(city, true);
    writeFileSync(join(outDir, `${layout}.osm`), xml);
    const imported = load(xml);
    const got = imported.airport;
    const { rows } = compare(built, got);
    // Without width tags: what the code rules give from the gaps alone.
    const bare = load(writeOsm(city, false)).airport;
    const bareRows = compare(built, bare).rows.filter((r) => r.field === 'code');
    const builtHour = flightHour(city);
    const gotHour = flightHour(imported.city);
    summary[layout] = {
      builder: counts(built),
      importer: counts(got),
      diagnostics: imported.diagnostics.filter((d) => d.code.startsWith('airport')),
      differences: rows.length,
      codeDifferencesWithoutWidthTags: bareRows.length,
      flightHour: { builder: builtHour, importer: gotHour },
    };
    report.push(
      `### ${layout}\n`,
      '| Element | Id | syntheticAirport() | Importer | Field | Classification |',
      '|---|---|---|---|---|---|',
      ...rows.map((r) => `| ${r.kind} | ${r.id} | ${r.builder} | ${r.importer} | ${r.field} | |`),
      '',
      `#### ${layout}, code differences without width tags\n`,
      '| Element | Id | syntheticAirport() | Importer | Field | Classification |',
      '|---|---|---|---|---|---|',
      ...bareRows.map(
        (r) => `| ${r.kind} | ${r.id} | ${r.builder} | ${r.importer} | ${r.field} | |`,
      ),
      '',
    );
    panels.push(panel(built, `${layout}: syntheticAirport()`, y));
    y += 270;
    panels.push(panel(got, `${layout}: written as OSM and imported`, y));
    y += 270;
  }
  writeFileSync(join(outDir, 'differences.md'), report.join('\n'));
  const legend = Object.entries(codeColour)
    .filter(([k]) => ['C', 'D', 'E', 'F', 'null'].includes(k))
    .map(
      ([k, c], i) =>
        `<rect x="${6 + i * 70}" y="${y + 4}" width="12" height="8" fill="${c}"/><text x="${22 + i * 70}" y="${y + 12}" font-size="10">code ${k === 'null' ? 'none' : k}</text>`,
    )
    .join('');
  writeFileSync(
    join(outDir, 'airports.svg'),
    `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="${y + 20}" font-family="Arial, sans-serif"><rect width="100%" height="100%" fill="#f5f5f2"/>\n${panels.join('\n')}\n${legend}<text x="${6 + 5 * 70}" y="${y + 12}" font-size="10">stubs to the terminal: lead-ins; orange bar: hold; square: gate; ring: helipad; label: stand ref, code, kind</text></svg>\n`,
  );
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

/** Phase 4: an organic city of 7 blocks with the largest airport, as the app makes it, saved as a
 * project for `bench/airside-delay.ts`. */
async function dayProject(path: string) {
  const options = {
    pattern: 'organic' as const,
    seed: 1,
    blocks: 7,
    airport: { runwayM: 2800, stands: 12 },
  };
  const result = makeGeneratedCity(options);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  const scenario = defaultScenario('grid5x5');
  scenario.id = 'generated';
  scenario.name = result.city.name;
  writeFileSync(path, await saveProjectJson({ city: result.city, scenarios: [scenario] }));
}

const projectAt = process.argv.indexOf('--project');
if (projectAt > 0) await dayProject(process.argv[projectAt + 1]!);
else if (process.argv.includes('--generated')) generatedRoundTrip();
else syntheticRoundTrip();
