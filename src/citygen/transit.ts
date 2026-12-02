import type { PlanNode, PlanWay, StreetPlan, Tags } from './streets';

/**
 * TASK-463 (GC-3): bus stop pairs on the arterials, written as `highway=bus_stop` poles beside the
 * street for the importer's reader (`importers/osm/bus-stops.ts`, `ImportOptions.busStops`).
 *
 * Arterials only: they are the plan's streets with two lanes a side; a stop on a one-lane street
 * would block it (TASK-463 owner decision). A pair stands in the middle of a link between two
 * junctions, on the straight piece between its two bend points, so that it lies some 75 m from
 * either junction and clear of the bends. One pole stands on each side, so each direction has its
 * stop whichever side the city drives on. Along each arterial the pairs follow at least
 * `MIN_SPACING_M` apart, every second or third link. A pair is named after the cross street at the
 * nearer major junction of its link (the higher class; the far end of the link on a tie).
 */

/** Spacing of the pairs along an arterial, least; links of about 150 m make it 300 to 500 m. */
export const MIN_SPACING_M = 300;
/** A link shorter than this between its junctions has no stop: a pair stands 45 m or more from both. */
export const MIN_LINK_M = 90;
/** From the centre line of a 2+2 arterial to its poles: beside the kerb lane, past its edge. */
export const POLE_OFFSET_M = 9;

const rank: Record<string, number> = { local: 0, collector: 1, arterial: 2 };

const tag = (tags: Tags, key: string) => tags.find(([k]) => k === key)?.[1];

export interface StopPair {
  name: string;
  /** The arterial the pair stands on. */
  street: string;
  /** Metres along the arterial from its first junction in the plan. */
  alongM: number;
  /** The way it stands beside and its two poles' node ids. */
  way: number;
  poles: [number, number];
}

/** Adds the bus stop poles of a plan's arterials to its nodes; returns the pairs. */
export function addBusStops(plan: StreetPlan): StopPair[] {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  let nextId = plan.nodes.reduce((max, node) => Math.max(max, node.id), 0) + 1;
  /** The ways through each node other than the ring. */
  const waysAt = new Map<number, PlanWay[]>();
  for (const way of plan.ways)
    if (way.class !== 'ring')
      for (const id of way.nodes) waysAt.set(id, [...(waysAt.get(id) ?? []), way]);
  const crossStreet = (at: number, street: string) =>
    (waysAt.get(at) ?? [])
      .filter((way) => tag(way.tags, 'name') !== street)
      .sort((a, b) => rank[b.class]! - rank[a.class]! || a.id - b.id)[0];

  const lines = new Map<string, PlanWay[]>();
  for (const way of plan.ways) {
    if (way.class !== 'arterial' || way.stub) continue;
    const name = tag(way.tags, 'name')!;
    lines.set(name, [...(lines.get(name) ?? []), way]);
  }
  const pairs: StopPair[] = [];
  for (const [street, ways] of lines) {
    // The links in order along the street, from the end that only one link reaches.
    const ends = new Map<number, number>();
    for (const way of ways)
      for (const id of [way.nodes[0]!, way.nodes.at(-1)!]) ends.set(id, (ends.get(id) ?? 0) + 1);
    let at = ways
      .flatMap((way) => [way.nodes[0]!, way.nodes.at(-1)!])
      .filter((id) => ends.get(id) === 1)
      .sort((a, b) => a - b)[0]!;
    const chain: { way: PlanWay; from: number; to: number; points: PlanNode[] }[] = [];
    const left = new Set(ways);
    while (left.size) {
      // TASK-461: a street the river cut goes on from the first loose end of its other piece.
      let way = [...left].find((w) => w.nodes[0] === at || w.nodes.at(-1) === at);
      if (!way) {
        at = [...left]
          .flatMap((w) => [w.nodes[0]!, w.nodes.at(-1)!])
          .filter((id) => ends.get(id) === 1)
          .sort((a, b) => a - b)[0]!;
        way = [...left].find((w) => w.nodes[0] === at || w.nodes.at(-1) === at)!;
      }
      left.delete(way);
      const points = way.nodes.map((id) => byId.get(id)!);
      if (way.nodes[0] !== at) points.reverse();
      const to = points.at(-1)!.id;
      chain.push({ way, from: at, to, points });
      at = to;
    }
    let along = 0;
    let last = -Infinity;
    for (const link of chain) {
      const lengths = link.points.slice(1).map((p, k) => distance(link.points[k]!, p));
      const total = lengths.reduce((sum, l) => sum + l, 0);
      // TASK-461: no stop on a bridge, nor on a link the river joined from two (bends of its own).
      if (link.way.bridge || link.points.length !== 4) {
        along += total;
        continue;
      }
      // The middle of the straight piece between the link's two bend points.
      const [p, q] = [link.points[1]!, link.points[2]!];
      const middle = along + lengths[0]! + lengths[1]! / 2;
      along += total;
      if (middle - last < MIN_SPACING_M || total < MIN_LINK_M) continue;
      last = middle;
      const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const d = distance(p, q);
      const n = { x: -(q.y - p.y) / d, y: (q.x - p.x) / d };
      const named = [link.to, link.from]
        .map((id) => crossStreet(id, street)!)
        .sort((a, b) => rank[b.class]! - rank[a.class]!)[0]!;
      const name = tag(named.tags, 'name')!;
      const poles = [1, -1].map((side) => {
        const node: PlanNode = {
          id: nextId++,
          x: m.x + n.x * POLE_OFFSET_M * side,
          y: m.y + n.y * POLE_OFFSET_M * side,
          tags: [
            ['highway', 'bus_stop'],
            ['public_transport', 'platform'],
            ['bus', 'yes'],
            ['name', name],
          ],
        };
        plan.nodes.push(node);
        return node.id;
      }) as [number, number];
      pairs.push({ name, street, alongM: middle, way: link.way.id, poles });
    }
  }
  return pairs;
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  return Math.sqrt(dx * dx + dy * dy);
}
