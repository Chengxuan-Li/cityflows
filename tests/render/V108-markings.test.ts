// TASK-136: crossing metadata/facilities change whole-network pins; T75 strips them and retains the previous bytes.
// TASK-127: compiled rail gains boundary flags; T62 still pins unchanged lanes/movements.
// TASK-124: re-pin repaired/split connector data and exit warnings; T61 pins unchanged car geometry and strips.
// TASK-126: whole-city/compile pins include rail and station metadata; T62 keeps main lane/movement hashes.
// TASK-104: appended lot aisles and their junction mouths; T49 proves main hashes with aisles removed.
import { vehicleJson } from '../vehicle-json';
import { cityHeights } from '../../src/render3d/heights';
import {
  goreTriangles,
  triangleHeight,
  buildMarkings,
  type GoreTriangle,
} from '../../src/render3d/markings';
import { laneEdges } from '../../src/network/lanes';
import type { Vec2 } from '../../src/geo/vec2';
import { booleanOpD, ClipType, FillRule, areaD } from 'clipper2-ts';
import type { Graphics } from 'pixi.js';
import { buildLine, GraphicsContext } from 'pixi.js';
import { drawRoad, drawMovementArrow } from '../../src/render/layers/roads';
import { drawTransitions } from '../../src/render/layers/transitions';
import { roadStrip } from '../../src/render/layers/nodes';
import { drawJunctionMarkings } from '../../src/render/layers/junction-markings';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { auditCities, compileAuditCity, loadAuditCity } from '../../bench/junction-audit';
import {
  approachMarkings,
  roadMarkingGeometry,
  nodeMarkingGeometry,
  transitionMarkings,
  markingPolygons,
  movementMarkings,
  paintedGores,
  hatchGeometry,
} from '../../src/render/marking-geometry';
import { markingTheme } from '../../src/render/style';
import { transitionAt } from '../../src/render/road-paint';
import { buildGeometry } from '../../src/render3d/geometry';
import {
  pointInPolygon,
  segmentsIntersect,
  segmentDistance,
  trimPolyline,
} from '../../src/geo/polyline';
import { tierCities, unitTest } from '../tier';
import { limit } from '../timeouts';

