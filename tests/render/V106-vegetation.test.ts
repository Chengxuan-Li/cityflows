// TASK-136: crossing metadata/facilities change whole-network pins; T75 strips them and retains the previous bytes.
// TASK-127: compiled rail gains boundary flags; T62 still pins unchanged lanes/movements.
// TASK-124: re-pin repaired/split connector data and exit warnings; T61 pins unchanged car geometry and strips.
// TASK-126: whole-city/compile pins include rail and station metadata; T62 keeps main lane/movement hashes.
// TASK-104: appended lot aisles and their junction mouths; T49 proves main hashes with aisles removed.
import { vehicleJson } from '../vehicle-json';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { importOsmCached } from '../../bench/city-cache';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { buildCity } from '../../src/fixtures/build-city';
import { drawVegetation } from '../../src/render/layers/vegetation';
import { buildVegetation } from '../../src/render3d/vegetation';
import { InstancedMesh, Matrix4, Vector3 } from 'three';
import { town } from '../../src/fixtures/town';
import { compile, type CompiledCity } from '../../src/network';
import { pointInPolygon, nearestOnPolyline, distance } from '../../src/geo/polyline';
import { placeTrees } from '../../src/render/vegetation';
import { treeContext } from '../../src/render/street';
import type { City, ContextFeature } from '../../src/schema';
import { tierCities, unitTest } from '../tier';

const rectangle = (x: number, y: number, w: number, h = w) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
  { x, y },
];
function compiled(city: City): CompiledCity {
  const result = compile(city);
  if (!result.ok) throw new Error('Invalid test city');
  return result.compiled;
}
const hash = (value: unknown) => createHash('sha256').update(vehicleJson(value)).digest('hex');
// Compiled hashes from 56ffccd, updated at the TASK-100 merge: lanes also allow `van`; with
// `van` removed they hash as at 56ffccd. Updated again at the TASK-101 merge (access, zones and
// retained access-boundary junctions), TASK-104 (lots) and TASK-102 (garages in every city).
const baselines = {
  // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
  // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
  grid: '00cee7497e6f227992f7b1b4f32983121ef771d7f134c1bfcab7593ee418814d',
  // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
  // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
  town: '4a9d07e13a0216181e8b7148408fc2bbcf5e694bce0010ecfdd07884b6ed4594',
  // TASK-119 updates parking data and removes obsolete places; T55 pins unchanged vehicle geometry.
  // TASK-131 keeps OSM geometry: no node merges, junction groups, so both real cities no longer
  // hash as on main.
  // Munich re-pinned for 06dae00 (median crossings offset by half their lane block)
  // and e4654d8 (merging lanes kept on a group's inner roads).
  // TASK-135: Munich's 54 tram tracks gain `form` and `provenance`; with them stripped (the
  // import without assignTramForms) every pin equals c3a6ec2's.
  // TASK-132: building passages (Munich 18 tracks, Sindelfingen 3) gain `covered`; with it
  // stripped every pin equals 2df05a1's.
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
  // TASK-233: Munich's 10 Trappentreustraße roads are shared lanes (sharedLane inferred, no centre line).
  // TASK-235 (TASK-221): lane transitions carried through plain nodes (Munich: the n:194 ramp, r:259).
  // TASK-271: Munich's 14 passage roads and 77 passage walk links at grade.
  // TASK-290: Munich's compiled garage connector c:1911 moves from r:1071 to r:1070.
  // TASK-294: four public roads only Munich's private r:1109 reaches are a pocket (zone ids).
  // TASK-437: Munich's four lanes into n:635 stop 0.06 to 0.93 m farther back.
  // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
  // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
  // TASK-447 rule H: bays that reached a lane move clear of it, within a mapped area, or go.
  // TASK-447 merged on main 76de5daa: main's Munich geometry with the parking rules (4, H, G, F) on top.
  // TASK-432: Munich's lot aisles that cross its service drives end at junctions there (r:10881-r:10888); bays stand up to the lots' own junction corners, clear of their circulation.
  // TASK-503: lot bays a turning van's body sweeps are left out (lot capacities follow).
  // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (8 Munich nodes) on 497's side room and 503's bays.
  'munich-donnersberger': 'ed0f0e5caa9ab59873b9e6134e99e76b85c464cf806ff5337eeb87f2a3ccecc1',
  // TASK-136/151: Sindelfingen's 18 crossing facilities gain `spans`, `stops` and `railSpans`; without them it equals main's pin.
  // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
  // TASK-180: generated signal programs are fixed-time again (no `actuated`, as before TASK-170).
  // TASK-194: generated signal programs are actuated (`actuated: true`).
  // TASK-214: lanes through splits and merges (Sindelfingen geometry moves by millimetres).
  // TASK-233: 8 Sindelfingen roads are shared lanes (sharedLane inferred, no centre line).
  // TASK-235 (TASK-221): lane transitions carried through plain nodes (Sindelfingen geometry moves by millimetres).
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
  'sindelfingen-a81': '21f9278b3390a97d2669dc91fb73407caaac86011e45c77f3dc11ab5d1bd45f8',
};

