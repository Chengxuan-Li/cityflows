import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
  archiveOf,
  heldOutOfPanel,
  openBundled,
  projectFile,
  readArchive,
  realPlaceBuilds,
  regionWindowBuilds,
} from '../../bench/bundled-cities';
import { probeMorning } from '../../bench/import-probe';
import { compile } from '../../src/network';
import type { Manifest } from '../../src/project/manifest';
import { bundledRegionFocus, bundledRegionWindows, windowFor } from '../../src/project/windows';
import { realPlaces } from '../../src/ui/bundled-projects';
import { limit } from '../timeouts';

// TASK-258: the real places of the New city panel, as bundled (fixtures/projects/<id>.cityflows.json).

// TASK-523: a sharded place's manifest also lists its tiles' hashes.
const manifest = (json: string) => {
  const { files, shards } = (JSON.parse(json) as { manifest: Manifest }).manifest;
  return { files, shards };
};

test('the panel lists every bundled real place not held out of it, and each has a build', () => {
  expect(realPlaces.map((place) => place.id).sort()).toEqual(
    Object.keys(realPlaceBuilds)
      .filter((id) => !(id in heldOutOfPanel))
      .sort(),
  );
});

// TASK-348: Heathrow's archive rebuilt on its layout (signalised crossings between nodes laid out
// as plain nodes in its landside roads).
// TASK-351: rebuilt. A public part a map entry feeds and an exit drains is circulation: London
// City's car parks leave by their own entrances, Zurich's entrances stay by their buildings,
// Heathrow's pk:11441 gains exits on r:11590. No new place entrance on a lot's aisle: Heathrow's
// places and garages on r:12293 and r:11893 leave by streets.
// TASK-364: Zurich rebuilt with two one-way to two-way seams laid out as continuations.
// TASK-372: every real archive has a country, including the pinned Boston layout.
// TASK-386: London City, Zurich and Heathrow rebuilt (trunk crossings and straight bands move
// street strips).
// TASK-387: rebuild for geometry-checked parking-aisle turns and the inner-road lane map.
// TASK-388: rebuild for the turn-arrow classification at shallow forks.
// TASK-391: rebuild inferred building demand. Boston keeps its pinned airside.
// TASK-392: Zurich's inferred building entrances stay off motorways and motorway links.
// TASK-399: Zurich keeps one of the two overlapping REGA helipad outlines.
// TASK-431: Zurich and Heathrow rebuilt (connectors on lanes laid out shorter). Airport sections unchanged.
// TASK-432: London City (pk:3206) and Heathrow (pk:11501, pk:11502) keep car parks the import dropped.
// TASK-451, TASK-453: all ten rebuilt with their bus stops and the bus lines of seed 1. Nothing else
// in them differs (T451-stops.city.test.ts), and no run serves the lines.
// TASK-453 phase 3: Heathrow without its line over private airside roads, Boston with lines for two
// more hubs; but for lines, nextId and the hash of city.json the archives are as they were.
// TASK-454 phase 5: all ten rebuilt with their rail lines, the same but for `transit`, nextId and the
// hash of city.json (TASK-449's bent forks move nothing an archive holds).
// TASK-488: all ten rebuilt (water `sub`, waterway `sub`, tunnelled waterways out, the sea, piers and
// beaches); with context water, waterway, pier and beach features masked, each city.json equals
// the one before, so only these four byte pins move.
// TASK-437 phase 4: Zurich and Heathrow rebuilt (no side-by-side block whose ease turns lanes past 30
// degrees moves the lanes connectors and roadside strips are placed on: Zurich c:6604 on r:3915, Heathrow
// p:10691's connector and pk:29161, pk:29164, pk:29226, bays unchanged). Airport sections unchanged.
// TASK-447 rule 4: car parks' ways in and out leave motorways, trunks, ramps, tunnels and bridges (Boston,
// Zurich, London City, Freiburg, Lübeck, Sindelfingen, York); their airport sections are unchanged.
test.for([
  // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
  // TASK-447 merged on main 76de5daa (TASK-488 water): rebuilt with the parking rules (4, H, G, F) on top.
  // TASK-432 merged on main d11b465b: the four airports rebuilt with the lot junction rules (late joins,
  // exits at them); airside ids unchanged.
  // TASK-497: rebuilt; roads gain `sideRoomM`, the room beside them free of buildings; nothing else moves.
  // TASK-503: rebuilt; lot capacities follow the bays left out where a turning van sweeps them.
  // Land cover (2026-12-12): rebuilt; context only (land cover kinds and refinements, a context
  // multipolygon's tagged inner ways as features of their own); city, places and ids unchanged.
  ['london-city-airport', '4b436e98994fef109827514055dcb1757af2861495ac0edea37880f6b502d803'],
  // TASK-449/439: rebuilt with the slip-lane placement (Zurich's motorway trunks, Boston r:2840,
  // r:4300, Heathrow r:7529, r:9638) and the guessed widths fitted to the mapped spacing, every lane
  // 2.5 m or more (Zurich r:4129 to r:4132, Boston r:3907, r:3910, Heathrow's r:5070 to r:5079,
  // r:10086, r:10087, r:10406, r:10407).
  // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
  // TASK-447 rule H: two bays of pk:19949 on r:2571 that reached its lane are dropped, and the lot
  // pk:7260's way out, placed between bays, moves into their room (17.0 to 31.1 m).
  // TASK-447 merged on main 76de5daa (TASK-488 water): rebuilt with the parking rules (4, H, G, F) on top.
  // TASK-497: rebuilt; roads gain `sideRoomM`, the room beside them free of buildings; nothing else moves.
  // TASK-503: rebuilt; lot capacities follow the bays left out where a turning van sweeps them.
  // TASK-509: rebuilt; five waterway lines keep their `boat` tag (navigation clearance), nothing else.
  // Land cover (2026-12-12): rebuilt; context only (land cover kinds and refinements, a context
  // multipolygon's tagged inner ways as features of their own); city, places and ids unchanged.
  ['zurich-airport', 'c815c3e0e52bc590d4f1f2da66be545af52814dffe735c53561a9389277f5bb6'],
  // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
  // TASK-447 merged on main 76de5daa (TASK-488 water): rebuilt with the parking rules (4, H, G, F) on top.
  // TASK-497: rebuilt; roads gain `sideRoomM`, the room beside them free of buildings; nothing else moves.
  // TASK-503: rebuilt; lot capacities follow the bays left out where a turning van sweeps them.
  // Land cover (2026-12-12): rebuilt; context only (land cover kinds and refinements, a context
  // multipolygon's tagged inner ways as features of their own); city, places and ids unchanged.
  ['boston-logan', '0a944c2e7a8b1095aad2310492d9ae9ff5fbf32540ba477d030c2e355a95a2a3'],
  // TASK-440 phase 2: rebuilt with the gain tapers; pk:11453's entry road r:9814 now starts at full
  // width, so the lot holds 1 bay, not 2.
  // TASK-437 phase 4, on top: rebuilt on the merged code (Rule B moves p:10691's connector and the strips
  // pk:29161, pk:29164, pk:29226; bays unchanged).
  // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
  // TASK-498: rebuilt with the arm rules (the connectors of the gateway p:10636 on r:3792 and of
  // p:10691, and the Chester Road strips pk:29161, pk:29164 follow the moved lanes; bays unchanged).
  // TASK-497: rebuilt; roads gain `sideRoomM`, the room beside them free of buildings; nothing else moves.
  // TASK-503: rebuilt; lot capacities follow the bays left out where a turning van sweeps them.
  // Land cover (2026-12-12): rebuilt; context only (land cover kinds and refinements, a context
  // multipolygon's tagged inner ways as features of their own); city, places and ids unchanged.
  ['heathrow', '7afc6268189a2951adc34f6de899aefb78e017e136c86c9ee37d79cf08989572'],
] as const)('%s retains the reference archive bytes', ([id, sha256]) => {
  const archive = readFileSync(projectFile(id));
  expect(createHash('sha256').update(archive).digest('hex')).toBe(sha256);
});

