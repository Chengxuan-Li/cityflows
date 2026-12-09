// TASK-136: crossing metadata/facilities change whole-network pins; T75 strips them and retains the previous bytes.
// TASK-127: compiled rail gains boundary flags; T62 still pins unchanged lanes/movements.
// TASK-124: re-pin repaired/split connector data and exit warnings; T61 pins unchanged car geometry and strips.
// TASK-126: whole-city/compile pins include rail and station metadata; T62 keeps main lane/movement hashes.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { tierCities } from '../tier';
import { vehicleJson } from '../vehicle-json';
import { withoutLotAisles } from '../without-lot-aisles';

// TASK-110's walk data is excluded, as in T44.
const hash = (value: unknown) => createHash('sha256').update(vehicleJson(value)).digest('hex');
// TASK-119 re-pins parking-place removal and owner links; T55 separately pins main's vehicle
// geometry. No original entity is reconstructed by the aisle-stripping oracle.
// TASK-131 keeps OSM geometry (no node merges, junction groups): the aisle-free networks no
// longer equal main's (main: Munich 33bfd6b9…/3c6dfcc5…, Sindelfingen b72831fb…/c9e05f99…).
// Munich re-pinned for 06dae00 (median crossings offset by half their lane block)
// and e4654d8 (merging lanes kept on a group's inner roads).
// TASK-135: Munich's 54 tram tracks gain `form` and `provenance`; with them stripped (the
// import without assignTramForms) every pin equals c3a6ec2's.
// TASK-132: building passages (Munich 18 tracks, Sindelfingen 3) gain `covered`; with it
// stripped every pin equals 2df05a1's.
// TASK-137: Munich gains 14 `rail.tramStops` (ids ts:10812 to ts:10825 move `nextId`); with those
// removed and `nextId` 14 lower, the city hash is dfd83d49…, and the compile hash is unchanged.
const baseline = {
  'munich-donnersberger': [
    // TASK-180: generated signal programs are fixed-time again (no `actuated`, as before TASK-170).
    // TASK-194: generated signal programs are actuated (`actuated: true`).
    // TASK-214: lanes through splits and merges (Munich: r:589, r:728, the n:27 and n:194 ramps).
    // TASK-220: 16 of Munich's 54 tram tracks change `form` (10 grass, 6 embedded); with every
    // tram `form` stripped the city equals b3bcde6's.
    // TASK-233: Munich's 10 Trappentreustraße roads are shared lanes (sharedLane inferred, no centre line).
    // TASK-271: Munich's 14 passage roads and 77 passage walk links at grade.
    // TASK-290: Munich's aisle-stripped city retains garage connector c:1911 on r:1070.
    // TASK-432: Munich's lot aisles that cross its service drives end at junctions there (r:10881-r:10888); bays stand up to the lots' own junction corners, clear of their circulation.
    // TASK-497: imported roads gain `sideRoomM`, the room beside them free of buildings.
    'd034673779f083b7ed5aeca7a661ec5f8ebc7037e6712c313b7c067735a5d9f6',
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-180: generated signal programs are fixed-time again (no `actuated`, as before TASK-170).
    // TASK-194: generated signal programs are actuated (`actuated: true`).
    // TASK-214: lanes through splits and merges (Munich: r:589, r:728, the n:27 and n:194 ramps).
    // TASK-220: 16 of Munich's 54 tram tracks change `form` (10 grass, 6 embedded); with every
    // tram `form` stripped the city equals b3bcde6's.
    // TASK-233: Munich's 10 Trappentreustraße roads are shared lanes (sharedLane inferred, no centre line).
    // TASK-235 (TASK-221): lane transitions carried through plain nodes (Munich: the n:194 ramp, r:259).
    // TASK-271: Munich's 14 passage roads and 77 passage walk links at grade.
    // TASK-290: Munich's aisle-stripped compile places garage connector c:1911 on r:1070.
    // TASK-294: four public roads only Munich's private r:1109 reaches are a pocket (zone ids).
    // TASK-437: Munich's four lanes into n:635 stop 0.06 to 0.93 m farther back.
    // TASK-440 phase 2: lane gains taper on the road before (gainWidenings) and the walk and rail beside them follow.
    // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m).
    // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
    // TASK-432: Munich's lot aisles that cross its service drives end at junctions there (r:10881-r:10888); bays stand up to the lots' own junction corners, clear of their circulation.
    // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (8 Munich nodes) on 497's side room and 503's bays.
    '8b4eaf1348a648178b7f3f05742007a49455dd216bee2093fc6189fc31376ec0',
  ],
  'sindelfingen-a81': [
    // TASK-180: generated signal programs are fixed-time again (no `actuated`, as before TASK-170).
    // TASK-194: generated signal programs are actuated (`actuated: true`).
    // TASK-214: lanes through splits and merges (Sindelfingen geometry moves by millimetres).
    // TASK-233: 8 Sindelfingen roads are shared lanes (sharedLane inferred, no centre line).
    // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
    // TASK-290: Sindelfingen's aisle-stripped city retains garage connector c:1449 on r:954.
    // TASK-351: Entenseestraße's loop joins the circulation core; p:1408, p:1410 move onto it.
    // TASK-254: the A 81's `placement=right_of:1` (r:464, r:1252, r:1254 set 1.75 m right).
    // TASK-497: imported roads gain `sideRoomM`, the room beside them free of buildings.
    '7e5832360e34af9ed361290e04cafbf2b0490c431165a763a2b11f8d75b21368',
    // TASK-175: compiled nodes, roads and lanes gain `grade`; with it stripped every pin equals 6ea2994's.
    // TASK-180: generated signal programs are fixed-time again (no `actuated`, as before TASK-170).
    // TASK-194: generated signal programs are actuated (`actuated: true`).
    // TASK-214: lanes through splits and merges (Sindelfingen geometry moves by millimetres).
    // TASK-233: 8 Sindelfingen roads are shared lanes (sharedLane inferred, no centre line).
    // TASK-235 (TASK-221): lane transitions carried through plain nodes (Sindelfingen geometry moves by millimetres).
    // TASK-271: Sindelfingen's 48 passage roads at grade; a works block splits in two.
    // TASK-290: Sindelfingen's aisle-stripped compile places garage connector c:1449 on r:954.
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
    // TASK-497: Sindelfingen's r:595 and r:1058 at Tor 5 keep off the building at n:594 by the imported side room.
    // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (4 Sindelfingen nodes) on 497's side room and 503's bays.
    'd795546358f02677d8d28edf96ff4f72be7626f1df63f8ca29c7065c9dee1878',
  ],
};

