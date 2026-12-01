# TASK-461 — Street plan generator written as OSM XML (GC-1)

Status: draft contract 2026-12-01, waits for the owner. Size L. Needs nothing. Requirements: TASK-425 (approved).

## Finding (read from code at `f3f65573`; numbers marked P from an uncommitted probe, see Measured)

- **Today's synthetic cities are built past the importer.** `src/fixtures/town.ts` is one fixed 18 by 18 grid; the
  seed changes only the residential populations (`build-city.ts:99`). `geo` is null, every street is straight, places
  are points, there is no block, building, parking, walk way, water, bridge, roundabout or name on a street.
  `grid5x5.ts` is the same with 25 nodes. Nothing in them can be widened into a city.
- **The importer takes text.** `importOsm(xml, options)` (`src/importers/osm/index.ts:79`); `parse.ts` wants unique
  integer ids and sorts by id, so ids, not the order in the file, decide everything after. No DOCTYPE.
- **Tags the generator must write, or the importer guesses** (`roads.ts:390-500`): `highway`; `lanes` with
  `lanes:forward` and `lanes:backward` (an even `lanes` alone still counts as inferred: P, all 992 roads in
  `osm_inferred_lanes`); `maxspeed`; `oneway`; `turn:lanes:forward` and `:backward` on two-way streets (plain
  `turn:lanes` there is an unsupported-tag warning); `bridge=yes` and `layer=1`; `sidewalk`; `name`. Roundabouts:
  one-way ring with `junction=roundabout`, entries yield by rule (`controls.ts:221`). Signals:
  `highway=traffic_signals` on the junction node (elsewhere it moves at most 60 m, `controls.ts:92`); programs are
  derived (`controls.ts:172`). Marked crossings: `highway=crossing` nodes; without one an imported road gets no zebra
  (`network/crossings.ts:407`). Turn bans: restriction relations with one via node (`turns.ts:68`).
- **Shapes to avoid.** Links of at most 30 m and 1.5 road widths become junction groups (`split.ts:12-15`). A road is
  `road_too_short` when its two setbacks (cap 10 m) leave under 5 m (`lanes.ts:582`). Curves are smoothed only 30 m or
  more from a node (`smooth.ts:22`). Under 30 m, degree-two nodes are merged away (`split.ts:568`).
- **Map edge.** Only a road cut by the bounds gets a gateway (`places.ts:212`), so streets that should be entries must
  run past `<bounds>`. Through a bbox every cut street is an entry, a residential one with 40 people (`places.ts:23`);
  a polygon import removes minor cut streets (`clip.ts:321`).
- **Place on Earth.** Country, marking theme and driving side come from the centre of the bounds (`country.ts`,
  `schema/marking-theme.ts`, `index.ts:166-175`). `addr:country` sets the theme only, not `country`. At 54.5 N 6.5 E
  (North Sea) the importer says `de`, right (P). The 2D and 3D background map and terrain would fetch that real place
  (`render/scene.ts:896`, `importers/terrain.ts`).
- **It would be labelled OpenStreetMap.** Attribution and ODbL are fixed (`project.ts:65`, `project/manifest.ts:43`),
  the name is "OpenStreetMap import" (`index.ts:171`), and `GeoSource.kind` has only `osm` and `file`
  (`schema/city.ts:248`). Changing `provenance.source` of roads to `generated` is **not** free: crossings, walk and
  parking read it (`crossings.ts:407`, `walk.ts:225`, `parking.ts:181`).
- **Same seed, same city.** The text is easy: integer units of 1e-7 degrees (about 1 cm), integer ids, no `sin`/`log`.
  The `City` is not: the importer projects with `log` and `tan` (`geo/projection.ts:26`) and headings use `atan2`; 289
  lines in `geo`, `network` and `importers/osm` use such functions, which engines may compute differently (direction
  document). On a perfect grid this matters most: a block centre is equally far from four streets, and the first
  strict minimum wins (`places.ts:450`), so one last digit moves an entrance to another street. Node gave the same
  hash twice (P).
- **Size is time, not 50 km².** The limit is in `project.ts:53`. P: 240 roads 2.0 s, 992 roads 10 to 13 s, 3,784 roads
  63 s to import; compile 0.6, 2.3 and 12.6 s; population 0.3, 1.4 and 14 s. Import runs the full `compile` about ten
  times (`index.ts:431-470`, `strips.ts:256`, `lots.ts`, `parking.ts:278-305`). At 100 m blocks 1,000 roads are about
  2.3 km² and 4,000 about 9 km². Munich has 412 roads a km², Freiburg 628. So TASK-425's "5 to 15 km²" and "1,000
  roads under 15 s" are different cities: 5 km² is 2,000 to 3,000 roads.

**Measured (P).** One scratch script, shared machine, Node 24, one run each: rectangular grid, arterials every fourth
line with signals, one building a block. Diagnostics at all sizes: no error, no `road_too_short`, no disconnected
lane. One morning (992 roads, 12 m jitter, 0.15, seed 1): 2,815 trips done, none failed, 45 s mean delay.

## Goal

