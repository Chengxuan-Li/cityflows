import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import { buildFreiburgProject, freiburgProject, openFreiburg } from '../../bench/freiburg';
import { probeMorning } from '../../bench/import-probe';
import { compile, type CompiledCity } from '../../src/network';
import { compileRail } from '../../src/network/rail';
import { trainTimetable, trainsAt } from '../../src/network/trains';
import { tramCensus, tramTimetable } from '../../src/network/trams';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-198: the landing city, as bundled (fixtures/projects/freiburg.cityflows.json), and its
// morning at the showcase demand (0.15 persons per resident, mode choice on), 7:00 to 10:00.

/** The entries where Freiburg's polygon crosses a road of tertiary class or above, by the OSM
 * ways each gateway serves (docs/decisions/2026-11-17-landing-city.md). The polygon's east tip
 * cuts the ring road between Leopoldring and Schlossbergring, whose joining way lies outside the
 * extract, so each is an entry. TASK-270: the B 31 link out at Lessingstraße (234491459) loops back
 * in outside the extract and no public road inside reaches it, so it has no connector, and
 * Lessingstraße's way in pairs with Schnewlinstraße's carriageways. */
const entries: Record<string, number[]> = {
  'Habsburgerstraße, B 3 north': [30313858, 478569866],
  'Stefan-Meier-Straße': [986453816],
  'Breisacher Straße': [23024406],
  'Schnewlinstraße, B 3 west, and Lessingstraße': [27049877, 27363593, 30339507],
  'B 31 west, Autobahnzubringer Mitte and its links': [39223471, 208424805, 229626071, 526811436],
  Kronenstraße: [239527135, 420014063],
  'Günterstalstraße, L 124': [240454244, 4099150],
  'B 31 east, Schwarzwaldstraße and Leo-Wohleb-Straße': [10209572, 242170278],
  Schlossbergring: [1259488934, 1309085569],
  Leopoldring: [243604098, 51984086],
};

let city: City;
let compiled: CompiledCity;
let project: Awaited<ReturnType<typeof openFreiburg>>;
let morning: ReturnType<typeof probeMorning>;
/** The most wait any single visit to one road added (TASK-154's drain criterion, generalised to
 * every road as TASK-197 measured it), sampled every simulated second, and where. */
const worstVisit = { addedS: 0, road: '' };

beforeAll(async () => {
  project = await openFreiburg();
  city = project.city;
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  compiled = result.compiled;
  const visits = new Map<number, { road: number; waitS: number }>();
  let tick = 0;
  morning = probeMorning(city, compiled, 0.15, {
    observe(engine) {
      if (++tick % 10) return;
      const snapshot = engine.snapshot();
      const active = new Set(snapshot.id);
      for (const id of visits.keys()) if (!active.has(id)) visits.delete(id);
      for (const [i, id] of snapshot.id.entries()) {
        const segment = snapshot.lane[i]!;
        if (segment === -2147483648) {
          visits.delete(id);
          continue;
        }
        const lane = segment < 0 ? compiled.movements[-segment - 1]!.fromLane : segment;
        const road = compiled.lanes[lane]!.road;
        const visit = visits.get(id);
        const waitS = engine.inspect(id)!.waitingS;
        if (visit?.road !== road) visits.set(id, { road, waitS });
        else if (waitS - visit.waitS > worstVisit.addedS)
          Object.assign(worstVisit, {
            addedS: waitS - visit.waitS,
            road: compiled.roads[road]!.id,
          });
      }
    },
  });
  console.info('Freiburg morning at 0.15, mode choice on', {
    persons: morning.persons,
    completed: morning.completed,
    failed: morning.failed,
    failedByReason: morning.failedByReason,
    stalledHeads: morning.stalledHeads,
    failures: morning.failures,
    localArrivals: morning.localArrivals,
    worstVisit,
    stateHash: morning.stateHash,
    gatewayTrips: morning.gatewayTrips,
  });
}, limit(900_000));

test('Freiburg has a gateway at each entry and nowhere else', () => {
  const gateways = Object.values(city.places).filter((p) => p.kind === 'gateway');
  const byWays = gateways.map((g) => [...g.provenance.osmIds!].sort((a, b) => a - b).join(','));
  expect(byWays.sort()).toEqual(
    Object.values(entries)
      .map((ways) => [...ways].sort((a, b) => a - b).join(','))
      .sort(),
  );
});

