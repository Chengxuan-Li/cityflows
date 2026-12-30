// TASK-136: crossing metadata/facilities change whole-network pins; T75 strips them and retains the previous bytes.
// TASK-127: compiled rail gains boundary flags; T62 still pins unchanged lanes/movements.
// TASK-124: re-pin repaired/split connector data and exit warnings; T61 pins unchanged car geometry and strips.
// TASK-126: whole-city/compile pins include rail and station metadata; T62 keeps main lane/movement hashes.
import { createHash } from 'node:crypto';
import { compileAuditCity, loadAuditCity } from '../../bench/junction-audit';
import { placeTrees } from '../../src/render/vegetation';
import { treeContext } from '../../src/render/street';
import { transitionMarkings, nodeMarkingGeometry } from '../../src/render/marking-geometry';
import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { placeStreet } from '../../src/render/street';
import { roadMarkingGeometry } from '../../src/render/marking-geometry';
import { markingThemes } from '../../src/render/style';
import { cumulativeLengths } from '../../src/geo/polyline';
import { allocateId } from '../../src/schema';
import { unitTest, tierCities } from '../tier';

unitTest('V117 neighbouring entries move along their kerbs until faces and posts are clear', () => {
  const b = buildCity('close entries', 1);
  for (const y of [0, 3]) b.road(b.node(0, y), b.node(60, y)).access = { all: 'destination' };
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  const street = placeStreet(result.compiled, b.city, []);
  expect(street.signs).toHaveLength(2);
  const [a, bSign] = street.signs;
  // Each disc is 2.5m tall and its plate extends below it, so 3m is insufficient.
  expect(Math.abs(a!.pos.x - bSign!.pos.x)).toBeGreaterThanOrEqual(6);
  expect(Math.hypot(a!.pos.x - bSign!.pos.x, a!.pos.y - bSign!.pos.y)).toBeGreaterThanOrEqual(1.5);
  expect(bSign!.pos.x - a!.pos.x).toBeLessThanOrEqual(8);
  expect(placeStreet(result.compiled, b.city, []).signs).toEqual(street.signs);
  for (const theme of ['de', 'us', 'uk'] as const)
    expect(placeStreet(result.compiled, { ...b.city, markingTheme: theme }, []).signs).toEqual(
      street.signs,
    );
});

unitTest('V117 equal-rule entries of one street group keep one sign', () => {
  const b = buildCity('shared entries', 1);
  for (const y of [0, 3])
    b.road(b.node(0, y), b.node(60, y), { streetGroupId: 'shared' }).access = { all: 'delivery' };
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  expect(placeStreet(result.compiled, b.city, []).signs).toHaveLength(1);
});

unitTest('V117 equal-rule entries of one street group far apart keep their own signs', () => {
  // Lead: the two directions of a long restricted street enter at opposite ends.
  const b = buildCity('distant entries', 1);
  const west = b.node(0, 0),
    east = b.node(120, 0);
  b.road(b.node(-60, 0), west);
  b.road(b.node(180, 0), east);
  for (const [from, to] of [
    [west, east],
    [east, west],
  ] as const)
    b.road(from, to, { streetGroupId: 'long' }).access = { all: 'delivery' };
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  expect(placeStreet(result.compiled, b.city, []).signs).toHaveLength(2);
});

unitTest.each(['motorway', 'trunk', 'ramp'] as const)(
  'V117 UK %s edges are all white',
  (roadClass) => {
    const b = buildCity('UK edges', 1);
    b.road(b.node(0, 0), b.node(100, 0), { roadClass });
    const result = compile(b.city);
    if (!result.ok) throw Error('compile');
    const marks = roadMarkingGeometry(
      result.compiled,
      result.compiled.roads[0]!,
      b.city,
      markingThemes.uk,
    ).below.filter((s) => s.role === 'edge');
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.every((s) => (s.color ?? markingThemes.uk.colors.edge) === 0xfffcf3)).toBe(true);
  },
);