// Compile hashes captured at 56ffccd (main) before the renderer changes, then updated at the
// TASK-100 merge: its lanes also allow `van`; with `van` removed they hash as at 56ffccd.
// TASK-101 merge: compiled roads carry access and zones (all four), and access boundaries keep
// junctions in Munich and Sindelfingen, which moves their arrows; grid and town arrows are equal.
// TASK-104 merge: compiled `lots` (stalls, aisle ids) and the appended aisle graph move the
// Munich and Sindelfingen compile hashes, and the new aisle lanes join the arrow hash.
// TASK-102 merge: garages compile into every city; they take ids before the lots, so the
// aisle lanes are renumbered. Arrows on the other 664 Sindelfingen lanes equal main's.
// TASK-131 keeps OSM geometry (no node merges, junction groups): Munich and Sindelfingen roads,
// lanes and arrows move, so their compile and arrow hashes no longer equal main's.
// Munich re-pinned for 06dae00 (median crossings offset by half their lane block)
// and e4654d8 (merging lanes kept on a group's inner roads).
// TASK-132: building passages (Munich 18 tracks, Sindelfingen 3) gain `covered`; with it
// stripped every pin equals 2df05a1's.
const baseline = {
  grid: {
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
    compile: 'd249cee6ccb5ef37d1d68e8ec9f7345668e314e60e7d0ba9b1c17501747d463d',
    arrows: '46a5ce9adeddd011af72c58a0c8ef9e9b315ad7f732ebfa71b2cff6c2d531748',
  },
  town: {
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
    compile: '425229e363eff6e809acc1c436a3ee3c76526dd255fc6bea674366abc5b65537',
    arrows: '7e7450ea45037fb309353bfcafce6cf910155b7eb5909a1db610e54aadd7e700',
  },
  sindelfingen: {
    // TASK-136/151: Sindelfingen's 18 crossing facilities gain `spans`, `stops` and `railSpans`; without them it equals main's pin.
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-180: generated signal programs are fixed-time again (no `actuated`, as before TASK-170).
    // TASK-194: generated signal programs are actuated (`actuated: true`).
    // TASK-214: lanes through splits and merges (Sindelfingen geometry moves by millimetres).
    // TASK-240: r:1057 and r:821, before roads too short for arrows, show the junction's ahead.
    // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
    // TASK-290: Sindelfingen's compiled garage connector c:1449 moves from r:97 to r:954.
    // TASK-294: lot pk:1490, reached only through the works' private roads, gains its bay departures.
    // TASK-348: Sindelfingen's signalised crossings n:422 and n:733 laid out as plain nodes.
    // TASK-351: Entenseestraße's loop joins the circulation core; p:1408, p:1410 move onto it.
    // TASK-348 + TASK-351: both on main (crossings laid out as plain nodes; the new circulation core).
    // TASK-254: the A 81's `placement=right_of:1` (r:464, r:1252, r:1254 set 1.75 m right).
    // TASK-471: six stop lines move back where a waiting car stood in another road's lane.
    // TASK-449: Sindelfingen's fork n:673 keeps Benzstraße's line (its branch follows that direction).
    // TASK-440 phase 2: lane gains taper on the road before (r:595 to r:1058 at Tor 5, the A 81's r:1255 to r:1252).
    // TASK-471 leftovers: moved lines keep off crossings, behind the node too, at one line.
    // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
    // Merge with main 4fa981f3, York 45 and the rebuilt Sindelfingen archive (two roadside strip ends at moved crossing bands).
    // TASK-447 rules 4 and H: those lots' ways in; bays that reached a lane move clear of it or go.
    // TASK-447 merged on main 76de5daa: main's Sindelfingen geometry with the parking rules (4, H, G, F) on top.
    // TASK-432: lot aisle corners take 1.5 m curbs; bays stand up to a lot's own junction corners.
    // TASK-432: corner bays that would cut a bay or an entry off are left out (the courtyard lot pk:1476 keeps its passage).
    // TASK-497: Sindelfingen's r:595 and r:1058 at Tor 5 keep off the building at n:594 by the imported side room (r:1058's outer lane opens 2.5 m on).
    // TASK-503: lot bays a turning van's body sweeps are left out (lot capacities follow).
    // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (4 Sindelfingen nodes) on 497's side room and 503's bays.
    // Car exits found with the city's own gateways: lot pk:1477's ways move from r:1553 to r:499, where cars can leave.
    compile: '77cbad0f6b60a59d047cb81a051614db98a34de54c05a323f3cc06b8023c02c6',
    // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
    // TASK-254: the A 81's `placement=right_of:1` (r:464, r:1252, r:1254 set 1.75 m right).
    // TASK-471: six stop lines move back where a waiting car stood in another road's lane.
    // TASK-449: Sindelfingen's fork n:673 keeps Benzstraße's line (its branch follows that direction).
    // TASK-440 phase 2: lane gains taper on the road before (r:595 to r:1058 at Tor 5, the A 81's r:1255 to r:1252).
    // TASK-471 leftovers: moved lines keep off crossings, behind the node too, at one line.
    // Merge with main 4fa981f3, York 45 and the rebuilt Sindelfingen archive (two roadside strip ends at moved crossing bands).
    // TASK-497: Sindelfingen's r:595 and r:1058 at Tor 5 keep off the building at n:594 by the imported side room (r:1058's outer lane opens 2.5 m on).
    arrows: '430e9dd336a7511a76bcb244a6c23083e4ce42c4cb7e9e0cbff45e721fc44b3e',
  },
  munich: {
    // TASK-103 appends parking entries/spaces; the independent arrow hash stays pinned.
    // TASK-135: Munich's 54 tram tracks gain `form` and `provenance`; with them stripped (the
    // import without assignTramForms) every pin equals c3a6ec2's.
    // TASK-152, TASK-156 and TASK-164 append 87 + 22 + 17 Munich bay departure connectors (lane connector lists too); with them
    // removed every pin equals 3e9951a's.
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-180: generated signal programs are fixed-time again (no `actuated`, as before TASK-170).
    // TASK-190: no bay under 4.5 m of a ramp: Munich pk:2050 and pk:2056 lose 2 + 4 bays, so their capacities and every
    // later parking space and connector index move; with the bays restored every pin equals 9680f36's.
    // TASK-194: generated signal programs are actuated (`actuated: true`).
    // TASK-214: lanes through splits and merges (Munich: r:589, r:728, the n:27 and n:194 ramps).
    // TASK-220: 16 of Munich's 54 tram tracks change `form` (10 grass, 6 embedded); with every
    // tram `form` stripped the city equals b3bcde6's.
    // TASK-217: an entry lane shows its turns through the whole junction group (M1).
    // TASK-271: Munich's 14 passage roads and 77 passage walk links at grade.
    // TASK-290: Munich's compiled garage connector c:1911 moves from r:1071 to r:1070.
    // TASK-294: four public roads only Munich's private r:1109 reaches are a pocket (zone ids).
    // TASK-437: Munich's four lanes into n:635 stop 0.06 to 0.93 m farther back.
    // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
    // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
    // TASK-447 rule H: bays that reached a lane move clear of it, within a mapped area, or go.
    // TASK-447 merged on main 76de5daa: main's Munich geometry with the parking rules (4, H, G, F) on top.
    // TASK-503: lot bays a turning van's body sweeps are left out (lot capacities follow).
    // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (8 Munich nodes) on 497's side room and 503's bays.
    compile: '21325e9df82504f7f818980efdcfd72f4ce1e2952117853265fc518349e00cd5',
    // TASK-437: the arrows of r:636 and r:933 move with their stop lines at n:635.
    // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
    // TASK-432: Munich's lot aisles that cross its service drives end at junctions there (r:10881-r:10888); bays stand up to the lots' own junction corners, clear of their circulation.
    arrows: '9bde4f406404dc7af88285d9e9bbeea3e6ceb6cc81ead4fd6f2cfaf3298e91da',
  },
} as const;
const hash = (value: unknown) =>
  createHash('sha256').update(vehicleJson(value, true)).digest('hex');