test('every entry carries trips in and out by 10:00', () => {
  const gateways = Object.values(city.places).filter((p) => p.kind === 'gateway');
  for (const gateway of gateways) {
    const trips = morning.gatewayTrips[gateway.id];
    expect(trips?.entered, `${gateway.id} entered`).toBeGreaterThan(0);
    expect(trips?.left, `${gateway.id} left`).toBeGreaterThan(0);
  }
});

test('trams run the main lines through Bertoldsbrunnen, both ways', () => {
  const rail = compileRail(city)!;
  const table = tramTimetable(rail);
  const census = tramCensus(rail, table);
  console.info(
    'Freiburg trams',
    census.routes.map((r) => `${r.destination}: ${r.stops.map((s) => s.name).join(', ')}`),
  );
  const end = (node: number) => rail.nodes[node]!.id;
  // West at the Stühlingerbrücke, east at the Schwabentorbrücke, north on Habsburgerstraße,
  // south on Günterstalstraße, and the line from Kronenstraße; then (TASK-202) the Rotteckring
  // both ways, between Habsburgerstraße and Kronenstraße, and the Schwabentorschleife from the
  // east and back. TASK-214's rebuild of the project renumbers the rail nodes by one; TASK-270's
  // (one gateway and one connector fewer) by two down; TASK-281's (one lot driveway fewer) by one;
  // TASK-351's (two car parks' split exits become one connector each) by two. TASK-385's tagged
  // geometry rebuild allocates one more ID before the rail, moving the IDs up by one.
  expect(table.routes.map((r) => `${end(r.from)}>${end(r.to)}`)).toEqual([
    'rn:12239>rn:12222',
    'rn:12880>rn:12222',
    'rn:12224>rn:12557',
    'rn:12513>rn:12573',
    'rn:12045>rn:12511',
    'rn:12513>rn:12878',
    'rn:12880>rn:12511',
    'rn:12224>rn:12222',
  ]);
  for (const route of table.routes.slice(0, 5).filter((r) => end(r.from) !== 'rn:12880'))
    expect(route.stops.map((s) => s.name)).toContain('Bertoldsbrunnen');
  expect(census.routes.map((r) => r.perHour)).toEqual([10, 10, 10, 10, 10, 10, 10, 10]);
  expect(table.periodS).toBe(720);
  // Every mapped stop has a tram (TASK-202; TASK-198 served 24 of the 32).
  expect(census.servedStops).toHaveLength(32);
  expect(census.unservedStops).toEqual([]);
  // TASK-214's rebuild: the renumbered ids' offsets no longer fitted 10 an hour, so the lead's
  // salted retry in `buildTimetable` picks other offsets (same routes and headways).
  // TASK-255: seven more junction groups move the tram stop ids allocated after them by seven
  // (ts:13306 to ts:13313); same routes, stops and headways.
  // TASK-270: the ids two down give other offsets; same routes, stops and headways.
  // TASK-281: the ids one further down, again other offsets; same routes, stops and headways.
  // TASK-351: the ids two further down, again other offsets; same routes, stops and headways.
  // TASK-385: the IDs one up, again other offsets, with the same routes, stops and headways.
  expect(table.hash).toBe('427b4cee');
  for (let time = 0; time < 86400; time += 5) {
    const used = new Set<number>();
    for (const tram of trainsAt(rail, table, time))
      for (const track of tram.occupied) {
        if (used.has(track)) throw Error(`Tram collision at ${time} on ${rail.tracks[track]!.id}`);
        used.add(track);
      }
  }
  expect(trainTimetable(rail).routes).toHaveLength(5);
});

test('TASK-387: the curb lane on Friedrichstraße reaches the slip road in lane order', () => {
  const exits = (id: string) =>
    compiled.lanes[compiled.index.lane.get(id)!]!.out.map(
      (m) => compiled.lanes[compiled.movements[m]!.toLane]!.id,
    );
  // TASK-234 removed the crossover and slip-road diverge from the group. The right
  // arrow now applies at the second seam, not at the crossover one seam earlier.
  expect(exits('r:1148#4')).toEqual(['r:1149#4']);
  expect(exits('r:1149#4')).toEqual(['r:2153#0']);
});

