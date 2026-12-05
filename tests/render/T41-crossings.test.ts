import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  auditCities,
  compileAuditCity,
  loadAuditCity,
  type AuditCity,
} from '../../bench/junction-audit';
import { createEditor } from '../../src/editor';
import {
  deepInside,
  pointAtDistance,
  pointInPolygon,
  segmentDistance,
} from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { buildCity } from '../../src/fixtures/build-city';
import { compile, type CNode, type CompiledCity, type CRoad } from '../../src/network';
import { servedSignal } from '../../src/network/crossings';
import { junctionCorners } from '../../src/network/junctions';
import { openProject } from '../../src/project/open';
import { saveProject } from '../../src/project/save';
import {
  crossingArms,
  crossingDefault,
  crossingPlacement,
  crossingStripes,
} from '../../src/render/layers/roads';
import { signalHeads } from '../../src/render/layers/signals';
import { roadMarkingGeometry } from '../../src/render/marking-geometry';
import { tierCities, unitTest } from '../tier';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

const nets = new Map<AuditCity, CompiledCity>();
const net = (name: AuditCity) => {
  if (!nets.has(name)) nets.set(name, compileAuditCity(name));
  return nets.get(name)!;
};

/** Every road end of the city, at its node. */
function ends(city: CompiledCity) {
  return city.roads.flatMap((road) =>
    [false, true].map((atEnd) => ({
      road,
      atEnd,
      node: city.nodes[atEnd ? road.to : road.from]!,
    })),
  );
}

const expressway = (road: CRoad) => road.roadClass === 'motorway' || road.roadClass === 'ramp';

/** The junction outline still covers the middle of the road where the crossing would lie at its
 * farthest (moved out 6 m; a served signal's approach does not move, TASK-094): the end lies
 * under the outline of an irregular node (TASK-089's limit). */
function underOutline(city: CompiledCity, node: CNode, road: CRoad, atEnd: boolean, nearM: number) {
  const lane = city.lanes[road.lanes[Math.floor(road.lanes.length / 2)]!]!;
  const d = nearM + (atEnd && servedSignal(city, road) ? 0 : 6);
  return [d, d + 2.5].some((x) =>
    pointInPolygon(
      pointAtDistance(lane.polyline, lane.cumulative, atEnd ? lane.lengthM - x : x),
      node.outline,
    ),
  );
}

test.each(tierCities(['town', 'sindelfingen', 'munich'] as const))(
  'T41.1: on %s every road end at a junction of three or more arms has a crossing unless excluded',
  (name) => {
    const city = net(name);
    const counts = {
      ends: 0,
      drawn: 0,
      eligible: 0,
      excluded: 0,
      noOutline: 0,
      short: 0,
      underOutline: 0,
      stopInFirstHalf: 0,
    };
    const missing: string[] = [];
    const wrong: string[] = [];
    for (const { road, atEnd, node } of ends(city)) {
      counts.ends++;
      const arms = crossingArms(city, node);
      const stripes = crossingStripes(city, road, atEnd);
      if (stripes.length) counts.drawn++;
      // Never on a motorway or ramp, nor at a merge or diverge of them.
      if (
        stripes.length &&
        (expressway(road) || arms.every((arm) => arm.every((e) => expressway(e.road))))
      )
        wrong.push(`${road.id} at ${node.id}`);
      if (arms.length < 3 && !node.signal) continue;
      if (!crossingDefault(city, road, atEnd)) {
        counts.excluded++;
        continue;
      }
      counts.eligible++;
      if (stripes.length) continue;
      const placement = crossingPlacement(city, road, atEnd);
      if (!node.outline.length) counts.noOutline++;
      else if (road.lanes.every((i) => city.lanes[i]!.lengthM < placement.nearM + 9.75))
        counts.short++;
      // TASK-094: at a served signal the stop line would fall in a lane's first half.
      else if (
        atEnd &&
        servedSignal(city, road) &&
        road.lanes.some((i) => {
          const lane = city.lanes[i]!;
          return lane.lengthM - placement.farM - 0.5 < lane.lengthM / 2;
        })
      )
        counts.stopInFirstHalf++;
      else if (underOutline(city, node, road, atEnd, placement.nearM)) counts.underOutline++;
      else missing.push(`${road.id} at ${node.id}`);
    }
    console.info('T41.1', name, counts);
    expect(wrong).toEqual([]);
    expect(missing).toEqual([]);
  },
  limit(120_000),
);

