import { polylineLength } from '../../geo/polyline';
import { intoInnerLane, type CompiledCity, type Diagnostic } from '../../network';
import { isSignalCrossing, MINI_ROUNDABOUT } from '../../network/junctions';
import { DESIGN_CAR } from '../../network/stops';
import type { City, Node, Road } from '../../schema';
import { generateGroupSignalProgram, generateSignalProgram } from '../../network/signal-program';
import type { OsmData } from './parse';

export function isControlJunction(id: string, roads: Road[]): boolean {
  const incident = roads.filter((r) => r.from === id || r.to === id);
  const degree = new Set(incident.map((r) => (r.from === id ? r.to : r.from))).size;
  return (
    degree >= 3 ||
    (degree === 2 &&
      incident.some((a) =>
        incident.some(
          (b) =>
            !(a.name && a.name === b.name) &&
            !a.provenance.osmIds!.some((id) => b.provenance.osmIds!.includes(id)),
        ),
      ))
  );
}

// Snapshot the original directed distances and source ids before contraction changes either.
export function captureControls(city: City, roads: Road[], signals: string[]) {
  const signalIds = new Set(signals);
  const sources = Object.values(city.nodes)
    .filter((n) => signalIds.has(n.id) || n.control === 'stop' || n.control === 'yield')
    .map((n) => ({
      id: n.id,
      osmIds: [...n.provenance.osmIds!],
      control: signalIds.has(n.id) ? ('signal' as const) : n.control,
    }));
  const junctions = new Set(Object.keys(city.nodes).filter((id) => isControlJunction(id, roads)));
  for (const source of sources) {
    if (junctions.has(source.id)) continue;
    city.nodes[source.id]!.control = 'uncontrolled';
    city.nodes[source.id]!.minorRoads = [];
  }
  return {
    sources,
    junctions,
    edges: roads.map((r) => ({
      id: r.id,
      from: r.from,
      to: r.to,
      length: polylineLength(r.centerline),
    })),
  };
}

// Follow only directed road paths, stopping at the first surviving junction within 60 m.
// Two-way approaches choose the nearest junction; canonical ids break ties.
export function relocateControls(
  city: City,
  captured: ReturnType<typeof captureControls>,
  representatives: Map<string, string>,
): string[] {
  const roads = Object.values(city.roads);
  const junctions = new Set(Object.keys(city.nodes).filter((id) => isControlJunction(id, roads)));
  const representative = (id: string) => representatives.get(id) ?? id;
  const signals = new Set<string>();
  const priority = ['uncontrolled', 'yield', 'stop', 'signal'];
  for (const node of Object.values(city.nodes)) {
    node.control = 'uncontrolled';
    node.minorRoads = [];
  }
  for (const source of captured.sources) {
    const queue = [{ id: source.id, length: 0, path: [] as string[] }];
    const visited = new Set<string>();
    let target: Node | undefined;
    let approach: string[] = [];
    while (queue.length) {
      queue.sort((a, b) => a.length - b.length || a.id.localeCompare(b.id));
      const current = queue.shift()!;
      if (visited.has(current.id)) continue;
      visited.add(current.id);
      const id = representative(current.id);
      if (captured.junctions.has(current.id) && junctions.has(id)) {
        target = city.nodes[id]!;
        approach = current.path.filter((road) => city.roads[road]?.to === id);
        if (!approach.length) {
          approach = captured.edges
            .filter((edge) => edge.to === source.id && city.roads[edge.id]?.to === id)
            .map((edge) => edge.id);
        }
        break;
      }
      for (const edge of captured.edges) {
        if (edge.from !== current.id || visited.has(edge.to)) continue;
        const length = current.length + edge.length;
        if (length <= 60) queue.push({ id: edge.to, length, path: [...current.path, edge.id] });
      }
    }
    if (!target) continue;
    if (target.id !== source.id || !captured.junctions.has(source.id)) {
      const highway =
        source.control === 'signal'
          ? 'traffic_signals'
          : source.control === 'yield'
            ? 'give_way'
            : 'stop';
      target.provenance.inferred!.push(
        ...source.osmIds.map((id) => `controlTransferred:${highway}:node/${id}`),
      );
    }
    if (source.control === 'signal') signals.add(target.id);
    else {
      if (priority.indexOf(source.control) > priority.indexOf(target.control))
        target.control = source.control;
      if (!captured.junctions.has(source.id))
        target.minorRoads = [...new Set([...target.minorRoads, ...approach])];
    }
  }
  return [...signals];
}

