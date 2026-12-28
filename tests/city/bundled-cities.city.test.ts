import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
  archiveOf,
  hasRegionData,
  heldOutOfPanel,
  localPlace,
  openBundled,
  projectFile,
  readArchive,
  realPlaceBuilds,
  regionWindowBuilds,
} from '../../bench/bundled-cities';
import type { Manifest } from '../../src/project/manifest';
import { bundledRegionFocus, bundledRegionWindows, windowFor } from '../../src/project/windows';
import { previewPlaces, realPlaces } from '../../src/ui/bundled-projects';
import { expectShowcaseGate, showcaseMorning } from '../showcase-gate';
import { limit } from '../timeouts';

// TASK-258: the real places of the New city panel, as bundled (fixtures/projects/<id>.cityflows.json).

// TASK-523: a sharded place's manifest also lists its tiles' hashes.
const manifest = (json: string) => {
  const { files, shards } = (JSON.parse(json) as { manifest: Manifest }).manifest;
  return { files, shards };
};

test('the panel lists every bundled real place not held out of it, and each has a build', () => {
  // TASK-523: the preview build's panel lists the Lübeck region after the real places, where its
  // local fixtures are present.
  expect([...realPlaces, ...previewPlaces].map((place) => place.id).sort()).toEqual(
    Object.keys(realPlaceBuilds)
      .filter((id) => !(id in heldOutOfPanel) && localPlace(id))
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
  ['london-city-airport', '0bd32759eaba5898943b56ee411b7ea9ff0909852f217ba31c93edaf3b5fb404'],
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
  // TASK-579: rebuilt; the noses of nose-in stands may come near the terminal: 13 E and T gates
  // and their lead-ins larger, nothing else.
  // TASK-706: rebuilt on the merge of the basis (TASK-593's refs) and Frankfurt's stand rules.
  ['zurich-airport', '7f0576381730ef103e8f0e7ad64dbd9f346dc44478681dc7ba694bb80842fa5e'],
  // Merge with main 4fa981f3, York 45 (bands squared to their lanes) and the rebuilt archives (strip ends at moved bands).
  // TASK-447 merged on main 76de5daa (TASK-488 water): rebuilt with the parking rules (4, H, G, F) on top.
  // TASK-497: rebuilt; roads gain `sideRoomM`, the room beside them free of buildings; nothing else moves.
  // TASK-503: rebuilt; lot capacities follow the bays left out where a turning van sweeps them.
  // Land cover (2026-12-12): rebuilt; context only (land cover kinds and refinements, a context
  // multipolygon's tagged inner ways as features of their own); city, places and ids unchanged.
  ['boston-logan', 'dd6581ae0d3e2f66d429ef771c0eae7ee53ae80fd3e9f1329b0339c9d6582ef9'],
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
  // TASK-579: rebuilt; a MARS stand's positions (refs of one base, as 544 and 544R) no longer limit
  // each other's code, and nose-in stands' noses may come near the terminal: stands and their
  // lead-ins larger, nothing else.
  // TASK-706: rebuilt on the merge of the basis (TASK-593's refs) and Frankfurt's stand rules.
  ['heathrow', 'af9999b57bc4f0c95f51ae32ed347912feeaf5833db46303373bf640d1309e14'],
  // Map objects (query 17): the four airports rebuilt; context only (tanks, silos, towers' plain
  // walls, a lock gate, a substation yard); city, places and ids unchanged.
  // TASK-593: the four airports rebuilt; context only (every feature and building part carries its
  // `ref`; Boston's three sea areas, closed from coastline ways, have none); with the refs stripped
  // each city equals the one before.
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
test.for(Object.keys(realPlaceBuilds).filter((id) => id !== 'freiburg' && localPlace(id)))(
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
test.for(
  [
    windowFor(bundledRegionWindows['luebeck-region']!, bundledRegionFocus['luebeck-region']!)!.id,
    'luebeck-region-w0-0',
  ].filter(localPlace),
)(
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
test.skipIf(!hasRegionData)('the windows of the region are committed', () => {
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
// only), which passed. At full detail its gate runs as the app opens it (`asOpened`): the walk
// graph on the opening detail, the place's own scenario and its archived population (45,238
// persons, 0.054 a counted resident since 2026-12-12), not the 0.15 a resident the other places
// take, which for the whole square made 125,768 persons, 2.8 times what anyone sees, and a gate the
// place could not pass by construction (lead, 2026-12-14). Its 07:00 to 10:00 took 45.9 min on the
// development machine, past the city tier's 15, and the far field (meso, plan Task 8) failed its
// accuracy against micro. So its gate is split (docs/findings/2026-12-13-sim-speed): here a fast
// tier, 07:00 to `REGION_FAST_UNTIL_S`, the latest quarter hour that ran in at most 8 min on the
// development machine (CI's four cores are slower): 07:15 at 2.8 min, 07:30 at 4.6, 07:45 at 7.8
// and 08:00 at 12.9 (opening and compiling 1.0 of them; the observer reads `waitingS`, about 0.5 %
// of it). It keeps the same seven assertions (the worst visit is a weak one in that window) and
// adds that trains run (the first aircraft movement, an arrival at 08:01, falls after the window,
// so the aircraft check is the long tier's; no bus: the gate runs no road buses, so its transit has
// no bus lines). The whole morning, with the drain the assertions judge at 10:00, runs in the
// nightly Full run on its own (test:traffic:region, tests/traffic/luebeck-region-showcase.test.ts).
const REGION_FAST_UNTIL_S = 7.75 * 3600;
describe.for(
  [
    'munich',
    'sindelfingen',
    'philadelphia',
    'luebeck',
    'york',
    'london-city-airport',
    'zurich-airport',
    'boston-logan',
    'luebeck-region',
  ].filter(localPlace),
)('%s at the showcase demand', (id) => {
  const region = id === 'luebeck-region';
  (id in heldOutOfPanel ? test.fails : test)(
    region
      ? 'to the fast window: at most 3 gridlocked, no stalled head, no unroutable trip, trains run'
      : 'drains: at most 3 gridlocked, no stalled head, no unroutable trip, no visit adds 1,800 s',
    async () => {
      const gate = await showcaseMorning(
        id,
        region ? { untilS: REGION_FAST_UNTIL_S, asOpened: true } : {},
      );
      expectShowcaseGate(gate);
      if (region) expect(gate.trainRuns).toBeGreaterThan(0);
    },
    // Zurich's morning takes about 22 min on a CI runner (Full 45833844542), the others under 15.
    limit(id === 'zurich-airport' ? 1_800_000 : 900_000),
  );
});
