import { continuity } from '../../src/fixtures/continuity';
import { pointInPolygon, nearestOnPolyline } from '../../src/geo/polyline';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { compileAuditCity, loadAuditCity } from '../../bench/junction-audit';
import {
  roadMarkingGeometry,
  markingPolygons,
  nodeMarkingGeometry,
  transitionMarkings,
} from '../../src/render/marking-geometry';
import { compile } from '../../src/network';
import { createEditor } from '../../src/editor';
import { applyPatch } from '../../src/editor/patch';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { buildCity } from '../../src/fixtures/build-city';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { openProject } from '../../src/project/open';
import { citySchema, scenarioSchema } from '../../src/schema';
import { cityMarkingTheme } from '../../src/schema/marking-theme';
import { markingThemes } from '../../src/render/style';
import { buildMarkings } from '../../src/render3d/markings';
import { cityHeights } from '../../src/render3d/heights';
import { tierCities, unitTest, cityTest } from '../tier';
import { limit } from '../timeouts';

// Hash shared gore metadata once, rather than duplicating whole roads for every stripe.
function paintHash(shapes: unknown): string {
  const indices = new Map<unknown, number>();
  const gores: unknown[] = [];
  const paint = JSON.stringify(shapes, (key, value: unknown) => {
    if (key !== 'gore') return value;
    const existing = indices.get(value);
    if (existing !== undefined) return existing;
    const index = gores.length;
    indices.set(value, index);
    gores.push(value);
    return index;
  });
  return createHash('sha256').update(paint).update(JSON.stringify(gores)).digest('hex');
}

test.each(tierCities(['munich', 'sindelfingen'] as const))(
  'V114: %s German paint equals main',
  (name) => {
    const net = compileAuditCity(name);
    const shapes = [
      net.roads.map((r) => [roadMarkingGeometry(net, r), transitionMarkings(net, r)]),
      net.nodes.map((n) => nodeMarkingGeometry(net, n)),
    ];
    // Main 62ca1c3's paint (TASK-104 aisles and TASK-107 `BUS` text moved the 806263a pins).
    // TASK-131 keeps OSM geometry (no node merges, junction groups, lines on inner roads): the
    // paint moves and no longer equals main's.
    // Munich re-pinned for 06dae00 (median crossings offset by half their lane block)
    // and e4654d8 (merging lanes kept on a group's inner roads).
    // TASK-144 lot geometry plus TASK-146 renderer-only addition paint; physical pins stay fixed.
    // TASK-169 keep-clear boxes at lot and garage mouths; without them it equals ddd8a78's.
    expect(paintHash(shapes)).toBe(
      name === 'munich'
        ? // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
          // TASK-214: lanes through splits and merges (Munich: r:589, r:728, the n:27 and n:194 ramps).
          // TASK-229 (N1): the four dividers of the inner road r:267; without them it equals 5c47b75's.
          // TASK-235 (TASK-221): lane transitions carried through plain nodes (Munich: the n:194 ramp, r:259).
          // TASK-241: no hatch at lane gains (18 roads), r:269#4's arrow left out (keep-clear box).
          // TASK-246: keep-clear boxes keep to the whole lane (r:654#3 and #4 left out).
          // TASK-290: Munich's garage entrance changes keep-clear paint on r:1070 and r:1071.
          // TASK-347: lines run on across nodes drawn as road (`roadStrip`).
          // TASK-436: keep-clear boxes follow their lane's bends.
          // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
          // TASK-437: r:636 and r:933 share one crossing band and stop line at n:635.
          // TASK-494: n:27's gore ends at r:958's stop lines at n:647.
          // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
          // TASK-432: bays stand up to Munich's lot junction corners, clear of the lots' circulation; the aisles crossing its service drives are drawn to their junctions.
          // TASK-499: gores between roads of two levels (n:201, n:320) and stubs holding no whole chevron (n:27, n:194) are paved, not hatched.
          'cb78b8e6b4061541970b5f6e55c0652b369f6da1c9157de01c4fbff5c651aac2'
        : // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
          // TASK-214: lanes through splits and merges (Sindelfingen geometry moves by millimetres).
          // TASK-240: arrows of the junction ahead on r:1057 and r:821.
          // TASK-241: no hatch at lane gains (5 roads).
          // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
          // TASK-290: Sindelfingen's garage entrance changes keep-clear paint on r:97 and r:954.
          // TASK-347: lines run on across nodes drawn as road (`roadStrip`).
          // TASK-348: Sindelfingen's signalised crossings n:422 and n:733 laid out as plain nodes.
          // TASK-351: Entenseestraße's loop joins the circulation core; p:1408, p:1410 move onto it.
          // TASK-348 + TASK-351: both on main (crossings laid out as plain nodes; the new circulation core).
          // TASK-254: the A 81's `placement=right_of:1` (r:464, r:1252, r:1254 set 1.75 m right).
          // TASK-436: keep-clear boxes follow their lane's bends.
          // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
          // TASK-471: six stop lines move back where a waiting car stood in another road's lane.
          // TASK-494: no merge arrow on r:137's taper (7.8 m lane, 5.5 m taper).
          // TASK-449: Sindelfingen's fork n:673 keeps Benzstraße's line (its branch follows that direction).
          // TASK-440 phase 2: lane gains taper on the road before (r:595 to r:1058 at Tor 5, the A 81's r:1255 to r:1252).
          // TASK-471 leftovers: moved lines keep off crossings, behind the node too, at one line.
          // Merge with main 4fa981f3, York 45 and the rebuilt Sindelfingen archive (two roadside strip ends at moved crossing bands).
          // TASK-447 rule 4: lots pk:1497 and pk:1498 join service roads at their level, not tunnels below.
          // TASK-447 merged on main 76de5daa: main's Sindelfingen geometry with the parking rules (4, H, G, F) on top.
          // TASK-432: lot aisle corners take 1.5 m curbs; bays stand up to a lot's own junction corners;
          // no access sign or keep-clear box on a lot's own drive.
          // TASK-432: corner bays that would cut a bay or an entry off are left out (the courtyard lot pk:1476 keeps its passage).
          // TASK-499: the gore at n:462 holds no whole chevron: paved, not hatched.
          // TASK-497 on top: Sindelfingen's r:595 and r:1058 at Tor 5 keep off the building at n:594 by the imported side room (r:1058's outer lane opens 2.5 m on).
          // Car exits found with the city's own gateways: lot pk:1477's ways move from r:1553 to r:499, where cars can leave.
          '5f22645c9b940e899b96f61201e758b4ba300a156cb5b645c65df3129cd13447',
    );
    expect(loadAuditCity(name).markingTheme).toBe('de');
  },
);