unitTest.each(['right', 'left'] as const)(
  'V117 UK %s-driving residential kerbs are yellow and divided primary medians are white',
  (drivingSide) => {
    const b = buildCity('UK street', 1);
    b.city.drivingSide = drivingSide;
    b.street(b.node(0, 0), b.node(100, 0));
    const divided = b.street(b.node(0, 50), b.node(100, 50));
    for (const r of divided) {
      r.streetGroupId = null;
      r.corridorId = 'divided';
      r.lateralOffsetM += 4;
      r.roadClass = 'primary';
    }
    if (drivingSide === 'left') for (const r of Object.values(b.city.roads)) r.lateralOffsetM *= -1;
    // TASK-276: the yellow lines are the importer's (`kerbLine`), here on every nearside kerb.
    for (const r of Object.values(b.city.roads))
      r.provenance = { ...r.provenance, inferred: [`kerbLine:${drivingSide}:double`] };
    const result = compile(b.city);
    if (!result.ok) throw Error('compile');
    for (const r of result.compiled.roads) {
      const edges = roadMarkingGeometry(result.compiled, r, b.city, markingThemes.uk).below.filter(
        (s) => s.role === 'edge',
      );
      expect(edges.length).toBeGreaterThan(0);
      for (const s of edges) {
        const y = s.points[0]!.y;
        const median = r.corridorId === 'divided' && Math.abs(y - 50) < 5;
        expect(s.color ?? markingThemes.uk.colors.edge).toBe(median ? 0xfffcf3 : 0xf2ca4b);
      }
    }
  },
);

unitTest('V117 UK kerb lines leave out parking strip runs (lead, TASK-103 merge)', () => {
  const b = buildCity('UK strip', 1);
  b.city.drivingSide = 'left';
  const [road] = b.street(b.node(0, 0), b.node(120, 0));
  for (const r of Object.values(b.city.roads)) r.lateralOffsetM *= -1;
  // TASK-276: a double line read from OSM (`kerbLine`); a single one runs on beside a strip.
  road!.provenance = { ...road!.provenance, inferred: ['kerbLine:left:double'] };
  const yellow = (city: typeof b.city) => {
    const result = compile(city);
    if (!result.ok) throw Error('compile');
    const r = result.compiled.roads[result.compiled.index.road.get(road!.id)!]!;
    return roadMarkingGeometry(result.compiled, r, city, markingThemes.uk)
      .below.filter((s) => s.role === 'edge' && (s.color ?? 0xf2ca4b) === 0xf2ca4b)
      .reduce((sum, s) => sum + cumulativeLengths(s.points).at(-1)!, 0);
  };
  const before = yellow(b.city);
  const id = allocateId(b.city, 'pk');
  (b.city.parking ??= {})[id] = {
    id,
    kind: 'roadside',
    name: null,
    access: 'public',
    placeId: null,
    capacity: 10,
    connectors: [],
    shape: null,
    strip: { roadId: road!.id, side: 'left', fromM: 30, toM: 85, layout: 'parallel' },
    provenance: { source: 'authored' },
  };
  // The 55 m run leaves the yellow line; the rest of the kerb keeps it.
  expect(before - yellow(b.city)).toBeGreaterThan(50);
  expect(yellow(b.city)).toBeGreaterThan(20);
});