test(
  'the bundled project is the curated build of the committed extract',
  async () => {
    expect(await buildFreiburgProject()).toBe(readFileSync(freiburgProject, 'utf8'));
    expect(city.name).toBe('Freiburg im Breisgau');
    expect(project.population).toHaveLength(morning.persons);
    expect(project.scenarios[0]!.demand.personsPerResident).toBe(0.15);
    const buildings = city.context!.features.filter(
      (f): f is Extract<typeof f, { kind: 'area' }> => f.kind === 'area' && f.class === 'building',
    );
    // TASK-201: 3D draws a building's parts instead of its outline. Above the Schwabentor's 48 m
    // stand only the Münster's choir towers and openwork spire (from 37 m) and the Martinstor.
    const drawn = buildings.flatMap((b) =>
      (b.parts ?? [b]).map((part) => ({ ...part, of: b.sub })),
    );
    expect(
      drawn
        .filter((part) => (part.heightM ?? 0) > 48)
        .map((part) => [part.of, part.heightM, part.minHeightM, part.roof?.shape]),
    ).toEqual([
      ['cathedral', 53, undefined, 'pyramidal'],
      ['cathedral', 53, undefined, 'pyramidal'],
      ['cathedral', 116, 37, 'pyramidal'],
      ['gatehouse', 53, undefined, 'hipped'],
    ]);
    expect(buildings.find((b) => b.sub === 'cathedral')?.parts).toHaveLength(31);
    expect(buildings.filter((b) => b.parts)).toHaveLength(82);
    // Building passages and covered streets run at grade.
    const covered = [41455470, 157116842, 30343822, 111812982, 48280860];
    const roads = Object.values(city.roads).filter((r) =>
      r.provenance.osmIds?.some((id) => covered.includes(id)),
    );
    expect(roads.length).toBeGreaterThanOrEqual(5);
    expect(roads.filter((r) => (r.layer ?? 0) !== 0)).toEqual([]);
    expect(project.view?.camera).toMatchObject({ '3d': { pitch: 50, bearing: -60 } });
    // TASK-201: flat for now (owner, 2026-11-18); fixtures/terrain/freiburg.json is not loaded.
    expect(city.terrain).toBeUndefined();
  },
  limit(120_000),
);