test.each(tierCities(auditCities))('V108: %s compile and arrow placement equal main', (name) => {
  const city = compileAuditCity(name);
  expect(hash(city)).toBe(baseline[name].compile);
  expect(hash(city.lanes.map((l) => [l.id, approachMarkings(city, l)]))).toBe(
    baseline[name].arrows,
  );
});

unitTest('V108: German widths and dash patterns are theme data', () => {
  expect(markingTheme.id).toBe('de');
  expect(markingTheme.classes.residential.lane).toEqual({ widthM: 0.12, dash: [3, 6] });
  expect(markingTheme.classes.motorway.lane).toEqual({ widthM: 0.15, dash: [6, 12] });
  expect(markingTheme.classes.trunk.lane.dash).toEqual([6, 12]);
  expect(markingTheme.classes.motorway.edge.widthM).toBe(0.3);
  expect(new Set(Object.values(markingTheme.colors)).size).toBe(1);
});

unitTest('V108: a tight clipped stroke has finite paired corners', () => {
  const rings = markingPolygons({
    kind: 'line',
    role: 'edge',
    alpha: 1,
    widthM: 0.15,
    // Reduced from Downtown's Market Street (OSM way 32165052).
    points: [
      { x: 217.01445948918044, y: -295.0255402355604 },
      { x: 216.3528646641673, y: -297.66921844465253 },
      { x: 218.3956667846515, y: -297.02831925009207 },
    ],
  });
  expect(rings.length).toBeGreaterThan(0);
  for (const p of rings.flat()) {
    expect(p).toBeDefined();
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  }
});