test.each(tierCities(['munich-donnersberger', 'sindelfingen-a81'] as const))(
  'T49 %s: aisles and mapped public joins preserve the contracted network; counts and capacity',
  (name) => {
    const imported = importOsmCached(readFileSync('fixtures/osm/' + name + '.osm', 'utf8'), {
      importerVersion: '1',
      context: false,
      terrain: false,
    });
    if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
    const city = imported.city;
    const stripped = withoutLotAisles(city);
    // TASK-114 and TASK-372 add metadata, not part of these German network pins (as in T44).
    const { markingTheme, country, ...network } = stripped;
    expect([markingTheme, country]).toEqual(['de', 'de']);
    expect(hash(network)).toBe(baseline[name][0]);
    expect(hash(compile(stripped))).toBe(baseline[name][1]);
    const start = performance.now();
    const compiled = compile(city);
    const compileMs = performance.now() - start;
    const baselineStart = performance.now();
    compile(stripped);
    const mainCompileMs = performance.now() - baselineStart;
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    // TASK-102's garages share `City.parking`.
    const lots = Object.values(city.parking!).filter((f) => f.kind === 'lot');
    const aisles = new Set(lots.flatMap((lot) => lot.aisles!));
    const stalls = compiled.compiled.lots!.reduce((s, lot) => s + lot.stallCount, 0);
    // These four Munich lots previously contributed no bays to the T49 census.
    // Verify the restored bays separately and keep the original census tolerance.
    const restored =
      name === 'munich-donnersberger'
        ? [54172005, 106547917, 106547920, 372315670].map((osmId) => {
            const lot = lots.find((f) => f.provenance.osmIds?.includes(osmId))!;
            return compiled.compiled.lots!.find((f) => f.id === lot.id)!.stallCount;
          })
        : [];
    // TASK-190: the third and fourth lose bays under a ramp's low end (10 to 8, 6 to 2).
    if (restored.length) expect(restored).toEqual([86, 17, 8, 2]);
    const counts = [lots.length, aisles.size, stalls - restored.reduce((sum, n) => sum + n, 0)];
    // TASK-103 also fills lots without mapped aisles, without adding a vehicle road.
    // TASK-432: Sindelfingen's bays stand up to the corners of its lots' own junctions (505 to 584).
    const expected = name === 'munich-donnersberger' ? [25, 51, 395] : [31, 147, 584];
    counts.forEach((value, i) =>
      expect(Math.abs(value - expected[i]!)).toBeLessThanOrEqual(expected[i]! * 0.1),
    );
    for (const id of aisles) {
      const road = city.roads[id]!;
      expect(road.roadClass).toBe('service');
      expect(road.speedLimitMps).toBe(10 / 3.6);
      expect(road.access?.all).not.toBe('yes');
    }
    const mismatches = compiled.compiled.lots!.flatMap((lot) => {
      const source = city.parking![lot.id]!;
      if (source.provenance.inferred?.includes('capacity')) {
        expect(source.capacity).toBe(lot.stallCount);
        return [];
      }
      return Math.abs(lot.stallCount - source.capacity) > Math.max(1, source.capacity) * 0.3
        ? [
            {
              id: lot.id,
              osmIds: source.provenance.osmIds,
              capacity: source.capacity,
              stalls: lot.stallCount,
            },
          ]
        : [];
    });
    console.info('T49', name, {
      lots: lots.length,
      aisles: aisles.size,
      stalls,
      compileMs,
      mainCompileMs,
      unreachable: imported.diagnostics.filter((d) => d.code === 'parking_unreachable').length,
      inferredEntries: lots.filter((l) => l.provenance.inferred?.includes('driveway')).length,
      mismatches,
    });
  },
);