test.each(tierCities(auditCities))(
  'T41.2: on %s no stripe lies in a junction polygon, a curb, or within 1 m of a curb return',
  (name) => {
    const city = net(name);
    const bad: string[] = [];
    let stripes = 0;
    let signalStripes = 0;
    for (const { road, atEnd, node } of ends(city)) {
      const curbs = junctionCorners(node).filter((c) => c.kind === 'curb' && c.curve);
      for (const stripe of crossingStripes(city, road, atEnd)) {
        stripes++;
        if (node.signal) signalStripes++;
        // Inside a curb arc: between the arc and its chord. The junction polygons of the road's two
        // nodes; another node's polygon over the road
        // (a junction on another grade, an unconnected road through it) is not this crossing's.
        // TASK-437: the band of arms entering a signal at an acute angle (Munich r:636 and r:933
        // at n:635) runs across their lane blocks' overlap (to within a stripe), which the outline covers.
        const acrossGore = (p: Vec2) =>
          atEnd &&
          node.signal !== null &&
          city.roads.some(
            (o) =>
              o !== road &&
              o.to === node.idx &&
              pointInPolygon(p, [...o.surface, o.surface[0]!], 0.45),
          );
        const why = (p: Vec2) =>
          [road.from, road.to].some(
            (n) => pointInPolygon(p, city.nodes[n]!.outline) && !(n === node.idx && acrossGore(p)),
          )
            ? 'polygon'
            : curbs.some((c) => pointInPolygon(p, [...c.curve!, c.curve![0]!]))
              ? 'curb'
              : curbs.some((c) =>
                    c.curve!.some(
                      (q, i) => i > 0 && segmentDistance(p, c.curve![i - 1]!, q) < 1 - 1e-9,
                    ),
                  )
                ? 'return'
                : null;
        const reason = stripe.map(why).find((r) => r !== null);
        if (!reason) continue;
        bad.push(`${road.id} at ${node.id}: ${reason}`);
      }
    }
    // TASK-094: signal arms set back too.
    console.info('T41.2', name, { stripes, signalStripes, bad: bad.length });
    expect(bad).toEqual([]);
  },
  limit(120_000),
);

/** Centre lines by role, regardless of their theme's width. */
function centreLines(city: CompiledCity, road: CRoad): Vec2[][] {
  return roadMarkingGeometry(city, road)
    .below.filter((s) => s.kind === 'line' && s.role === 'centre')
    .flatMap((s) => s.points.slice(1).map((p, i) => [s.points[i]!, p]));
}

test.each(tierCities(auditCities))(
  'T41.4: on %s no centre-line segment lies inside its junction polygons (0.1 m)',
  (name) => {
    const city = net(name);
    const source = loadAuditCity(name);
    const nodeGrade = (n: CNode) => source.nodes[n.id]!.layer;
    const roadGrade = (r: CRoad) =>
      source.roads[r.id]!.layer ??
      Math.min(nodeGrade(city.nodes[r.from]!), nodeGrade(city.nodes[r.to]!));
    const box = (points: Vec2[]) => {
      const xs = points.map((p) => p.x),
        ys = points.map((p) => p.y);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
    };
    const boxes = city.nodes.map((n) => (n.outline.length ? box(n.outline) : null));
    const inside: string[] = [];
    // A road through the polygon of a node it does not reach (Sindelfingen r:424/r:451 through
    // n:125, coincident source ways): the node area, drawn above the markings, covers it.
    const under = new Set<string>();
    let segments = 0;
    for (const road of city.roads) {
      const [rx0, ry0, rx1, ry1] = box(road.surface);
      // Junction polygons of the road's grade near it; a junction on a bridge above (or a road
      // passing under one) is drawn on another grade.
      const near = city.nodes.filter((n, k) => {
        const b = boxes[k];
        return (
          b &&
          b[0] <= rx1 &&
          b[2] >= rx0 &&
          b[1] <= ry1 &&
          b[3] >= ry0 &&
          nodeGrade(n) === roadGrade(road)
        );
      });
      for (const [a, b] of centreLines(city, road)) {
        segments++;
        const steps = Math.max(1, Math.ceil(Math.hypot(b!.x - a!.x, b!.y - a!.y) / 0.25));
        const points = Array.from({ length: steps + 1 }, (_, i) => ({
          x: a!.x + ((b!.x - a!.x) * i) / steps,
          y: a!.y + ((b!.y - a!.y) * i) / steps,
        }));
        const hit = near.find((n) => points.some((p) => deepInside(p, n.outline, 0.1)));
        if (hit && (hit.idx === road.from || hit.idx === road.to))
          inside.push(`${road.id} in ${hit.id}`);
        else if (hit) under.add(`${road.id} in ${hit.id}`);
      }
    }
    console.info('T41.4', name, { segments, inside: inside.length, under: [...under] });
    expect([...new Set(inside)]).toEqual([]);
  },
  limit(120_000),
);