unitTest.each([false, true])('V108: clipped=%s stroke footprint matches Pixi', (clipped) => {
  const curve = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 2, y: 0.5 },
    { x: 2.5, y: 1.5 },
    { x: 2.5, y: 3 },
  ];
  const points = clipped ? trimPolyline(curve, 0.25, 0.5) : curve;
  const width = 0.15;
  const polygons = markingPolygons({ kind: 'line', role: 'edge', alpha: 1, widthM: width, points });
  const vertices: number[] = [],
    indices: number[] = [];
  buildLine(
    points.flatMap((p) => [p.x, p.y]),
    { ...GraphicsContext.defaultStrokeStyle, width, cap: 'butt', join: 'miter' },
    false,
    false,
    vertices,
    indices,
  );
  let pixiArea = 0;
  for (let i = 0; i < indices.length; i += 3)
    pixiArea += Math.abs(
      areaD(indices.slice(i, i + 3).map((v) => ({ x: vertices[v * 2]!, y: vertices[v * 2 + 1]! }))),
    );
  expect(polygons.reduce((sum, ring) => sum + Math.abs(areaD(ring)), 0)).toBeCloseTo(pixiArea, 6);
  for (const axis of ['x', 'y'] as const) {
    const actual = polygons.flat().map((p) => p[axis]);
    const expected = vertices.filter((_, i) => i % 2 === (axis === 'x' ? 0 : 1));
    expect(Math.min(...actual)).toBeCloseTo(Math.min(...expected), 6);
    expect(Math.max(...actual)).toBeCloseTo(Math.max(...expected), 6);
  }
});

unitTest.each(['grid', 'sindelfingen'] as const)(
  'V108: %s 2D and 3D draw the complete shared geometry including arrows',
  (name) => {
    const city = compileAuditCity(name);
    // TASK-233: the canonical city, as the 3D scene gets it (shared-lane roads draw no centre).
    const source = loadAuditCity(name);
    const shapes = city.roads
      .flatMap((road) => {
        const geometry = roadMarkingGeometry(city, road, source);
        return [...geometry.below, ...geometry.above, ...transitionMarkings(city, road)];
      })
      .concat(
        city.nodes.flatMap((node) => [
          ...nodeMarkingGeometry(city, node),
          // TASK-347: a node drawn as road has no junction arrows.
          ...(node.outline.length && !roadStrip(city, node)
            ? node.movements.flatMap((i) =>
                city.movements[i]!.neverGreen ? [] : movementMarkings(city.movements[i]!),
              )
            : []),
        ]),
      );
    expect(shapes.some((s) => s.role === 'arrow' && s.kind === 'polygon')).toBe(true);
    const points = shapes.flatMap((s) => markingPolygons(s).flat());
    const bounds = (ps: { x: number; y: number }[]) =>
      ps.reduce(
        (b, p) => [
          Math.min(b[0]!, p.x),
          Math.min(b[1]!, p.y),
          Math.max(b[2]!, p.x),
          Math.max(b[3]!, p.y),
        ],
        [Infinity, Infinity, -Infinity, -Infinity],
      );
    let lineCount = 0,
      polygonCount = 0;
    const pen = {
      poly() {
        return this;
      },
      moveTo() {
        return this;
      },
      lineTo() {
        return this;
      },
      fill() {
        polygonCount++;
        return this;
      },
      stroke() {
        lineCount++;
        return this;
      },
    } as unknown as Graphics;
    const surface = {
      poly() {
        return this;
      },
      fill() {
        return this;
      },
      stroke() {
        return this;
      },
    } as unknown as Graphics;
    for (const road of city.roads) {
      drawRoad(surface, pen, city, road, false, pen, source);
      drawTransitions(surface, pen, city, road);
    }
    for (const node of city.nodes) drawJunctionMarkings(pen, city, node);
    for (const movement of city.movements)
      if (
        !movement.neverGreen &&
        city.nodes[movement.node]!.outline.length &&
        !roadStrip(city, city.nodes[movement.node]!)
      )
        drawMovementArrow(pen, movement);
    expect(lineCount).toBe(shapes.filter((s) => s.kind === 'line').length);
    expect(polygonCount).toBe(shapes.filter((s) => s.kind === 'polygon').length);
    const expectedArea = shapes.reduce(
      (sum, shape) =>
        sum + markingPolygons(shape).reduce((area, ring) => area + Math.abs(areaD(ring)), 0),
      0,
    );
    const geometry = buildGeometry(city, source);
    const position = geometry.markings.getAttribute('position');
    expect(geometry.markings.userData.markingCounts).toEqual({
      line: lineCount,
      polygon: polygonCount,
    });
    // Paint draped over terrain shares its corners (an index); flat paint is a triangle list.
    const index = geometry.markings.getIndex();
    const corner = (i: number) => (index ? index.getX(i) : i);
    let renderedArea = 0;
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      const [a, b, c] = [corner(i), corner(i + 1), corner(i + 2)];
      renderedArea +=
        Math.abs(
          (position.getX(b) - position.getX(a)) * (position.getZ(c) - position.getZ(a)) -
            (position.getZ(b) - position.getZ(a)) * (position.getX(c) - position.getX(a)),
        ) / 2;
    }
    expect(Math.abs(renderedArea - expectedArea) / expectedArea).toBeLessThan(0.0001);
    const rendered = Array.from({ length: position.count }, (_, i) => ({
      x: position.getX(i),
      y: position.getZ(i),
    }));
    bounds(rendered).forEach((v, i) => expect(v).toBeCloseTo(bounds(points)[i]!, 3));
  },
);