// TASK-284: the driving side is the importer's inference from the location (TASK-268), not an
// option of the build: York, the first left-hand place, drives on the left with UK markings.
test.for([
  ['luebeck', 'right', 'de', 'de'],
  ['york', 'left', 'uk', 'gb'],
] as const)('%s drives on the %s, inferred', async ([id, side, theme, country]) => {
  const { city } = await openBundled(id);
  expect([city.drivingSide, city.markingTheme, city.country]).toEqual([side, theme, country]);
});

// The staleness test: a bundled archive must be what its builder makes of the committed extract
// today, so an importer, demand or schema change cannot leave a bundled city stale unnoticed.
// Freiburg's own test compares its whole archive byte for byte (freiburg.city.test.ts). The
// imports come from the import cache tests/warm-cache.ts fills, so each check costs 3 to 4 s;
// after an importer change it imports afresh (4 to 12 s). On failure, rebuild with
//   node --experimental-strip-types --import ./bench/register.ts bench/bundled-cities.ts
test.for(Object.keys(realPlaceBuilds).filter((id) => id !== 'freiburg'))(
  '%s: the bundled archive is a fresh build of its extract',
  // Heathrow's fresh build takes 10 to 26 s here and over 120 s on a CI runner (Full 45064837109).
  { timeout: limit(600_000) },
  async (id) => {
    const archive = (await readArchive(id)).core;
    expect(
      manifest((await archiveOf(id, await realPlaceBuilds[id]!())).core),
      `${projectFile(id)} is stale: run bench/bundled-cities.ts`,
    ).toEqual(manifest(archive));
  },
);

