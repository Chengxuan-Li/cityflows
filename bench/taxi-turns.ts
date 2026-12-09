import type { AirsideGraph } from '../src/network/airside';
import type { AircraftPoseSnapshot } from '../src/sim/aircraft';

// TASK-506: count, from the poses sampled each second, the taxi paths the owner's items 7 and 9
// name. Each aircraft's traversed edges are rebuilt from the head of its route (edges it passed
// between two samples come from the earlier route). Then:
// - a reverse exit: a landing's first turn off the runway deflects more than 110 degrees from
//   the landing direction (`MAX_TURN_OFF_RAD` in src/sim/aircraft.ts: back into the leg of a
//   two-way rapid exit built for the other direction);
// - a zig-zag: two successive taxi edges X-Y, Y-Z of a triangle whose third side X-Z exists and
//   admits the aircraft, with all three sides shorter than `TRIANGLE_SIDE_M` (a fillet at a T,
//   not a loop of the taxiway system).
const TRIANGLE_SIDE_M = 120;
const REVERSE_EXIT_RAD = (110 * Math.PI) / 180;
const WINDOW_M = 30;

function heading(graph: AirsideGraph, edge: number, fromNode: number, atEnd: boolean) {
  const { line, from } = graph.edges[edge]!;
  const pts = from === fromNode ? line : line.toReversed();
  let length = 0;
  if (!atEnd) {
    let i = 1;
    for (; i < pts.length - 1; i++) {
      length += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
      if (length >= WINDOW_M) break;
    }
    return Math.atan2(pts[i]!.y - pts[0]!.y, pts[i]!.x - pts[0]!.x);
  }
  let i = pts.length - 2;
  for (; i > 0; i--) {
    length += Math.hypot(pts[i + 1]!.x - pts[i]!.x, pts[i + 1]!.y - pts[i]!.y);
    if (length >= WINDOW_M) break;
  }
  const last = pts.at(-1)!;
  return Math.atan2(last.y - pts[i]!.y, last.x - pts[i]!.x);
}

const turn = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
const deg = (rad: number) => Math.round((rad * 180) / Math.PI);
const other = (graph: AirsideGraph, edge: number, node: number) => {
  const e = graph.edges[edge]!;
  return e.from === node ? e.to : e.from;
};
const shared = (graph: AirsideGraph, a: number, b: number) => {
  const ea = graph.edges[a]!,
    eb = graph.edges[b]!;
  if (ea.from === eb.from || ea.from === eb.to) return ea.from;
  if (ea.to === eb.from || ea.to === eb.to) return ea.to;
  return -1;
};