// TASK-094: a signal's lights stand with their lane's stop line (behind the set-back crossing, or
// TASK-072's 3 m where there is none), not at the lane end inside the junction.
test.each(tierCities(auditCities))(
  'T41.5: on %s every signal head lies within 2 m of its lane’s stop position',
  (name) => {
    const city = net(name);
    const far: string[] = [];
    let heads = 0;
    for (const node of city.nodes) {
      if (!node.signal) continue;
      for (const head of signalHeads(city, node)) {
        heads++;
        const lane = city.lanes[head.lane]!;
        const stop = pointAtDistance(lane.polyline, lane.cumulative, lane.stopM);
        const d = Math.hypot(head.x - stop.x, head.y - stop.y);
        if (d > 2) far.push(`${lane.id} at ${node.id}: ${d.toFixed(2)} m`);
      }
    }
    console.info('T41.5', name, { heads, far: far.length });
    expect(heads).toBeGreaterThan(0);
    expect(far).toEqual([]);
  },
  limit(120_000),
);

unitTest(
  'T41.3: a crossing override redraws, undoes, redoes and survives save and open',
  async () => {
    const source = loadAuditCity('grid');
    const editor = createEditor(source);
    const compiled = editor.compiled;
    const node = compiled.nodes.find((n) => !n.signal && crossingArms(compiled, n).length === 4)!;
    const road = compiled.roads.find((r) => r.to === node.idx)!;
    const at = (result: { compiled: CompiledCity }) =>
      result.compiled.roads[result.compiled.index.road.get(road.id)!]!;
    expect(crossingStripes(compiled, road, true, editor.city).length).toBeGreaterThan(0);
    const off = editor.apply({ kind: 'setCrossing', roadId: road.id, end: 'end', crossing: false });
    if (!off.ok) throw new Error('edit');
    expect(off.city.roads[road.id]!.crossings).toEqual({ end: false });
    expect(crossingStripes(off.compiled, at(off), true, off.city)).toEqual([]);
    // The default needs no entry: clearing the override removes the field.
    const undone = editor.undo()!;
    if (!undone.ok) throw new Error('undo');
    expect(undone.city.roads[road.id]!.crossings).toBeUndefined();
    expect(crossingStripes(undone.compiled, at(undone), true, undone.city).length).toBeGreaterThan(
      0,
    );
    const redone = editor.redo()!;
    if (!redone.ok) throw new Error('redo');
    expect(redone.city.roads[road.id]!.crossings).toEqual({ end: false });
    expect(crossingStripes(redone.compiled, at(redone), true, redone.city)).toEqual([]);

    const scenario = JSON.parse(
      readFileSync('fixtures/projects/grid5x5.cityflows.json', 'utf8'),
    ) as {
      scenarios: unknown[];
      city: City;
    };
    const project = { city: redone.city, scenarios: scenario.scenarios } as never;
    const opened = await openProject(await saveProject(project));
    if (!opened.ok) throw new Error(opened.error);
    expect(opened.project.city.roads[road.id]!.crossings).toEqual({ end: false });
    expect(opened.project.city).toEqual(redone.city);

    // A file saved on main (no `crossings` anywhere) opens with the defaults.
    const main = await openProject(
      readFileSync('fixtures/projects/grid5x5.cityflows.json', 'utf8'),
    );
    if (!main.ok) throw new Error(main.error);
    expect(Object.values(main.project.city.roads).some((r) => 'crossings' in r)).toBe(false);
  },
);