// TASK-523 (plan Task 5a): the windows the app opens of Lübeck and surroundings are built as the
// region is, over their own boxes. Two are checked here (the one the region opens on, at the
// Altstadt, and a corner); the others come from the same build. Rebuild all with
//   node --experimental-strip-types --import ./bench/register.ts bench/bundled-cities.ts luebeck-region-windows
test.for([
  windowFor(bundledRegionWindows['luebeck-region']!, bundledRegionFocus['luebeck-region']!)!.id,
  'luebeck-region-w0-0',
])(
  '%s: the bundled window is a fresh build of its extract',
  { timeout: limit(600_000) },
  async (id) => {
    const archive = (await readArchive(id)).core;
    expect(
      manifest((await archiveOf(id, await regionWindowBuilds[id]!())).core),
      `${id} is stale: run bench/bundled-cities.ts luebeck-region-windows`,
    ).toEqual(manifest(archive));
  },
);

// A window with no drivable road (woods, fields) is not built; all but a few are.
test('the windows of the region are committed', () => {
  const windows = bundledRegionWindows['luebeck-region']!;
  const committed = windows.filter(({ id }) =>
    existsSync(`fixtures/projects/${id}/core.cityflows.json.gz`),
  );
  expect(committed.length).toBeGreaterThanOrEqual(windows.length - 4);
});