export function taxiTurnCounter(graph: AirsideGraph) {
  const label = (edge: number) => graph.edges[edge]!.ref ?? graph.edges[edge]!.id;
  const tracks = new Map<
    number,
    { type: string; landed: boolean; exited: boolean; prev: number[]; taxi: number[] }
  >();
  const reverseExits: { reg: string; type: string; node: string; exit: string; turnDeg: number }[] =
    [];
  const exitTurns: number[] = [];
  const zigZags: {
    reg: string;
    type: string;
    nodes: string;
    sidesM: number[];
    turnDeg: number;
    legs: string;
  }[] = [];
  const codeOf = new Map<string, number>();
  const triangleSide = (x: number, z: number) => {
    for (const e of graph.nodes[x]!.edges) {
      const edge = graph.edges[e]!;
      if (edge.kind === 'runway' || edge.kind === 'lead_in') continue;
      if ((edge.from === x && edge.to === z) || (edge.to === x && edge.from === z)) return e;
    }
    return -1;
  };
  function judge(pose: AircraftPoseSnapshot, t: { taxi: number[] }, code: number | undefined) {
    const seq = t.taxi;
    if (seq.length < 3) return;
    const [a, b, c] = seq.slice(-3) as [number, number, number];
    // a, b are the last two finished edges; c tells which way b was run.
    const y = shared(graph, a, b);
    const z = shared(graph, b, c);
    if (y < 0 || z < 0 || y === z) return;
    const x = other(graph, a, y);
    if (x === z) return;
    const ea = graph.edges[a]!,
      eb = graph.edges[b]!;
    if (ea.kind === 'runway' || eb.kind === 'runway' || ea.kind === 'lead_in') return;
    const side = triangleSide(x, z);
    if (side < 0 || (code !== undefined && graph.edges[side]!.maxCode < code)) return;
    const sides = [ea.lengthM, eb.lengthM, graph.edges[side]!.lengthM];
    if (Math.max(...sides) > TRIANGLE_SIDE_M) return;
    const turnAt = turn(heading(graph, a, x, true), heading(graph, b, y, false));
    zigZags.push({
      reg: pose.registration,
      type: pose.typeId,
      nodes: [x, y, z].map((n) => graph.nodes[n]!.id).join('>'),
      sidesM: sides.map((s) => Math.round(s)),
      turnDeg: deg(turnAt),
      legs: `${label(a)}>${label(b)} (direct ${label(side)})`,
    });
  }
  return {
    /** `codes`: the aircraft code index of each type id. */
    sample(poses: AircraftPoseSnapshot[], codes: (typeId: string) => number | undefined) {
      for (const pose of poses) {
        let t = tracks.get(pose.id);
        if (!t) {
          t = { type: pose.typeId, landed: false, exited: false, prev: [], taxi: [] };
          tracks.set(pose.id, t);
        }
        if (pose.state === 'landing-roll' || pose.state === 'flare') t.landed = true;
        const route = pose.route;
        if (!route.length) {
          t.prev = route;
          continue;
        }
        const exitEdge = route.find((e) => graph.edges[e]!.kind !== 'runway');
        // Landing exit: the first taxiway edge of the route at touchdown (the leg's runway stretch
        // is not an edge of it), turned onto at its runway node from the landing direction.
        if (t.landed && !t.exited && exitEdge !== undefined) {
          t.exited = true;
          const end = graph.runways
            .flatMap((r) => r.ends)
            .find((e) => e.designator === pose.runwayEnd);
          const { from, to } = graph.edges[exitEdge]!;
          const node = graph.nodes[from]!.runways.length ? from : to;
          if (end && graph.nodes[node]!.runways.length) {
            const theta = turn(end.heading, heading(graph, exitEdge, node, false));
            exitTurns.push(deg(theta));
            if (theta > REVERSE_EXIT_RAD)
              reverseExits.push({
                reg: pose.registration,
                type: pose.typeId,
                node: graph.nodes[node]!.id,
                exit: label(exitEdge),
                turnDeg: deg(theta),
              });
          }
        }
        const head = route[0]!;
        const passed: number[] = [];
        if (t.prev.length && t.prev[0] !== head) {
          const k = t.prev.indexOf(head);
          passed.push(...(k > 0 ? t.prev.slice(0, k) : [t.prev[0]!]));
        }
        t.prev = route;
        if (!codeOf.has(pose.typeId)) codeOf.set(pose.typeId, codes(pose.typeId) ?? -1);
        for (const edge of [...passed, head]) {
          if (t.taxi.at(-1) === edge) continue;
          if (pose.state !== 'taxi' && pose.state !== 'holding' && pose.state !== 'tow') {
            t.taxi = [edge];
            continue;
          }
          t.taxi.push(edge);
          const code = codeOf.get(pose.typeId)!;
          judge(pose, t, code < 0 ? undefined : code);
        }
      }
    },
    summary() {
      const histogram: Record<string, number> = {};
      for (const d of exitTurns) {
        const bin = `${Math.floor(d / 30) * 30}-${Math.floor(d / 30) * 30 + 30}`;
        histogram[bin] = (histogram[bin] ?? 0) + 1;
      }
      return {
        exits: exitTurns.length,
        exitTurnDeg: histogram,
        reverseExits: reverseExits.length,
        zigZags: zigZags.length,
        reverseExitList: reverseExits,
        zigZagList: zigZags,
      };
    },
  };
}