/** Two-lane arms, each `angleDeg` from the next, enter a signal and leave on one road (two at 24
 * degrees: Munich n:635). */
function acuteMerge(angleDeg: number, signalised = true, lanes = [2, 2]) {
  const { city, node, road } = buildCity('T41 acute', 1);
  const centre = node(0, 0);
  const entries = lanes.map((count, k) => {
    const angle = ((k - (lanes.length - 1) / 2) * angleDeg * Math.PI) / 180;
    return road(node(160 * Math.cos(angle), 160 * Math.sin(angle)), centre, {
      lanes: count,
      roadClass: 'secondary',
    });
  });
  const exit = road(centre, node(-160, 0), { lanes: 2, roadClass: 'secondary' });
  if (signalised) {
    centre.control = 'signal';
    centre.signal = {
      offsetS: 0,
      amberS: 3,
      allRedS: 1,
      phases: entries.map(({ id }) => ({
        durationS: 25,
        groups: [{ from: id, to: exit.id }],
      })),
    };
  }
  const built = compile(city);
  if (!built.ok) throw new Error(JSON.stringify(built.diagnostics));
  const net = built.compiled;
  return { city, net, roads: entries.map(({ id }) => net.roads[net.index.road.get(id)!]!) };
}

// TASK-437: the crossings and stop lines of two arms entering a signal at an acute angle.
unitTest('T41.6: arms entering a signal under 30 degrees apart share one straight crossing', () => {
  const stops = ({ net, roads }: ReturnType<typeof acuteMerge>) =>
    roads.map((r) =>
      r.lanes.map((i) => {
        const lane = net.lanes[i]!;
        return pointAtDistance(lane.polyline, lane.cumulative, lane.stopM);
      }),
    );
  const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
  const acute = acuteMerge(24);
  // One line square to the arms' axis (x), as are the stripes' edges nearest the junction.
  expect(spread(stops(acute).flatMap((s) => s.map((p) => p.x)))).toBeLessThan(0.1);
  const stripes = acute.roads.map((r) => crossingPlacement(acute.net, r, true, acute.city).stripes);
  expect(spread(stripes.flat().map((q) => Math.min(...q.map((p) => p.x))))).toBeLessThan(0.1);
  // It runs on across the overlap of the two lane blocks, with no gap of a lane's width.
  const ys = stripes
    .flat(2)
    .map((p) => p.y)
    .sort((a, b) => a - b);
  expect(Math.max(...ys.slice(1).map((y, i) => y - ys[i]!))).toBeLessThan(1);
  // Cars still stop before the crossing, at most 2 m farther back than a square one (3.25 m).
  for (const road of acute.roads)
    for (const i of road.lanes) {
      const back = acute.net.lanes[i]!.lengthM - acute.net.lanes[i]!.stopM;
      expect(back).toBeGreaterThan(3.2);
      expect(back).toBeLessThan(5.3);
    }
  // Wider arms keep a crossing square to each.
  const wide = stops(acuteMerge(50));
  for (const lanes of wide) expect(spread(lanes.map((p) => p.x))).toBeGreaterThan(1);
  // Three arms, the outer two 48 degrees apart, keep one each: the middle's is square to it.
  expect(spread(stops(acuteMerge(24, true, [2, 2, 2]))[1]!.map((p) => p.x))).toBeLessThan(0.1);
  // A one-lane and a two-lane arm 29 degrees apart, their lane blocks clear of each other (an island between them,
  // Heathrow n:6528), keep a crossing square to each.
  const clear = acuteMerge(29, true, [1, 2]);
  for (const [k, sign] of [-1, 1].entries()) {
    const angle = (sign * 14.5 * Math.PI) / 180;
    const { stripes } = crossingPlacement(clear.net, clear.roads[k]!, true, clear.city);
    const along = stripes.map((q) =>
      Math.min(...q.map((p) => p.x * Math.cos(angle) + p.y * Math.sin(angle))),
    );
    expect(stripes.length).toBeGreaterThan(2);
    expect(spread(along)).toBeLessThan(0.01);
  }
  // Away from a signal nothing moves: cars stop at the lane ends.
  const plain = acuteMerge(24, false);
  for (const road of plain.roads)
    for (const i of road.lanes) expect(plain.net.lanes[i]!.stopM).toBe(plain.net.lanes[i]!.lengthM);
});