// The showcase gate (TASK-258), as Freiburg's: the morning at the showcase demand (0.15 persons
// per resident, mode choice on, the bundled population), 07:00 to 10:00. A place that fails it
// leaves the panel; it is not curated (owner, 2026-11-20). The state hash is reported, not pinned:
// Munich's and Sindelfingen's own traffic tests pin theirs. A place held out of the panel for its
// gate (`heldOutOfPanel`) is expected to fail, so the fix that lets it pass shows. TASK-286: York passes
// since its Layerthorpe gateway leaves on a lane the router can leave, and it joins the panel.
// TASK-351: Zurich Airport passes since a public part a map entry feeds and an exit drains is
// circulation (Kloten and the airport landside meet only on airport roads), and joins the panel.
// TASK-354: Heathrow joined the panel on the owner's word (2026-11-25) without this gate; its landside
// morning is to be measured and improved in parallel.
// TASK-391: Boston drains after the building demand repair and joins the panel.
// TASK-523: Lübeck and surroundings joined the panel at its coarse build (people in the Altstadt
// only), which passed. At full detail (125,768 persons over the whole square) every person's
// morning, all simulated in detail, outlasts the gate's 15 min (still running after 40, 2026-12-11);
// it is skipped until the simulation by level of detail (plan Task 8) and checked again then.
describe.for([
  'munich',
  'sindelfingen',
  'philadelphia',
  'luebeck',
  'york',
  'london-city-airport',
  'zurich-airport',
  'boston-logan',
  'luebeck-region',
])('%s at the showcase demand', (id) => {
  (id in heldOutOfPanel ? test.fails : id === 'luebeck-region' ? test.skip : test)(
    'drains: at most 3 gridlocked, no stalled head, no unroutable trip, no visit adds 1,800 s',
    async () => {
      const project = await openBundled(id);
      const { city } = project;
      const result = compile(city);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
      const { compiled } = result;
      // The most wait any single visit to one road added (TASK-154's drain criterion, generalised
      // to every road as TASK-197 measured it), sampled every simulated second, and where.
      const worstVisit = { addedS: 0, road: '' };
      const visits = new Map<number, { road: number; waitS: number }>();
      let tick = 0;
      const morning = probeMorning(city, compiled, 0.15, {
        observe(engine) {
          if (++tick % 10) return;
          const snapshot = engine.snapshot();
          const active = new Set(snapshot.id);
          for (const vehicle of visits.keys()) if (!active.has(vehicle)) visits.delete(vehicle);
          for (const [i, vehicle] of snapshot.id.entries()) {
            const segment = snapshot.lane[i]!;
            if (segment === -2147483648) {
              visits.delete(vehicle);
              continue;
            }
            const lane = segment < 0 ? compiled.movements[-segment - 1]!.fromLane : segment;
            const road = compiled.lanes[lane]!.road;
            const visit = visits.get(vehicle);
            const waitS = engine.inspect(vehicle)!.waitingS;
            if (visit?.road !== road) visits.set(vehicle, { road, waitS });
            else if (waitS - visit.waitS > worstVisit.addedS)
              Object.assign(worstVisit, {
                addedS: waitS - visit.waitS,
                road: compiled.roads[road]!.id,
              });
          }
        },
      });
      console.info(`${city.name} morning at 0.15, mode choice on`, {
        persons: morning.persons,
        completed: morning.completed,
        failed: morning.failed,
        failedByReason: morning.failedByReason,
        stalledHeads: morning.stalledHeads,
        localArrivals: morning.localArrivals,
        meanDelayS: morning.meanDelayS,
        worstVisit,
        stateHash: morning.stateHash,
      });
      // The archive's population is the one the morning generated from the same demand.
      expect(project.population).toHaveLength(morning.persons);
      // At most 3 gridlocked trips and 1,800 s a visit (owner, 2026-11-30).
      expect(morning.failedByReason.gridlocked).toBeLessThanOrEqual(3);
      expect(morning.stalledHeads).toBe(0);
      expect(morning.failedByReason.no_route).toBe(0);
      // Every other failure is a counted parking failure, under 2% of local arrivals.
      expect(morning.failed - morning.failedByReason.gridlocked).toBe(
        morning.failedByReason.no_parking,
      );
      expect(morning.failedByReason.no_parking).toBeLessThan(0.02 * morning.localArrivals);
      expect(worstVisit.addedS, worstVisit.road).toBeLessThan(1800);
    },
    // Zurich's morning takes about 22 min on a CI runner (Full 45833844542), the others under 15.
    limit(id === 'zurich-airport' ? 1_800_000 : 900_000),
  );
});