test('Freiburg passes its own gate at the showcase demand', () => {
  // Pinned so curation and the import do not drift: rebuild the project and re-pin on purpose.
  // openProject checks city.json against this manifest hash, so it pins the city.
  const { manifest } = JSON.parse(readFileSync(freiburgProject, 'utf8'));
  // TASK-201: re-pinned for the 2026-11-18 extract with building parts and the parts in place of
  // TASK-198's Münster and St. Martin curation. The road network is the same, so the state hash
  // is TASK-198's.
  // TASK-207: re-pinned for its validation curation: three lots the polygon cut leaves without
  // access and two dead-end roads into the pedestrian Schwabentor removed; the ZOB's taxi rank
  // turns round.
  // TASK-214: rebuilt by the lead (connector positions, platform and junction-group ids move).
  // TASK-220: rebuilt for the tram track forms (only tram `form` and its provenance change).
  // TASK-232: rebuilt; 13 stop tracks behind `area:highway` platforms ballast to embedded (only
  // their `form` changes).
  expect(manifest.files['city.json']).toBe(
    // TASK-233: rebuilt; 12 roads are shared lanes (`sharedLane` inferred); the compiled network
    // and the state hash are unchanged.
    // TASK-226 (landed as TASK-234): rebuilt (TASK-219's rules: the Hauptbahnhof group loses
    // the median crossover's nodes and the slip-road diverge; the crossover reads no arrows).
    // TASK-238: rebuilt; Bismarckallee's halves r:1251/r:2215 are one carriageway (TASK-231's D5).
    // TASK-239 (landed as TASK-248): rebuilt; 9 crossing links from marked crossings mapped only
    // as nodes, with the last ids (the tram timetable stays 90e3ff6f).
    // TASK-256: rebuilt; 7 short ballast sections between a street track and another bed are
    // embedded (Rotteckring rt:12944 among them; only their `form` changes).
    // TASK-255: rebuilt; 18 signals mapped at their stop positions join their junctions' groups
    // (groups 39 to 46) and are marked `stopPosition` (`stopPositionCrossing` on a crossing).
    // TASK-257: rebuilt; crossing walk links carry their OSM `marking` (none 37, lines 124, zebra
    // 40); nothing else changes.
    // TASK-270: rebuilt; the B 31 link out at Lessingstraße has no connector (no public road
    // reaches it), Lessingstraße's way in joins Schnewlinstraße's gateway, and the later ids
    // move down by 2.
    // TASK-264: rebuilt; 40 roads from ways tagged placement=transition are marked
    // `placementTransition`; r:1175's widened surface moves two car-park exits on it by 0.05 mm.
    // TASK-269: rebuilt; the mini-roundabout n:347 (7099586035, Wilhelmstraße and Faulerstraße)
    // gives way on its four entries (`miniRoundabout`); nothing else changes.
    // TASK-274: rebuilt; two `elevator` points appended to the context (display only).
    // TASK-275: rebuilt; walk links carry their OSM `covered` (207) and `handrail` (263); nothing
    // else changes.
    // TASK-273: rebuilt; the extract's one city wall (way 1052938724 at Augustinerplatz, fetched
    // as a member of the square's area relation) is a context line; nothing else changes.
    // TASK-281: rebuilt; the importer leaves out every lot no car reaches (TASK-207's three, no
    // longer curated, and 6 more) with the aisles only they own (22 roads); one driveway fewer, so
    // the later ids move down by 1.
    // TASK-277: rebuilt; the Hauptbahnhof's four platforms mapped with only a `ref` ("1", "2;3",
    // "4;5", "6;7") take their stop area's name; nothing else changes.
    // TASK-271: rebuilt; building passages and covered ways read at grade by the importer, not
    // by curation: the same roads and walk links, with 3 road nodes and 21 walk nodes where a
    // passage meets a tagged layer -1 way at grade (the importer's portal rule).
    // TASK-290: nine mapped entrances link five garages, and Bahnhofsgarage keeps its old entry.
    // TASK-294: rebuilt; three places and their garages keep their driveways in pockets behind
    // destination streets (the place repair no longer moves them out).
    // TASK-351: rebuilt; the Schwabentorring's part, fed by a map entry and drained by an exit, is
    // circulation, so three car parks on it (pk:2627, pk:2647, pk:2831) leave by their own streets.
    // TASK-372: the country field, with the same crossing rule.
    // TASK-385: rebuilt with tagged road widths and placement, with a centred B 31 ramp join.
    // TASK-387: preserve lane indices into a straight inner link carrying several exit directions.
    // TASK-431: rebuilt; pk:2719's entry moves from r:1939 to r:1764 (its fork's lane is laid out shorter).
    // TASK-451, TASK-453: rebuilt with the bus stops and the one line of seed 1; nothing else but
    // `nextId` changes, and the state hash stays.
    // TASK-454 phase 5: rebuilt with the rail lines (route 1 over rt:12460 at the Hauptbahnhof); only
    // `transit` and `nextId` change, and the state hash stays (the station has no entrance, so no rider).
    // TASK-488: rebuilt; context water only (`sub` from `water=*` and the waterway class, 13 tunnelled
    // streams out); with those masked the city is as before, and the state hash stays.
    // TASK-440 phase 2: rebuilt with the gain tapers; p:2439's entry on r:2156 moves 2 cm (the gaining
    // roads' geometry), no id shifts.
    // TASK-447 rule 4: rebuilt; the garages pk:2643, pk:2677 and pk:2679, whose only ways in and out
    // were motorway ramps, lose those connectors.
    // TASK-447 merged on main 76de5daa (TASK-488 water): rebuilt with the parking rules on top.
    // TASK-432 merged on main d11b465b: rebuilt; lot aisles and their mapped portals as the lot junction
    // rules leave them (no id moves; nextId unchanged).
    // TASK-497: rebuilt; roads gain `sideRoomM`, the room beside them free of buildings; nothing else moves.
    // TASK-509: rebuilt; 41 waterway lines keep their `boat` tag (navigation clearance), context only.
    // Land cover (2026-12-12): rebuilt; context only: land cover kinds in `sub` and three tagged inner
    // ways of multipolygons as areas of their own (a building, grass, a construction site).
    // Map objects (query 17): rebuilt; context only: one mast as a structure point.
    // TASK-593: rebuilt; context only: every feature and building part carries its `ref`. With the
    // refs stripped the city equals the one before.
    '278cfa5aceb3c635418390cc4d1278d113fed9257836043481b81e54a6091a31',
  );
  // TASK-204 re-pinned (group chains follow the route's planned movements; changes off the
  // planned lane prepare for a later turn).
  // TASK-202: the Rotteckring and Schwabentorschleife trams and the crossing stop-line fix.
  // TASK-207: its validation curation (above).
  // TASK-213: 16 corners rounded (n:44's far-cut curb, gore fillets); the walk network follows
  // the curbs, so walkers and the cars meeting them move; no lane's stop position moves.
  // Re-pinned by the lead on top of TASK-207's curation.
  // TASK-214: lanes through splits and merges (1,467 to 1,463 completed, 75 to 89 s).
  // Rebuilt project and the retimed trams (lead, at the merge): 1,462 completed, 76 s.
  // TASK-222: in a mutual wait at a crossing, an actuated green is kept for the held car while
  // the joined controller changes to its phase (1,462 completed, 76.2 to 75.7 s).
  // TASK-228: a tram waits at its origin for a delayed run of another line only when it would
  // meet it in time, so all 240 runs due by 10:00 enter (184 before), and their crossings close
  // more often (1,462 to 1,460 completed, 75.7 to 80.3 s).
  // TASK-221 (landed as TASK-235): lane transitions carried through plain nodes (1,460 to 1,459
  // completed, 80.3 to 82.0 s).
  // TASK-226 (landed as TASK-234): the Hauptbahnhof's stop line at the junction (TASK-219's
  // group membership), the gore fillet at n:473, and the carriageway's arrows read at the
  // junction past the median crossover n:1147, not at it (80.3 to 80.6 s alone; with TASK-235
  // 1,461 completed, 77.8 s).
  // TASK-238: Bismarckallee's halves pulled to one carriageway (1,461 completed, 77.8 to 77.9 s).
  // TASK-247: a car behind a head waiting for another phase does not extend an actuated green
  // (Bismarckallee's shared lane at n:1132; 1,461 to 1,464 completed, 77.9 to 68.1 s).
  // TASK-239 (landed as TASK-248): walkers cross at the 9 zebras and signals mapped only as nodes
  // (1,464 completed, 68.1 to 70.4 s).
  // TASK-249 (TASK-245's v1): an actuated green resting with walk green serves a waiting walker (a
  // rounding error held it), and signal crossings no phase serves are crossed in a gap (1,464 to
  // 1,523 completed, 68.1 to 68.2 s).
  // With TASK-248 (lead, at the merge): 1,522 completed, 66.1 s.
  // TASK-255: stop lines at the signals mapped before their junctions (TASK-218's D4), whose
  // groups now include them (1,522 to 1,518 completed, 66.1 to 65.8 s).
  // TASK-270: Lessingstraße's way in shares Schnewlinstraße's gateway and the dead B 31 link out
  // has no connector (1,518 to 1,530 completed, 65.8 to 62.6 s).
  // TASK-269: the mini-roundabout n:347: no arm or turn above another, and cars arriving together
  // give way to the left (1,518 completed, 65.8 to 65.3 s).
  // Lead merge: TASK-270 and 269 together, 1,530 completed, 61.4 s.
  // TASK-281: the lots no car reaches are left out, and the later ids move down by 1 (1,530 to
  // 1,531 completed, 62.6 to 60.1 s).
  // Lead merge: TASK-273, 276, 278, 281, 282 on main, 1,533 completed, 60.5 s.
  // TASK-271: passages read at grade by the importer; 3 road nodes and 21 walk nodes at the
  // portals to tagged layer -1 ways come up with them (1,518 completed, 65.8 to 66.7 s).
  // Lead merge: TASK-277 and 271 on main, 1,532 completed, 59.8 s.
  // TASK-290: nine mapped garage entrances move the morning to 1,533 completed and 62.7 s delay.
  // TASK-294: pockets behind destination streets are served from them (1,533 to 1,531
  // completed, 62.7 to 62.8 s).
  // TASK-348: the four signalised crossings outside junction groups laid out as plain nodes
  // (1,531 to 1,533 completed, 62.8 to 61.3 s).
  // TASK-351: three car parks on the Schwabentorring leave by their own streets (1,528 completed,
  // 62.3 s).
  // TASK-348 + TASK-351: both on main (1,533 to 1,528 completed, 61.3 to 62.5 s).
  // TASK-265: the bands and walker spans at n:211 and n:254 move inside the curb clearance
  // onto the mapped nodes (1,528 to 1,526 completed, 62.5 to 62.2 s).
  // TASK-279: unmarked walkers wait for a gap. TASK-362's shared stop-line hold is in place,
  // and the morning completes 1,527 trips without gridlock.
  // TASK-381: set-back unmarked exits release their queue reserve (1,528 trips, 59.6 s).
  // TASK-385: re-pinned with tagged widths and placement on top of TASK-381.
  // TASK-386: trunk crossings and straight bands (1,529 to 1,530 completed, 60.6 to 59.2 s).
  // TASK-397: the mini-roundabout n:347's movements go round its island (1,530 to 1,528
  // completed, 59.2 to 60.3 s).
  // TASK-431: four roads' forks and pk:2719's entry (1,528 to 1,527 completed, 60.3 to 60.4 s).
  // TASK-443: A/B on by default.
  // TASK-444: a tail in the mouth of a fork.
  // TASK-460: the way ahead past a short lane (1,528 to 1,527 completed, 60.8 to 60.3 s).
  // TASK-471: r:818#0's stop line at n:413 moves back 0.7 m, clear of the other road's lane.
  // TASK-437 phase 3: three mapped transitions (r:775 at n:652, r:818 at n:413, r:877 at n:131)
  // run on from the lanes they continue; the cuts at those nodes move (1,528 completed).
  // TASK-440 phase 2: lane gains taper on the road before (`gainWidenings`; r:2171 into r:1548 and
  // 11 more gains in Freiburg; r:1906's gain at n:1367 is left, where its lanes' move would run up to
  // the plain node behind it), on the archive rebuilt with them (p:2439's entry moves 2 cm).
  // TASK-437 phase 4: no side-by-side block at n:390 (r:396/r:718) and n:403 (r:405/r:460), whose
  // eases turned the lanes past 30 degrees; the branches keep their own lines. Merged on TASK-440
  // phase 2's tapers, the two together give this hash.
  // TASK-447 C: conflicts also where two bodies meet (centre lines within 1.8 m); 1,528 completed.
  // TASK-471 merged on main 4fa981f3 (TASK-437 phase 4, TASK-440 phase 2) with York 45 (a band
  // squared to its lanes where they cross it): 1,528 completed.
  // TASK-447 rule 4: three garages no longer open onto motorway ramps (1,528 completed, 60.3 to
  // 59.8 s).
  // TASK-447 rule H: bays that reached a lane move clear of it (1,528 completed, 59.8 s).
  // TASK-447 rule G: manoeuvres that clear the neighbouring bays (1,528 completed, 59.8 to 59.6 s).
  // TASK-447 rule H: a mapped area's bays move only within it (ten bays move less; 1,528
  // completed, 59.6 s).
  // TASK-447 merged on main 76de5daa: the parking rules on main's archive (1,528 completed, 61.0 to 60.9 s).
  // TASK-432 merged on main d11b465b: bays up to a lot's own junction corners, clear of its circulation
  // (Freiburg 177 bays, 167 on main; 1,528 to 1,529 completed, 60.9 to 60.7 s).
  // TASK-497: r:2156 no longer widens over the building at n:1691 (its gain into r:1692 parts on
  // r:1692 again); 1,529 completed, 60.7 s.
  // TASK-503: lot bays a turning van sweeps left out (175 bays), bay manoeuvres planned around the
  // bays beside them, vans in bays with room (1,529 to 1,528 completed, 60.7 to 62.9 s).
  // TASK-503 merged with TASK-497: both changes together.
  // TASK-502 merged with TASK-497 and TASK-503: lanes of one road part or fold (20 Freiburg nodes) on 497's side room and 503's bays.
  // TASK-540: same-step grants, held walk calls at actuated crossings, group entry claims, red past
  // the line, grants only behind a car that may go on, improved IDM's free-road term (1,528 to
  // 1,535 completed, 61.9 to 35.9 s).
  expect(morning.stateHash).toBe(3348548679);
  expect(morning.failedByReason.gridlocked).toBe(0);
  expect(morning.stalledHeads).toBe(0);
  expect(morning.failedByReason.no_route).toBe(0);
  // Every failure is a counted parking failure, under 2% of local arrivals.
  expect(morning.failed).toBe(morning.failedByReason.no_parking);
  expect(morning.failedByReason.no_parking).toBeLessThan(0.02 * morning.localArrivals);
  expect(worstVisit.addedS, worstVisit.road).toBeLessThan(900);
});