unitTest(
  'V106 placement is repeatable, never mutates the city, and keeps full crowns clear of obstacles',
  () => {
    const city = grid5x5();
    city.context = {
      features: [
        { kind: 'area', class: 'green', sub: 'forest', rings: [rectangle(-40, -40, 220)] },
        { kind: 'area', class: 'building', rings: [rectangle(40, 40, 55)] },
        { kind: 'area', class: 'water', rings: [rectangle(140, 40, 55)] },
        { kind: 'point', class: 'tree', pos: { x: 70, y: 110 }, crownM: 4, heightM: 17 },
        // OSM trees on asphalt must also be hidden, rather than covering it.
        { kind: 'point', class: 'tree', pos: { x: 120, y: 120 }, crownM: 20 },
      ],
    };
    const network = compiled(city),
      before = JSON.stringify(city);
    const result = placeTrees(network, city);
    expect(placeTrees(network, city)).toEqual(result);
    expect(JSON.stringify(city)).toBe(before);
    expect(result.counts.street).toBeGreaterThan(0);
    expect(result.counts.osm).toBe(1);
    for (const tree of result.trees) {
      for (const node of network.nodes)
        expect(distance(node.pos, tree.pos)).toBeGreaterThanOrEqual(15 + tree.crownM / 2);
      for (const road of network.roads) {
        const closed = [...road.surface, road.surface[0]!];
        expect(pointInPolygon(tree.pos, closed)).toBe(false);
        expect(nearestOnPolyline(closed, tree.pos).away).toBeGreaterThanOrEqual(tree.crownM / 2);
      }
      for (const feature of city.context.features)
        if (feature.kind === 'area' && feature.class !== 'green') {
          expect(pointInPolygon(tree.pos, feature.rings[0]!)).toBe(false);
          expect(nearestOnPolyline(feature.rings[0]!, tree.pos).away).toBeGreaterThanOrEqual(
            tree.crownM / 2,
          );
        }
      if (tree.source === 'street')
        expect(distance(tree.pos, { x: 70, y: 110 })).toBeGreaterThanOrEqual(8);
    }
  },
);

// A forest's margin shrubs are counted apart (source `shrub`); scrub stands in thickets (land
// cover's clusters), its shrubs at least 2.6 m apart rather than spread evenly.
unitTest.each([
  ['wood', 'wood', 40, Math.sqrt(40) * 0.7],
  ['forest', 'wood', 40, Math.sqrt(40) * 0.7],
  // A nature reserve is planted as a wood (Ithaca's Cascadilla Gorge).
  ['nature_reserve', 'wood', 40, Math.sqrt(40) * 0.7],
  ['scrub', 'scrub', 60, 2.6],
  ['park', 'park', 300, Math.sqrt(300) * 0.7],
] as const)(
  'V106 %s fills within 15%% of its density, preserves holes, and has separated irregular trees',
  (sub, source, density, spacing) => {
    const city = grid5x5();
    const rings = [rectangle(1000, 1000, 400), rectangle(1150, 1150, 100)];
    city.context = { features: [{ kind: 'area', class: 'green', sub, rings }] };
    const result = placeTrees(compiled(city), city);
    const trees = result.trees.filter((t) => t.source === source);
    expect(trees.length).toBeGreaterThanOrEqual((150000 / density) * 0.85);
    expect(trees.length).toBeLessThanOrEqual((150000 / density) * 1.15);
    for (const tree of trees) expect(pointInPolygon(tree.pos, rings[1]!)).toBe(false);
    expect(new Set(trees.map((t) => t.heightM)).size).toBeGreaterThan(20);
    for (let i = 0; i < 30; i++)
      for (let j = i + 1; j < trees.length; j++)
        expect(distance(trees[i]!.pos, trees[j]!.pos)).toBeGreaterThanOrEqual(spacing);
  },
);

unitTest(
  'V106 grass stays open, a meadow has its odd solitary tree, rows use tagged spacing, and generated trees stop at 60000',
  () => {
    const city = grid5x5();
    city.context = {
      features: [
        ...['grass', 'meadow', 'grassland'].map((sub): ContextFeature => ({
          kind: 'area',
          class: 'green',
          sub,
          rings: [rectangle(1000, 1000, 100)],
        })),
        {
          kind: 'line',
          class: 'tree_row',
          line: [
            { x: 1100, y: 900 },
            { x: 1124, y: 900 },
          ],
          spacingM: 12,
        },
      ],
    };
    let result = placeTrees(compiled(city), city);
    expect(result.counts.row).toBe(3);
    // One tree to 6,000 m² of meadow (land-cover.ts), none on grass or grassland.
    expect(result.counts.scrub + result.counts.park).toBe(0);
    expect(result.counts.wood).toBeLessThanOrEqual(2);
    for (const tree of result.trees.filter((t) => t.source === 'wood'))
      expect(pointInPolygon(tree.pos, rectangle(1000, 1000, 100))).toBe(true);
    city.context.features.push({
      kind: 'area',
      class: 'green',
      sub: 'forest',
      rings: [rectangle(2000, 2000, 2000)],
    });
    result = placeTrees(compiled(city), city);
    expect(result.trees.filter((t) => t.source !== 'osm')).toHaveLength(60000);
    expect(result.capped).toBe(true);
  },
);