unitTest(
  'V114: a two-way multi-lane street has double yellow US centre lines and white 3/9 lane dashes',
  () => {
    const { city, node, street } = buildCity('Markings', 1);
    street(node(0, 0), node(201, 0), 2);
    const compiled = compile(city);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const net = compiled.compiled;
    const marks = net.roads.flatMap(
      (r) => roadMarkingGeometry(net, r, city, markingThemes.us).below,
    );
    const centre = marks.filter((s) => s.role === 'centre');
    expect(centre).toHaveLength(2);
    expect(Math.abs(centre[0]!.points[0]!.y - centre[1]!.points[0]!.y)).toBeCloseTo(0.3);
    expect(markingThemes.us.colors.centre).toBe(0xf2ca4b);
    expect(markingThemes.us.colors.lane).toBe(0xfffcf3);
    expect(
      marks
        .filter((s) => s.role === 'lane')
        .every((s) => s.kind === 'line' && s.dash?.[0] === 3 && s.dash[1] === 9),
    ).toBe(true);
    expect(marks.filter((s) => s.role === 'lane').length).toBeGreaterThan(4);
    for (const shape of marks.filter((s) => s.role === 'lane'))
      expect(
        Math.hypot(
          shape.points.at(-1)!.x - shape.points[0]!.x,
          shape.points.at(-1)!.y - shape.points[0]!.y,
        ),
      ).toBeLessThanOrEqual(3.000001);
    const uk = net.roads.flatMap((r) => roadMarkingGeometry(net, r, city, markingThemes.uk).below);
    expect(uk.some((s) => s.role === 'centre')).toBe(true);
    const runs = uk
      .filter((s) => s.role === 'centre')
      .map(
        (s) =>
          [
            Math.min(s.points[0]!.x, s.points.at(-1)!.x),
            Math.max(s.points[0]!.x, s.points.at(-1)!.x),
          ] as const,
      )
      .sort((a, b) => a[0] - b[0]);
    let end = -Infinity;
    for (const [from, to] of runs) {
      expect(to - from).toBeLessThanOrEqual(3.000001);
      if (from < end - 0.000001) expect(to).toBeLessThanOrEqual(end + 0.000001);
      end = Math.max(end, to);
    }
    expect(markingThemes.uk.colors.centre).toBe(0xfffcf3);
    expect(markingThemes.uk.colors.edge).toBe(0xf2ca4b);
  },
);