`generateStreets(options)` gives OSM XML, byte for byte the same for the same options and seed, that `importOsm` reads
without an error: grid, radial and organic plans, river with bridges, in sizes up to the ladder's limit.

## Scope

In: `src/citygen/` (new: options, random skeleton, XML writer, no import from `network` or `importers`),
`eslint.config.js` and `AGENTS.md` (the module in the layer table and the deterministic rule), `GeoSource.kind`
`generated` with the generator's options and version (`src/schema/city.ts`, `city.schema.ts`), `project/manifest.ts`
(no ODbL), `importers/osm/project.ts` and `index.ts` only for an import option that names the source,
`render/scene.ts` and `render3d` basemap (no tiles for `generated`), `bench/gc-probe.ts` (new), `docs/architecture.md`
4 and 13, tests. Out: every importer rule (a shape the importer draws badly is not generated, and is reported),
`src/network/`, `src/fixtures/` (town and grid stay), buildings (462), transit (463), the dialog (464), airports
(466).

## Phases

1. **Writer and a label.** Integer-coordinate XML writer, ids, names list, the `generated` source, one rectangular
   plan with arterials and gateways. *Deliverable:* a 200-road city, opened and drawn. *Gate:* same bytes in Node and
   Chromium; no error; attribution reads "Generated city"; the ten archives and hashes unchanged.
2. **Organic grid** (first pattern): bent arterials, collectors, local blocks, T and four-arm junctions, one-ways in
   pairs, signals at arterials with turn lanes, stop and yield signs, a roundabout. Hard limits: edge at least 45 m,
   arm angle at least 60 degrees (both checked against the audit, then set). *Gate:* 20 seeds at 200 roads import with
   no error, no `road_too_short`, one component; the audit's lane and junction measures against the worst German city.
3. **Radial, and water.** Ring and spokes; a river polygon, bridges as `layer=1` ways that meet the ground at their
   ends, no street in the water. Underpasses and rail bridges only as GC-3 needs them. *Gate:* as phase 2 for each
   pattern; every bridge's approach length and slope reported (the rule in `network/heights.ts` is not read here).
4. **Ladder and limit.** 200, 1,000, 2,000, 4,000 roads, each pattern: text size, generate, import, compile,
   population, first frame. *Deliverable:* the table; the largest size the owner allows in the dialog.

## Tests that fail without it

- `src/citygen/streets.test.ts`: "same options and seed, same bytes"; "another seed, another plan"; "no edge under the
  minimum and no angle under the minimum"; "every arterial leaves the bounds"; "no street crosses the river but on a
  bridge"; "no name repeats a real street list".
- `tests/importers/T461-import.test.ts`: "20 seeds a pattern: no error, one component, no too-short road"; "signals
  are where the plan put them"; "lanes, speeds and turn lanes are read, none inferred"; "bridges are above the river".
- `tests/importers/T461-same.test.ts`: "same seed, same City, twice in one process and in two".
- `tests/project/T461-label.test.ts`: "a generated city carries no ODbL licence and says it is synthetic"; "save,
  reopen: the options are there".
- `tests/e2e/T461-engine.spec.ts` (light): "the XML hash in Chromium equals Node's".

## Identical

Town, grid and the ten cities: archives, state hashes, imports. The importer's output for any file without the new
option.

## Risks

- **Other engines.** XML equal everywhere; `City` equal only where the maths is (Firefox and Safari: not tested).
- **Generated cities test the importer:** a defect shows in all of them at once. Reported, not worked round.
- **Junction groups and forks** (TASK-431 is not merged): angles below the minimum are the first thing to break.
- **Labels:** roads keep `osm` provenance and OSM-like ids. An inspector that links an id to openstreetmap.org would
  lie; none was found.
- Same-direction carriageways (dual roads) are not generated first: medians and crossovers are the importer's hardest
  part.

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| First size promised | 1 to 4 km², to about 2,000 roads | 5 to 15 km² is 2,000 to 6,000 roads; 3,784 took 63 s |
| Faster import for bigger cities | A package of its own after GC-5 | Ten compiles an import; touches every city's hash path |
| What "1,000 roads" counts | Directed roads of `City`, as all tables here | Otherwise every size doubles |
| Where the city lies | North Sea, 54.5 N 6.5 E for `de`; sea points for `us`, `gb` | Gives theme, country and side by rule |
| Other themes than `de` | `us` and `gb` in phase 4, no new code but left-hand streets tested | Theme "selectable" is approved |
| Provenance | `geo.source.kind` `generated`; roads stay `osm` | Changing roads changes crossings and walk |
| Where the code lives | New `src/citygen/`, depends on `geo` only | Fixtures have no determinism lint rule |
| First pattern | Organic grid, as approved | A regular grid is the worst case for tie-breaking |
| Dual carriageways | Not in this package | One lane pair a side up to 2+2 lanes is enough for 0.15 |
| Street names | 60 invented words, two parts each | TASK-425 rule 7 |

Not known: `City` equality in Firefox and Safari; import time at 2,000 roads; where the audit's worst German values
lie for the three patterns; the slope the 3D bridge rule needs.

Critical path: phases 1 and 2 hold up 462 and 464. Parallel with: 465 phase 1, 466 phase 1, all of 456 to 458.