test.each(tierCities(['grid', 'town', 'munich-donnersberger', 'sindelfingen-a81'] as const))(
  'V106 %s keeps main compiled hash and reports source counts and placement time',
  (name) => {
    let city: City;
    if (name === 'grid') city = grid5x5();
    else if (name === 'town') city = town();
    else {
      const imported = importOsmCached(readFileSync(`fixtures/osm/${name}.osm`, 'utf8'), {
        importerVersion: 'test',
      });
      if (!imported.ok) throw new Error('Import failed');
      city = imported.city;
    }
    expect(hash(compile(city))).toBe(baselines[name]);
    // TASK-131 keeps every OSM node, each with its 15 m tree clearance: Munich main gives
    // street 1410 and wood 45; 9 of the 10 wood trees lost stand by a node new to it.
    // Land cover (2026-12-12): Munich's wood is 43 (36 before), all in its three forests, planted by
    // the land cover table's scatter: the same density and sizes, drawn in another order, so other
    // candidates fit these narrow strips. The forests' 40 edge shrubs count apart.
    // TASK-593: 37 with each forest's own seed (another draw order again, the same density).
    const expected =
      name === 'grid'
        ? { street: 559, wood: 0 }
        : name === 'town'
          ? { street: 7100, wood: 0 }
          : name === 'munich-donnersberger'
            ? { street: 1309, wood: 37 }
            : { street: 1844, wood: 32 };
    const start = performance.now();
    const result = placeTrees(compiled(city), treeContext(city));
    console.info('V106', name, {
      counts: result.counts,
      capped: result.capped,
      placementMs: performance.now() - start,
      importedTrees: city.context?.features.filter((f) => f.class === 'tree').length ?? 0,
      importedRows: city.context?.features.filter((f) => f.class === 'tree_row').length ?? 0,
    });
    for (const [key, count] of Object.entries(expected)) {
      const actual = result.counts[key as 'street' | 'wood'];
      expect(actual).toBeGreaterThanOrEqual(count * 0.9);
      expect(actual).toBeLessThanOrEqual(count * 1.1);
    }
    expect(
      city.context?.features.filter((f) => f.class === 'tree' || f.class === 'tree_row') ?? [],
    ).toHaveLength(0);
    expect(hash(compile(city))).toBe(baselines[name]);
  },
);

unitTest('V106 a divided corridor gets roadside trees but no trees in its wide median', () => {
  const b = buildCity('divided', 1);
  const a = b.node(0, 0),
    c = b.node(300, 0),
    d = b.node(0, 24),
    e = b.node(300, 24);
  b.road(a, c).corridorId = 'divided';
  b.road(e, d).corridorId = 'divided';
  const result = placeTrees(compiled(b.city), b.city);
  expect(result.counts.street).toBeGreaterThan(20);
  expect(result.trees.every((tree) => tree.pos.y < 0 || tree.pos.y > 24)).toBe(true);
});

unitTest(
  'V106 both renderers preserve shared positions and the 3D ground callback sets every tree base',
  () => {
    const city = grid5x5();
    const placed = placeTrees(compiled(city), city);
    const flat = drawVegetation(placed.trees);
    const three = buildVegetation(placed.trees, () => 23);
    for (const tree of placed.trees) expect(flat.street.containsPoint(tree.pos)).toBe(true);
    const matrix = new Matrix4(),
      pos = new Vector3(),
      scale = new Vector3();
    const bounds = placed.trees.map(() => ({ min: Infinity, max: -Infinity }));
    for (const child of three.street.children[0]!.children) {
      const mesh = child as InstancedMesh;
      mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox!;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        pos.setFromMatrixPosition(matrix);
        scale.setFromMatrixScale(matrix);
        const index = placed.trees.findIndex(
          (t) => Math.abs(t.pos.x - pos.x) < 1e-3 && Math.abs(t.pos.y - pos.z) < 1e-3,
        );
        expect(index).toBeGreaterThanOrEqual(0);
        bounds[index]!.min = Math.min(bounds[index]!.min, pos.y + box.min.y * scale.y);
        bounds[index]!.max = Math.max(bounds[index]!.max, pos.y + box.max.y * scale.y);
      }
    }
    bounds.forEach((box, i) => {
      expect(box.min).toBeCloseTo(23, 4);
      expect(box.max).toBeCloseTo(23 + placed.trees[i]!.heightM, 4);
    });
    three.update(2000);
    expect(three.street.children[0]!.visible).toBe(false);
    expect(three.street.children[1]!.visible).toBe(true);
    flat.container.destroy({ children: true, context: true });
    three.group.traverse((object) => {
      if (object instanceof InstancedMesh) {
        object.geometry.dispose();
        for (const material of Array.isArray(object.material) ? object.material : [object.material])
          material.dispose();
        object.dispose();
      }
    });
  },
);