unitTest('V114: theme arrows differ and UK give-way approaches have two dashed bars', () => {
  const source = grid5x5();
  const result = compile(source);
  if (!result.ok) throw new Error('compile failed');
  const net = result.compiled;
  const arrows = Object.values(markingThemes).map((theme) =>
    net.roads.flatMap((r) =>
      roadMarkingGeometry(net, r, source, theme).above.filter((s) => s.role === 'arrow'),
    ),
  );
  expect(arrows.every((a) => a.length > 0)).toBe(true);
  expect(new Set(arrows.map((a) => JSON.stringify(a))).size).toBe(3);
  const road = net.roads.find((r) => net.lanes[r.lanes[0]!]!.lengthM > 30)!;
  source.nodes[net.nodes[road.to]!.id]!.control = 'yield';
  source.nodes[net.nodes[road.to]!.id]!.signal = null;
  source.nodes[net.nodes[road.to]!.id]!.minorRoads = [road.id];
  const yielded = compile(source);
  if (!yielded.ok) throw new Error('yield compile failed');
  const marks = roadMarkingGeometry(
    yielded.compiled,
    yielded.compiled.roads[road.idx]!,
    source,
    markingThemes.uk,
  ).above.filter((s) => s.role === 'stop');
  expect(marks.length).toBeGreaterThan(2);
  expect(marks.every((s) => s.kind === 'line')).toBe(true);
  expect(
    new Set(marks.map((s) => s.points[0]!.x.toFixed(2))).size === 2 ||
      new Set(marks.map((s) => s.points[0]!.y.toFixed(2))).size === 2,
  ).toBe(true);
});

unitTest(
  'V114: style edits undo/redo without changing compiled data, including saved inverses',
  async () => {
    const source = grid5x5();
    const editor = createEditor(source);
    const compiled = editor.compiled;
    expect(editor.canUndoDisplayOnly).toBe(false);
    expect(editor.apply({ kind: 'setMarkingTheme', theme: 'us' }).ok).toBe(true);
    expect(editor.canUndoDisplayOnly).toBe(true);
    expect(editor.compiled).toBe(compiled);
    expect(editor.city.version).toBe(source.version);
    expect(cityMarkingTheme(editor.city)).toBe('us');
    const project = {
      city: editor.city,
      history: [...editor.history],
      scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))],
    };
    for (const save of [saveProject, saveProjectJson]) {
      const opened = await openProject(await save(project));
      expect(opened.ok).toBe(true);
      if (!opened.ok) continue;
      expect(opened.project.city.markingTheme).toBe('us');
      expect(
        cityMarkingTheme(applyPatch(opened.project.city, opened.project.history![0]!.inverse)),
      ).toBe('de');
    }
    editor.undo();
    expect(editor.canRedoDisplayOnly).toBe(true);
    expect(editor.city.markingTheme).toBeUndefined();
    expect(editor.compiled).toBe(compiled);
    editor.redo();
    expect(editor.city.markingTheme).toBe('us');
    expect(compile({ ...source, markingTheme: 'uk' })).toEqual(compile(source));
    expect(citySchema.safeParse({ ...source, markingTheme: 'fr' }).success).toBe(false);
  },
);

unitTest(
  'V114: old projects default from their geography; new themes colour the 3D mesh',
  async () => {
    const city = grid5x5();
    city.geo = {
      origin: { lon: -0.1, lat: 51.5 },
      scale: 1,
      bbox: [-0.2, 51.4, 0, 51.6],
      source: {
        kind: 'osm',
        snapshotDate: null,
        attribution: 'OSM',
        importerVersion: '1',
        inferredCount: 0,
      },
    };
    const opened = await openProject(
      await saveProject({ city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] }),
    );
    expect(opened.ok).toBe(true);
    if (opened.ok) expect(cityMarkingTheme(opened.project.city)).toBe('uk');
    const result = compile(city);
    if (!result.ok) throw new Error('compile failed');
    // TASK-276: UK kerbs are yellow where the importer read lines (`kerbLine`).
    for (const road of Object.values(city.roads))
      road.provenance = { ...road.provenance, inferred: ['kerbLine:right:double'] };
    for (const theme of ['us', 'uk'] as const) {
      const mesh = buildMarkings(
        result.compiled,
        { ...city, markingTheme: theme },
        cityHeights(result.compiled, city),
      );
      const colors = mesh.getAttribute('color');
      expect(
        Array.from({ length: colors.count }, (_, i) => [
          colors.getX(i),
          colors.getY(i),
          colors.getZ(i),
        ]).some(
          (c) =>
            Math.abs(c[0]! - 242 / 255) < 1e-5 &&
            Math.abs(c[1]! - 202 / 255) < 1e-5 &&
            Math.abs(c[2]! - 75 / 255) < 1e-5,
        ),
      ).toBe(true);
      mesh.dispose();
    }
  },
);