test.each(tierCities(['munich', 'sindelfingen'] as const))(
  'V108: %s gores and taper paint stay paved and off lane centrelines',
  (name) => {
    const city = compileAuditCity(name);
    let gores = 0,
      hatches = 0;
    const bad: string[] = [];
    const laneSurfaces = city.roads.flatMap((road) => {
      const all = road.lanes.map((i) => city.lanes[i]!);
      return all.map((lane) => {
        const e = laneEdges(lane, all),
          ring = [...e.left, ...e.right.reverse()],
          xs = ring.map((p) => p.x),
          ys = ring.map((p) => p.y);
        return {
          ring,
          minX: Math.min(...xs),
          minY: Math.min(...ys),
          maxX: Math.max(...xs),
          maxY: Math.max(...ys),
        };
      });
    });
    const segments = city.lanes.flatMap((l) =>
      l.polyline.slice(1).map((p, i) => [l.polyline[i]!, p] as const),
    );
    const safe = (shape: { points: { x: number; y: number }[] }, label: string) => {
      const ring = [...shape.points, shape.points[0]!];
      const xs = ring.map((p) => p.x),
        ys = ring.map((p) => p.y);
      for (const ordinal of city.laneSpatial.search(
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs),
        Math.max(...ys),
      )) {
        const [a, b] = segments[ordinal]!;
        if (
          pointInPolygon(a, ring, 0) ||
          pointInPolygon(b, ring, 0) ||
          ring.some((p, i) => i > 0 && segmentsIntersect(a, b, ring[i - 1]!, p))
        )
          bad.push(label + ' crosses lane centre');
      }
    };
    for (const node of city.nodes) {
      const areas = paintedGores(city, node);
      gores += areas.length;
      for (const gore of areas) {
        const shapes = hatchGeometry(gore.ring, gore.heading, gore.road, gore.holes);
        for (const shape of shapes) {
          const xs = shape.points.map((p) => p.x),
            ys = shape.points.map((p) => p.y),
            minX = Math.min(...xs),
            maxX = Math.max(...xs),
            minY = Math.min(...ys),
            maxY = Math.max(...ys);
          const laneRings = laneSurfaces
            .filter((b) => b.minX <= maxX && b.maxX >= minX && b.minY <= maxY && b.maxY >= minY)
            .map((b) => b.ring);
          const overlap = booleanOpD(
            ClipType.Intersection,
            [shape.points],
            laneRings,
            FillRule.NonZero,
            3,
          ).reduce((sum, r) => sum + areaD(r), 0);
          if (overlap > 0.005) bad.push(node.id + ' paint overlaps travel lane');
        }
        hatches += shapes.filter((s) => s.role === 'hatch').length;
        for (const shape of shapes) {
          safe(shape, node.id);
          for (const p of shape.points)
            if (!pointInPolygon(p, [...gore.ring, gore.ring[0]!], 0.003))
              bad.push(node.id + ' outside gore');
          for (const index of node.movements) {
            const movement = city.movements[index]!;
            if (
              movement.polyline.some((p) =>
                pointInPolygon(p, [...shape.points, shape.points[0]!], 0),
              )
            )
              bad.push(node.id + ' on movement ' + movement.id);
          }
        }
      }
    }
    for (const road of city.roads)
      for (const shape of transitionMarkings(city, road))
        if (shape.role === 'hatch' || shape.role === 'channel') safe(shape, road.id);
    console.info('V108 gores', name, {
      gores,
      hatches,
      bad: bad.slice(0, 10),
      nodes: city.nodes.flatMap((n) => (paintedGores(city, n).length ? [n.id] : [])),
    });
    const missing = city.nodes
      .filter((node) => {
        const incident = city.roads.filter((r) => r.from === node.idx || r.to === node.idx);
        const pairs = incident.flatMap((r) =>
          r.roadClass === 'ramp'
            ? incident.filter(
                (m) =>
                  ['motorway', 'trunk'].includes(m.roadClass) &&
                  m.lanes.length > 1 &&
                  (m.to === node.idx) === (r.to === node.idx),
              )
            : [],
        );
        // TASK-499: a gore whose piece holds no whole chevron (Sindelfingen `n:462`) is paved,
        // not hatched.
        return (
          pairs.length > 0 &&
          !paintedGores(city, node).length &&
          !nodeMarkingGeometry(city, node).some((s) => s.role === 'hatch') &&
          !incident.some((r) => transitionMarkings(city, r).some((s) => s.role === 'hatch'))
        );
      })
      .map((n) => n.id);
    expect(missing).toEqual([]);
    expect(gores).toBeGreaterThan(0);
    expect(hatches).toBeGreaterThan(0);
    expect(bad).toEqual([]);
    expect(hash(city)).toBe(baseline[name].compile);
  },
);