// A signal group switches an entire road pair. Require conflicting approach lanes to merge
// before the junction, rather than generating a group which can never receive a green.
export function assignSignalLanes(city: City, signals: string[], compiled: CompiledCity): boolean {
  let changed = false;
  for (const id of signals) {
    const node = city.nodes[id]!;
    const groups = new Map<string, number[]>();
    for (const idx of compiled.nodes[compiled.index.node.get(id)!]!.movements) {
      const m = compiled.movements[idx]!;
      const key = `${compiled.lanes[m.fromLane]!.road}>${compiled.lanes[m.toLane]!.road}`;
      const group = groups.get(key) ?? [];
      group.push(idx);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      // TASK-131: a car on a group's inner road was cleared at the group's entry and is never
      // stopped there, so its lanes merge as at an uncontrolled lane drop (Munich r:252#2 into
      // r:482 at n:246 kept its only movement).
      if (
        compiled.roads[compiled.lanes[compiled.movements[group[0]!]!.fromLane]!.road]!.group !==
        undefined
      )
        continue;
      const accepted: number[] = [];
      // A lane with no other way out keeps the shared target (Munich r:301 at n:294: the right
      // lane goes through and the left lane, which also turns left, gives it up).
      const others = (idx: number) => compiled.lanes[compiled.movements[idx]!.fromLane]!.out.length;
      for (const idx of [...group].sort((a, b) => others(a) - others(b) || a - b)) {
        const m = compiled.movements[idx]!;
        if (
          !accepted.some(
            (other) => m.conflicts.includes(other) && !intoInnerLane(compiled, m, other),
          )
        ) {
          accepted.push(idx);
          continue;
        }
        const from = compiled.lanes[m.fromLane]!,
          to = compiled.lanes[m.toLane]!;
        node.turnRules.push({
          from: compiled.roads[from.road]!.id,
          to: compiled.roads[to.road]!.id,
          fromLane: from.lane,
          toLane: to.lane,
          allowed: false,
          provenance: { source: 'osm', inferred: ['signalLaneAssignment'] },
        });
        changed = true;
      }
    }
  }
  return changed;
}

export function addSignal(
  city: City,
  node: Node,
  approachCount: number,
  compiled: CompiledCity,
  diagnostics: Diagnostic[],
  data?: OsmData,
): void {
  node.control = 'signal';
  node.signal = generateSignalProgram(city, node, approachCount, compiled, diagnostics);
  node.signal.turnOnRed = turnOnRed(data);
  if (node.signal.turnOnRed === undefined) delete node.signal.turnOnRed;
  node.provenance.inferred!.push('signal');
}

/**
 * TASK-504: signals joined by a link with no room for a waiting car are one junction group. A
 * link from one signal controller (a signalised group or a single signal node) into another whose
 * stop line leaves less than the design car and its gap (`DESIGN_CAR`, 6.5 m) is no waiting
 * place: a car standing at its line has its tail in the junction behind, and two controllers
 * that each hold a car for the other's green wait on each other (TASK-501). RiLSA runs closely
 * spaced signals as one node with one program, which keeps the area between them clear; UK
 * practice links such junctions on one controller (DMRB CD 123, TSRGD), and MUTCD 4D's
 * coordination serves a short link as part of the intersection. So the controllers become one
 * group: the link is an inner road, the group's one program (generated as any group's, TASK-161)
 * gives a car the green onto it only with the green through its far end, and the box rule
 * (TASK-131 phase 3) admits it only when it can leave. A signalised crossing between junctions
 * (TASK-348's `isSignalCrossing`) stays its own controller: in a group its crosswalk would lie on
 * an inner road, which carries none (TASK-131), and lose its walk green (Freiburg's n:545 at the
 * Leo-Wohleb-Straße slip road). Called on the compile with the placeholder programs, whose stop
 * lines are the final ones. A group the joined ones are absorbed into keeps the first one's
 * (provisional) id; nodes alone make a new group, `jg:<next>`.
 */
export function joinLinkedSignals(
  city: City,
  compiled: CompiledCity,
): { joined: boolean; absorbed: string[]; created: string[] } {
  const controller = (n: number) => {
    const node = compiled.nodes[n]!;
    return node.group === undefined ? node.id : compiled.groups![node.group]!.id;
  };
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    const up = parent.get(id) ?? id;
    return up === id ? id : root(up);
  };
  for (const road of compiled.roads) {
    if (road.group !== undefined) continue;
    const ends = [compiled.nodes[road.from]!, compiled.nodes[road.to]!];
    if (ends.some((node) => !node.signal || isSignalCrossing(node))) continue;
    if (
      !road.lanes.some((l) => {
        const lane = compiled.lanes[l]!;
        return lane.out.length && lane.stopM < DESIGN_CAR.lengthM + DESIGN_CAR.gapM;
      })
    )
      continue;
    const a = root(controller(road.from)),
      b = root(controller(road.to));
    if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
  }
  const sets = new Map<string, string[]>();
  for (const id of [...parent.keys()].sort()) {
    const top = root(id);
    sets.set(top, [...(sets.get(top) ?? [top]), id]);
  }
  const groups = (city.junctionGroups ??= {});
  const order = Object.keys(groups);
  const absorbed: string[] = [];
  const created: string[] = [];
  const placeholder = () => ({
    offsetS: 0,
    amberS: 3,
    allRedS: 1,
    phases: [{ durationS: 30, groups: [] }],
  });
  for (const set of sets.values()) {
    const joined = set
      .filter((id) => groups[id])
      .sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const nodes = [...new Set(set.flatMap((id) => (groups[id] ? groups[id].nodes : [id])))].sort();
    const members = new Set(nodes);
    const innerRoads = Object.values(city.roads)
      .filter((road) => members.has(road.from) && members.has(road.to))
      .map((road) => road.id)
      .sort();
    for (const id of nodes) city.nodes[id]!.signal = null;
    const id = joined[0] ?? `jg:${order.length + created.length}`;
    const osmIds = nodes.flatMap((n) => city.nodes[n]!.provenance.osmIds ?? []);
    groups[id] = {
      id,
      nodes,
      innerRoads,
      signal: placeholder(),
      provenance: {
        source: 'osm',
        osmIds,
        inferred: [...(groups[id]?.provenance.inferred ?? ['junctionGroup']), 'linkedSignals'],
      },
    };
    for (const other of joined.slice(1)) {
      delete groups[other];
      absorbed.push(other);
    }
    if (!joined.length) created.push(id);
  }
  if (!Object.keys(groups).length) delete city.junctionGroups;
  return { joined: sets.size > 0, absorbed, created };
}