cityTest(
  'V114: Munich theme build times and compilation are display-only',
  () => {
    const city = loadAuditCity('munich');
    const net = compileAuditCity('munich');
    const timings = [];
    const hash = (value: unknown) =>
      createHash('sha256')
        .update(JSON.stringify(value, (_, v: unknown) => (v instanceof Map ? [...v] : v)))
        .digest('hex');
    const baseline = hash(compile(city));
    for (const id of ['de', 'us', 'uk'] as const) {
      expect(hash(compile({ ...city, markingTheme: id }))).toBe(baseline);
      const start = performance.now();
      for (const r of net.roads) {
        roadMarkingGeometry(net, r, city, markingThemes[id]);
        transitionMarkings(net, r, markingThemes[id]);
      }
      for (const n of net.nodes) nodeMarkingGeometry(net, n, markingThemes[id]);
      const sharedMs = performance.now() - start;
      timings.push({ theme: id, sharedMs: Math.round(sharedMs) });
    }
    console.info('V114 Munich marking build ms:', JSON.stringify(timings));
  },
  limit(120_000),
);

unitTest.each([0, 1.4])(
  'V114: close opposing carriageways keep a white UK centre without yellow inner edges (gap %s m)',
  (gap) => {
    const { city, node, street } = buildCity('Paired markings', 1);
    const roads = street(node(0, 0), node(201, 0), 2);
    for (const road of roads) {
      road.streetGroupId = null;
      road.corridorId = 'paired';
      road.lateralOffsetM += gap / 2;
      // TASK-276: yellow lines read from OSM on both kerbs, the median one beside the partner.
      road.provenance = {
        ...road.provenance,
        inferred: ['kerbLine:left:double', 'kerbLine:right:double'],
      };
    }
    const compiled = compile(city);
    if (!compiled.ok) throw new Error('compile failed');
    const shapes = compiled.compiled.roads.flatMap(
      (r) => roadMarkingGeometry(compiled.compiled, r, city, markingThemes.uk).below,
    );
    expect(shapes.some((s) => s.role === 'centre')).toBe(true);
    const edges = shapes.filter((s) => s.role === 'edge');
    expect(edges.length).toBeGreaterThan(0);
    expect(edges.flatMap((s) => s.points).every((p) => Math.abs(p.y) > 1)).toBe(true);
  },
);

unitTest('V114: new theme edge paint stays on tapered road surfaces', () => {
  const city = continuity();
  // TASK-276: UK kerbs draw the yellow lines read from OSM (`kerbLine`), here on both kerbs.
  for (const road of Object.values(city.roads))
    road.provenance = {
      ...road.provenance,
      inferred: ['kerbLine:left:double', 'kerbLine:right:double'],
    };
  const result = compile(city);
  if (!result.ok) throw new Error('compile failed');
  const net = result.compiled;
  const roads = net.roads.filter((r) =>
    r.lanes.some((i) => net.lanes[i]!.taperStartM || net.lanes[i]!.taperEndM),
  );
  expect(roads.length).toBeGreaterThan(0);
  for (const theme of [markingThemes.us, markingThemes.uk])
    for (const road of roads)
      for (const shape of roadMarkingGeometry(net, road, city, theme).below.filter(
        (s) => s.role === 'edge',
      ))
        for (const p of markingPolygons(shape).flat())
          expect(pointInPolygon(p, [...road.surface, road.surface[0]!], 0.1)).toBe(true);
});

unitTest.each([
  [0, -10, 0.15, true],
  [6, 6, 3.15, false],
] as const)(
  'V114: sparse edges follow separation changing inside a segment (gap %s m)',
  (gap, bow, targetY, painted) => {
    const { city, node, street } = buildCity('Changing median', 1);
    const roads = street(node(0, 0), node(201, 0), 2);
    for (const road of roads) {
      road.streetGroupId = null;
      road.corridorId = 'paired';
      road.lateralOffsetM += gap / 2;
    }
    roads[1].centerline.splice(1, 0, { x: 100, y: bow });
    const result = compile(city);
    if (!result.ok) throw new Error('compile failed');
    const net = result.compiled;
    const road = net.roads[net.index.road.get(roads[0].id)!]!;
    const edges = roadMarkingGeometry(net, road, city, markingThemes.uk).below.filter(
      (s) => s.role === 'edge',
    );
    expect(edges.every((s) => s.points.length < 100)).toBe(true);
    expect(edges.some((s) => nearestOnPolyline(s.points, { x: 100, y: targetY }).away < 0.1)).toBe(
      painted,
    );
  },
);