// Main 606ee51: display-only fixes must retain all network, lamp, curb and DE/US paint bytes.
// Lead, TASK-111 merge: compile pins follow V107 (crossing spans and walk phases added; the
// previous pins return with them stripped); TASK-103 moves Munich and Sindelfingen as in V107,
// and its parking bands move their lamps and curbs outward (V103 covers them).
// TASK-123: only the walk graph and derived signal walk indices move.
// TASK-123: only the walk graph and derived signal walk indices move.
// TASK-140 (B59): compile pins follow V107 (walk links at the stripes; only the walk graph and
// the signal walk lists move).
// TASK-169: DE and US paint add keep-clear markings at lot and garage mouths; without
// `keepClearMarkings` every paint pin equals ddd8a78's (main with TASK-175).
const pins = {
  grid: {
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
    compile: '8e66452383b2cd08487b3bce996f6b1186e5a2985eb4710c7c4313d09dfe9d6a',
    lamps: '71367c98917e1fca8977d06e2046b9ff85d32dee19522c4450b3c7a9486b1bfa',
    curbs: 'e45b9bee6d047cf3354bb3e6f57e86ae929db7210a24bf866f44e2e46892736d',
    // TASK-347: de and us paint re-pinned: lines run on across nodes drawn as road (`roadStrip`).
    de: '2d19675fa4222eb502744d015d9bcf2e7169d619527efadfd943dde61a1214df',
    // TASK-432: a mouth on both carriageways of a street paints its KEEP CLEAR legend once.
    us: '6233573fd7ff2c9239624efb4e61bf926052fd3b6b5e1e68ebd1fff294c8723f',
  },
  town: {
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
    compile: '1fbd0e230ff00e00cb1f8e859c1fb54704c581535d9c39aadc30fe294eb0cf98',
    lamps: 'b198fe761b2b9bfed587a39835d3ac97803321e6ddf6a5608fa6a0e6261d3035',
    curbs: '7ec241b43d488f06b368df914a618ec58a4454c93e62e0ef7a65ae7adafba9b0',
    // TASK-347: de and us paint re-pinned: lines run on across nodes drawn as road (`roadStrip`).
    de: '39b40855b079fc97c79df7887eb1654b9590610ed4e0f821687db493d8b0d41a',
    us: '3dec37ef7e428bcd3946368484606f4c55cc43030b1fcb9df969c27415e8ddef',
  },
  // TASK-131 keeps OSM geometry (no node merges, junction groups): the real cities' roads,
  // lamps, curbs and paint move, so they no longer equal main's.
  // Munich re-pinned for 06dae00 (median crossings offset by half their lane block)
  // and e4654d8 (merging lanes kept on a group's inner roads).
  munich: {
    // TASK-135: Munich's 54 tram tracks gain `form` and `provenance`; with them stripped (the
    // import without assignTramForms) every pin equals c3a6ec2's. Lead: Munich re-pinned for
    // TASK-135 and TASK-140 together.
    // TASK-132: building passages (Munich 18 tracks, Sindelfingen 3) gain `covered`; with it
    // stripped every pin equals 2df05a1's.
    // TASK-149 opens curbs at mapped parking mouths and bays in both extracts.
    // TASK-144 physical compile/lamps stay fixed; TASK-146 changes drawing-only curbs/paint.
    // TASK-152, TASK-156 and TASK-164 append 87 + 22 + 17 Munich bay departure connectors (lane connector lists too); with them
    // removed every pin equals 3e9951a's.
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-180: generated signal programs are fixed-time again (no `actuated`, as before TASK-170).
    // TASK-190: no bay under 4.5 m of a ramp: Munich pk:2050 and pk:2056 lose 2 + 4 bays, so their capacities and every
    // later parking space and connector index move; with the bays restored every pin equals 9680f36's.
    // TASK-194: generated signal programs are actuated (`actuated: true`).
    // TASK-213: two corners are rounded (n:324's acute corner a gore; n:661's gore tip).
    // TASK-214: lanes through splits and merges (Munich: r:589, r:728, the n:27 and n:194 ramps).
    // TASK-220: 16 of Munich's 54 tram tracks change `form` (10 grass, 6 embedded); with every
    // tram `form` stripped the city equals b3bcde6's.
    // TASK-233: Munich's 10 Trappentreustraße roads are shared lanes (sharedLane inferred, no centre line).
    // TASK-235 (TASK-221): lane transitions carried through plain nodes (Munich: the n:194 ramp, r:259).
    // TASK-239: one crossing link from the zebra mapped only as node 1252289978 (at n:6).
    // TASK-271: Munich's 14 passage roads and 77 passage walk links at grade.
    // TASK-290: Munich's compiled garage connector c:1911 moves from r:1071 to r:1070.
    // TASK-294: four public roads only Munich's private r:1109 reaches are a pocket (zone ids).
    // TASK-279: crossing walk links that draw no paint are `unmarked` (Munich).
    // TASK-437: Munich's four lanes into n:635 stop 0.06 to 0.93 m farther back.
    // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
    // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
    // TASK-447 rule H: bays that reached a lane move clear of it, within a mapped area, or go.
    // TASK-447 merged on main 76de5daa: main's Munich geometry with the parking rules (4, H, G, F) on top.
    // TASK-432: bays stand up to Munich's lot junction corners, clear of the lots' circulation; the aisles crossing its service drives are drawn to their junctions.
    // TASK-503: lot bays a turning van's body sweeps are left out (lot capacities follow).
    // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (8 Munich nodes) on 497's side room and 503's bays.
    compile: '28c10da306e64908533656b3e873455c4a0eff8bf95beb685a988dc40072a1f1',
    // TASK-593: generated lamps keep 8 m from street trees, which stand by their own ways' seeds.
    lamps: '56713706919ab22155a288205543472eff9d99d9f4058835cdcb08c0abc60e41',
    // TASK-190: the curbs open at each bay, and six bays are gone.
    // TASK-214: lanes through splits and merges (Munich: r:589, r:728, the n:27 and n:194 ramps).
    // TASK-271: Munich's 14 passage roads and 77 passage walk links at grade.
    // TASK-290: Munich's garage mouth moves from r:1071 to r:1070 and changes the curb openings.
    // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
    // TASK-437: the curbs open at the one crossing band of r:636 and r:933 at n:635.
    // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
    // TASK-432: bays stand up to Munich's lot junction corners, clear of the lots' circulation; the aisles crossing its service drives are drawn to their junctions.
    // TASK-503: lot bays a turning van's body sweeps are left out, and their kerbs with them.
    curbs: 'a328f4260ea0d85e573001f0ba7a9044f4e2e96e013b466fdbac8aee9f8d7073',
    // TASK-229 (N1): the four dividers of the inner road r:267; without them both equal 5c47b75's.
    // TASK-233: Munich's 10 Trappentreustraße roads are shared lanes (sharedLane inferred, no centre line).
    // TASK-235 (TASK-221): lane transitions carried through plain nodes (Munich: the n:194 ramp, r:259).
    // TASK-241: no hatch at lane gains (18 roads), r:269#4's arrow left out (keep-clear box).
    // TASK-246: keep-clear boxes keep to the whole lane (r:654#3 and #4 left out).
    // TASK-256: no keep-clear box on shared one-lane streets (r:379, r:380: 3 boxes).
    // TASK-290: Munich's moved garage mouth changes German keep-clear paint on r:1070 and r:1071.
    // TASK-347: de and us paint re-pinned: lines run on across nodes drawn as road (`roadStrip`).
    // TASK-436: keep-clear boxes follow their lane's bends.
    // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
    // TASK-437: r:636 and r:933 share one crossing band and stop line at n:635.
    // TASK-494: n:27's gore ends at r:958's stop lines at n:647.
    // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
    // TASK-432: bays stand up to Munich's lot junction corners, clear of the lots' circulation; the aisles crossing its service drives are drawn to their junctions.
    // TASK-499: gores between roads of two levels (n:201, n:320) and stubs holding no whole chevron (n:27, n:194) are paved, not hatched.
    de: '5c55c53f1b56e7104609603015fb536cda380c0154082c007ed3650dd3c170f7',
    // TASK-214: lanes through splits and merges (Munich: r:589, r:728, the n:27 and n:194 ramps).
    // TASK-233: Munich's 10 Trappentreustraße roads are shared lanes (sharedLane inferred, no centre line).
    // TASK-235 (TASK-221): lane transitions carried through plain nodes (Munich: the n:194 ramp, r:259).
    // TASK-241: no hatch at lane gains (18 roads), r:269#4's arrow left out (keep-clear box).
    // TASK-246: keep-clear boxes keep to the whole lane (r:654#3 and #4 left out).
    // TASK-256: no keep-clear box on shared one-lane streets (r:379, r:380: 3 boxes).
    // TASK-290: Munich's moved garage mouth changes US keep-clear paint on r:1070 and r:1071.
    // TASK-436: fork arms' edge lines not in each other's lanes; keep-clear text follows bends.
    // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
    // TASK-437: r:636 and r:933 share one crossing band and stop line at n:635.
    // TASK-494: edge lines stop at other carriageways' lanes (12 roads); keep-clear legends of
    // lanes abreast stand side by side (17 roads); n:27's gore ends at r:958's stop lines.
    // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
    // TASK-432: bays stand up to Munich's lot junction corners, clear of the lots' circulation; the aisles crossing its service drives are drawn to their junctions.
    // TASK-499: gores between roads of two levels (n:201, n:320) and stubs holding no whole chevron (n:27, n:194) are paved, not hatched.
    us: '1e9130527e0b89853e47b7dd0a5443518f19f02e9319cb59748398f3db3df6ae',
  },
  sindelfingen: {
    // TASK-136/151: Sindelfingen's 18 crossing facilities gain `spans`, `stops` and `railSpans`; without them it equals main's pin.
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-180: generated signal programs are fixed-time again (no `actuated`, as before TASK-170).
    // TASK-194: generated signal programs are actuated (`actuated: true`).
    // TASK-213: four corners are rounded (gore fillets at n:27, n:68, n:1162; n:365's corner).
    // TASK-214: lanes through splits and merges (Sindelfingen geometry moves by millimetres).
    // TASK-233: 8 Sindelfingen roads are shared lanes (sharedLane inferred, no centre line).
    // TASK-235 (TASK-221): lane transitions carried through plain nodes (Sindelfingen geometry moves by millimetres).
    // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
    // TASK-290: Sindelfingen's compiled garage connector c:1449 moves from r:97 to r:954.
    // TASK-294: lot pk:1490, reached only through the works' private roads, gains its bay departures.
    // TASK-348: Sindelfingen's signalised crossings n:422 and n:733 laid out as plain nodes.
    // TASK-351: Entenseestraße's loop joins the circulation core; p:1408, p:1410 move onto it.
    // TASK-348 + TASK-351: both on main (crossings laid out as plain nodes; the new circulation core).
    // TASK-279: crossing walk links that draw no paint are `unmarked` (Sindelfingen).
    // TASK-385: the mapped A 81 placement opens the median between the carriageways.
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
    compile: 'eb2b7f1be5a785d9cca2589b4e11b424d669f1a2b98036485e2920b8ced86ea5',
    // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
    // TASK-351: Entenseestraße's loop joins the circulation core; p:1408, p:1410 move onto it.
    // TASK-449: Sindelfingen's fork n:673 keeps Benzstraße's line (its branch follows that direction).
    // Merge with main 4fa981f3, York 45 and the rebuilt Sindelfingen archive (two roadside strip ends at moved crossing bands).
    lamps: '635ee3189423daf5f03743c5a169e60c6185098998f0d95b9cd03b3c29abc8e1',
    // TASK-235 (TASK-221): lane transitions carried through plain nodes (Sindelfingen geometry moves by millimetres).
    // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
    // TASK-290: Sindelfingen's garage mouth moves from r:97 to r:954 and changes the curb openings.
    // TASK-348: Sindelfingen's signalised crossings n:422 and n:733 laid out as plain nodes.
    // TASK-351: p:1408's and p:1410's garages move onto Entenseestraße's loop (driveway mouths).
    // TASK-348 + TASK-351: both on main (crossings laid out as plain nodes; the new circulation core).
    // TASK-385: curbs follow the placed A 81 lane blocks.
    // TASK-436: no side-by-side strip in the lanes of the forks r:13/r:439 and r:435/r:1004.
    // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
    // TASK-449: Sindelfingen's fork n:673 keeps Benzstraße's line (its branch follows that direction).
    // TASK-440 phase 2: lane gains taper on the road before (r:595 to r:1058 at Tor 5, the A 81's r:1255 to r:1252).
    // Merge with main 4fa981f3, York 45 and the rebuilt Sindelfingen archive (two roadside strip ends at moved crossing bands).
    // TASK-432: lot aisle corners take 1.5 m curbs; bays stand up to a lot's own junction corners.
    // TASK-497: Sindelfingen's r:595 and r:1058 at Tor 5 keep off the building at n:594 by the imported side room (r:1058's outer lane opens 2.5 m on).
    // TASK-503: lot bays a turning van's body sweeps are left out, and their kerbs with them.
    curbs: '744b61063cb2d41b7e0f752e051f0dabfeb9460f31df977ab314fde4c3e214ee',
    // TASK-233: 8 Sindelfingen roads are shared lanes (sharedLane inferred, no centre line).
    // TASK-240: arrows of the junction ahead on r:1057 and r:821.
    // TASK-241: no hatch at lane gains (5 roads).
    // TASK-256: no keep-clear box on shared one-lane streets (r:737, r:738: 2 boxes).
    // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
    // TASK-290: Sindelfingen's moved garage mouth changes German keep-clear paint on r:97 and r:954.
    // TASK-347: de and us paint re-pinned: lines run on across nodes drawn as road (`roadStrip`).
    // TASK-348: Sindelfingen's signalised crossings n:422 and n:733 laid out as plain nodes.
    // TASK-351: p:1408's and p:1410's garages move onto Entenseestraße's loop (driveway mouths).
    // TASK-348 + TASK-351: both on main (crossings laid out as plain nodes; the new circulation core).
    // TASK-385: markings follow the placed A 81 lane blocks.
    // TASK-436: keep-clear boxes follow their lane's bends.
    // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
    // TASK-471: six stop lines move back where a waiting car stood in another road's lane.
    // TASK-494: no merge arrow on r:137's taper (7.8 m lane, 5.5 m taper).
    // TASK-449: Sindelfingen's fork n:673 keeps Benzstraße's line (its branch follows that direction).
    // TASK-440 phase 2: lane gains taper on the road before (r:595 to r:1058 at Tor 5, the A 81's r:1255 to r:1252).
    // TASK-471 leftovers: moved lines keep off crossings, behind the node too, at one line.
    // Merge with main 4fa981f3, York 45 and the rebuilt Sindelfingen archive (two roadside strip ends at moved crossing bands).
    // TASK-447 rules 4 and H: those lots' ways in; bays that reached a lane move clear of it or go.
    // TASK-447 merged on main 76de5daa: main's Sindelfingen geometry with the parking rules (4, H, G, F) on top.
    // TASK-432: lot aisle corners take 1.5 m curbs; bays stand up to a lot's own junction corners;
    // no access sign or keep-clear box on a lot's own drive.
    // TASK-432: corner bays that would cut a bay or an entry off are left out (the courtyard lot pk:1476 keeps its passage).
    // TASK-499: the gore at n:462 holds no whole chevron: paved, not hatched.
    // TASK-497 on top: Sindelfingen's r:595 and r:1058 at Tor 5 keep off the building at n:594 by the imported side room (r:1058's outer lane opens 2.5 m on).
    // Car exits found with the city's own gateways: lot pk:1477's ways move from r:1553 to r:499, where cars can leave.
    de: '433e3e590821548a7d4d96870b6ec9736e501d1cc3844ffcd5850b85ddda532b',
    // TASK-235 (TASK-221): lane transitions carried through plain nodes (Sindelfingen geometry moves by millimetres).
    // TASK-240: arrows of the junction ahead on r:1057 and r:821.
    // TASK-241: no hatch at lane gains (5 roads).
    // TASK-256: no keep-clear box on shared one-lane streets (r:737, r:738: 2 boxes).
    // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
    // TASK-290: Sindelfingen's moved garage mouth changes US keep-clear paint on r:97 and r:954.
    // TASK-348: Sindelfingen's signalised crossings n:422 and n:733 laid out as plain nodes.
    // TASK-351: p:1408's and p:1410's garages move onto Entenseestraße's loop (driveway mouths).
    // TASK-348 + TASK-351: both on main (crossings laid out as plain nodes; the new circulation core).
    // TASK-385: markings follow the placed A 81 lane blocks.
    // TASK-436: fork arms' edge lines not in each other's lanes; keep-clear text follows bends.
    // TASK-432: lot aisles are drawn up to the kerb of a street they are not joined to.
    // TASK-471: six stop lines move back where a waiting car stood in another road's lane.
    // TASK-494: edge lines stop at other carriageways' lanes (22 roads); keep-clear legends of
    // lanes abreast stand side by side (8 roads); no merge arrow on r:137's taper.
    // TASK-449: Sindelfingen's fork n:673 keeps Benzstraße's line (its branch follows that direction).
    // TASK-440 phase 2: lane gains taper on the road before (r:595 to r:1058 at Tor 5, the A 81's r:1255 to r:1252).
    // TASK-471 leftovers: moved lines keep off crossings, behind the node too, at one line.
    // Merge with main 4fa981f3, York 45 and the rebuilt Sindelfingen archive (two roadside strip ends at moved crossing bands).
    // TASK-447 rules 4 and H: those lots' ways in; bays that reached a lane move clear of it or go.
    // TASK-447 merged on main 76de5daa: main's Sindelfingen geometry with the parking rules (4, H, G, F) on top.
    // TASK-432: lot aisle corners take 1.5 m curbs; bays stand up to a lot's own junction corners;
    // no access sign or keep-clear inside a lot; a mouth's KEEP CLEAR legend once per street.
    // TASK-432: corner bays that would cut a bay or an entry off are left out (the courtyard lot pk:1476 keeps its passage).
    // TASK-499: the gore at n:462 holds no whole chevron: paved, not hatched.
    // TASK-497 on top: Sindelfingen's r:595 and r:1058 at Tor 5 keep off the building at n:594 by the imported side room, and US edge lines follow a widened road's kerb.
    // Car exits found with the city's own gateways: lot pk:1477's ways move from r:1553 to r:499, where cars can leave.
    us: 'ee7b1ae0309496ed910b88382d347e4c503d69bca0a1deff97ad5179cc043e13',
  },
} as const;
const hash = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(value, (_, v: unknown) => (v instanceof Map ? [...v] : v)))
    .digest('hex');