/** TASK-131: a signalised junction group's one program, over its entry-to-exit chains. */
export function addGroupSignal(
  city: City,
  groupId: string,
  compiled: CompiledCity,
  diagnostics: Diagnostic[],
  data?: OsmData,
): void {
  const group = city.junctionGroups![groupId]!;
  group.signal = generateGroupSignalProgram(groupId, compiled, diagnostics);
  group.signal.turnOnRed = turnOnRed(data);
  if (group.signal.turnOnRed === undefined) delete group.signal.turnOnRed;
  group.provenance.inferred!.push('signal');
}

function turnOnRed(data?: OsmData): boolean | undefined {
  const countries = new Set(
    [...(data?.node ?? []), ...(data?.way ?? []), ...(data?.relation ?? [])].flatMap(({ tag }) => {
      const country =
        tag['addr:country'] ??
        tag['is_in:country_code'] ??
        tag['ISO3166-1:alpha2'] ??
        tag['ISO3166-1'] ??
        tag['is_in:country'];
      return country ? [country.trim().toUpperCase()] : [];
    }),
  );
  if (!countries.size) return undefined;
  return [...countries].every((c) =>
    ['US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA'].includes(c),
  );
}

/** Circulating OSM ways stay intact; only joining approaches give way. */
export function markRoundaboutEntries(city: City, data: OsmData): void {
  const ways = new Set(data.way.filter((w) => w.tag.junction === 'roundabout').map((w) => w.id));
  const ring = new Set(
    Object.values(city.roads)
      .filter((r) => r.provenance.osmIds?.some((id) => ways.has(id)))
      .map((r) => r.id),
  );
  const entries = new Set(
    Object.values(city.roads)
      .filter((r) => ring.has(r.id))
      .map((r) => r.to),
  );
  for (const id of entries) {
    const node = city.nodes[id]!;
    const minor = Object.values(city.roads)
      .filter((r) => r.to === id && !ring.has(r.id))
      .map((r) => r.id);
    if (!minor.length || node.control === 'signal') continue;
    node.control = 'yield';
    node.minorRoads = minor;
  }
}

/** TASK-269 (D4): a mini-roundabout (`MINI_ROUNDABOUT`, from `highway=mini_roundabout`) is a
 * painted disc, not a ring: one node where every entry gives way (to the traffic already on it,
 * and to cars arriving together from the side the circulating traffic comes from,
 * `CNode.miniRoundabout`). A signal keeps its program. */
export function markMiniRoundabouts(city: City): void {
  for (const node of Object.values(city.nodes)) {
    if (!node.provenance.inferred?.includes(MINI_ROUNDABOUT) || node.control === 'signal') continue;
    const entries = Object.values(city.roads)
      .filter((r) => r.to === node.id)
      .map((r) => r.id);
    if (!entries.length) continue;
    node.control = 'yield';
    node.minorRoads = entries;
  }
}

/** Explicit area country tags take precedence over the coarse geographic default. */
export function osmMarkingTheme(data: OsmData): City['markingTheme'] {
  const countries = [...data.relation, ...data.way, ...data.node].flatMap(({ tag }) => {
    const value =
      tag['addr:country'] ??
      tag['is_in:country_code'] ??
      tag['ISO3166-1:alpha2'] ??
      tag['ISO3166-1'] ??
      tag['is_in:country'];
    return value ? [value.trim().toUpperCase()] : [];
  });
  if (!countries.length) return undefined;
  const country = countries[0]!;
  if (['US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA', 'CA', 'CANADA'].includes(country))
    return 'us';
  if (['GB', 'UK', 'UNITED KINGDOM', 'IE', 'IRELAND'].includes(country)) return 'uk';
  return 'de';
}