unitTest('V108: chevron bands point upstream and their entire width stays inside the gore', () => {
  const city = compileAuditCity('grid'),
    road = city.roads[0]!;
  const ring = [
    { x: 0, y: -5 },
    { x: 20, y: -5 },
    { x: 20, y: 5 },
    { x: 0, y: 5 },
    { x: 0, y: -5 },
  ];
  const shapes = hatchGeometry(ring, 0, road).filter((s) => s.role === 'hatch');
  expect(shapes.length).toBeGreaterThan(4);
  for (const shape of shapes) {
    expect(shape.points.every((p) => pointInPolygon(p, ring, 0.003))).toBe(true);
    const top = shape.points.reduce((a, b) => (a.y > b.y ? a : b));
    const bottom = shape.points.reduce((a, b) => (a.y < b.y ? a : b));
    const outer = Math.abs(top.y) > Math.abs(bottom.y) ? top : bottom;
    const inner = Math.abs(top.y) > Math.abs(bottom.y) ? bottom : top;
    expect(outer.x - inner.x).toBeGreaterThanOrEqual(-0.01);
  }
});

// TASK-131 keeps OSM geometry: Sindelfingen's Benzstraße r:137 is an 11 m road between n:134 and
// n:136 (one node on main); its 2-to-1 lane drop tapers within those 11 m and the lane-ending
// arrow's tip stands 0.52 m past the taper edge.
const offSurfaceArrows: Partial<Record<(typeof auditCities)[number], string[]>> = {
  sindelfingen: ['r:137'],
};
test.each(tierCities(auditCities))(
  'V108: %s approach and lane-ending arrows stay on their road surface',
  (name) => {
    const city = compileAuditCity(name),
      bad: string[] = [];
    for (const road of city.roads.filter((r) => !offSurfaceArrows[name]?.includes(r.id))) {
      // TASK-440 phase 2: a short road opened from a widened road before it (a transition) has
      // its lanes painted from where that road reaches full width, so its arrows may stand on it
      // (Sindelfingen's 12.7 m r:1058 after Tor 5's r:595).
      const surfaces = [road, transitionAt(city, road, false)?.road]
        .filter((r) => r !== undefined)
        .map((r) => [...r.surface, r.surface[0]!]);
      for (const shape of [
        ...roadMarkingGeometry(city, road).above,
        ...transitionMarkings(city, road),
      ])
        if (shape.role === 'arrow')
          for (const p of shape.points)
            if (!surfaces.some((ring) => pointInPolygon(p, ring, 0.02))) bad.push(road.id);
    }
    expect([...new Set(bad)]).toEqual([]);
  },
);