test.each(tierCities(['grid', 'town', 'munich', 'sindelfingen'] as const))(
  'V117 %s preserves main geometry and resolves sign collisions',
  (name) => {
    const source = loadAuditCity(name),
      city = compileAuditCity(name);
    expect(hash(compile(source))).toBe(pins[name].compile);
    const trees = placeTrees(city, treeContext(source)).trees;
    const start = performance.now(),
      street = placeStreet(city, source, trees);
    console.info('V117', name, {
      placementMs: performance.now() - start,
      ...street.counts.signPlacement,
    });
    expect(hash(street.lamps)).toBe(pins[name].lamps);
    expect(hash(street.curbs)).toBe(pins[name].curbs);
    for (const id of ['de', 'us'] as const)
      expect(
        hash([
          city.roads.map((r) => [
            roadMarkingGeometry(city, r, source, markingThemes[id]),
            transitionMarkings(city, r, markingThemes[id]),
          ]),
          city.nodes.map((n) => nodeMarkingGeometry(city, n, markingThemes[id])),
        ]),
      ).toBe(pins[name][id]);
    expect(street.counts.signPlacement.after).toEqual({ footprints: 0, posts: 0, pairs: [] });
    expect(hash(compile(source))).toBe(pins[name].compile);
  },
);

unitTest.each([8, 60])(
  'V117 a blocked %sm kerb retains and counts the sign at its limit',
  (length) => {
    const b = buildCity('blocked entries', 1);
    for (const y of [0, 0.5]) b.road(b.node(0, y), b.node(length, y)).access = { all: 'delivery' };
    const result = compile(b.city);
    if (!result.ok) throw Error('compile');
    const street = placeStreet(result.compiled, b.city, []);
    expect(street.signs).toHaveLength(2);
    expect(street.counts.signPlacement.before.posts).toBe(1);
    expect(street.counts.signPlacement.after.footprints).toBe(1);
    expect(street.counts.signPlacement.moved).toBe(1);
    const road = result.compiled.roads[1]!,
      edge = road.surface.slice(road.surface.length / 2).reverse();
    expect(street.signs[1]!.pos.x - edge[0]!.x).toBeCloseTo(
      Math.min(12, edge.at(-1)!.x - edge[0]!.x),
    );
  },
);