unitTest('V108: hatching preserves an enclosed exclusion', () => {
  const city = compileAuditCity('grid');
  const ring = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 10 },
    { x: 0, y: 10 },
  ];
  const hole = [
    { x: 5, y: 3 },
    { x: 5, y: 7 },
    { x: 15, y: 7 },
    { x: 15, y: 3 },
  ];
  const shapes = hatchGeometry(ring, 0, city.roads[0]!, [hole]);
  expect(shapes.filter((s) => s.role === 'hatch').length).toBeGreaterThan(0);
  for (const shape of shapes) {
    const overlap = booleanOpD(
      ClipType.Intersection,
      [shape.points],
      [hole],
      FillRule.NonZero,
      3,
    ).reduce((sum, r) => sum + areaD(r), 0);
    expect(Math.abs(overlap)).toBeLessThan(0.005);
  }
});

test.each(tierCities(['sindelfingen', 'munich'] as const))(
  'V108: %s gore paint follows the actual tessellated pavement',
  (name) => {
    const city = compileAuditCity(name),
      source = loadAuditCity(name),
      heights = cityHeights(city, source);
    const geometry = buildMarkings(city, source, heights),
      positions = geometry.getAttribute('position');
    let samples = 0;
    for (const node of city.nodes)
      for (const gore of paintedGores(city, node)) {
        const triangles = goreTriangles(city, heights, gore);
        const boundary = [...gore.ring, gore.ring[0]!];
        const xs = boundary.map((p) => p.x),
          ys = boundary.map((p) => p.y),
          minX = Math.min(...xs),
          maxX = Math.max(...xs),
          minY = Math.min(...ys),
          maxY = Math.max(...ys);
        for (let i = 0; i < positions.count; i++) {
          const p = { x: positions.getX(i), y: positions.getZ(i) };
          if (
            p.x < minX ||
            p.x > maxX ||
            p.y < minY ||
            p.y > maxY ||
            !pointInPolygon(p, boundary, 0)
          )
            continue;
          // The piece the point lies deepest in: a sliver along the boundary that it only touches
          // within the tolerance extends its plane steeply past its edge.
          const depth = (t: GoreTriangle) => {
            const [a, b, c] = t.points;
            const area = (u: Vec2, v: Vec2, w: Vec2) =>
              (v.x - u.x) * (w.y - u.y) - (w.x - u.x) * (v.y - u.y);
            const whole = area(a, b, c);
            return Math.min(area(p, b, c) / whole, area(a, p, c) / whole, area(a, b, p) / whole);
          };
          const triangle = triangles
            .filter((t) => pointInPolygon(p, [...t.points, t.points[0]!], 0.0002))
            .reduce<GoreTriangle | undefined>(
              (a, b) => (a && depth(a) >= depth(b) ? a : b),
              undefined,
            );
          if (!triangle) continue;
          const clearance = positions.getY(i) - triangleHeight(triangle, p);
          // Other road paint can touch the gore boundary; only strictly interior points count.
          if (
            Math.abs(clearance - 0.025) > 0.003 &&
            boundary.some((q, j) => j > 0 && segmentDistance(p, boundary[j - 1]!, q) < 0.003)
          )
            continue;
          // Float32 positions and adjacent tessellation seams retain visible centimetre clearance.
          expect(clearance, node.id).toBeGreaterThan(0.005);
          expect(clearance, node.id).toBeLessThan(0.05);
          samples++;
        }
      }
    // TASK-499: Sindelfingen's one gore (`n:462`) holds no whole chevron, so it has no paint.
    const hatched = city.nodes.some((node) => nodeMarkingGeometry(city, node).some((s) => s.gore));
    expect(samples > 0).toBe(hatched);
  },
  limit(120_000),
);

unitTest('V108: a lane tapering at both ends keeps its ending arrow', () => {
  const city = compileAuditCity('sindelfingen');
  for (const id of ['r:1252', 'r:1254'] as const) {
    const road = city.roads[city.index.road.get(id)!]!;
    expect(city.lanes[road.lanes[2]!]!.taperEndM).toBeGreaterThan(0);
    expect(transitionMarkings(city, road).some((s) => s.role === 'arrow')).toBe(true);
  }
});
