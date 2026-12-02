# TASK-461 — Street plan generator written as OSM XML (GC-1)

Status: approved by the owner 2026-12-01 (second version, after an independent review), recommended values as written. Size L. Needs nothing.
Requirements: TASK-425 (approved).

## Decided by the owner (2026-12-01)

- **Blocks of 150 m; first sizes up to about 5.8 km².** Probe at 54.5 N 6.5 E, jittered grid of 150 m blocks: 992 roads,
  5.8 km², import 6.5 s. At 100 m: 240 roads 1.4 s, 992 roads 6.2 s; `City` hash equal in two Node processes; RSS 0.35 and
  0.77 GiB. Larger sizes wait for 465's ladder.
- **Repeatability is promised for Chromium-family engines only, and said so plainly:** Node, Chrome, Edge and the other
  Chromium browsers, all V8. One Firefox reading is taken in phase 2 as information, not as a gate.

## Finding (read at `f3f65573`, cited lines checked at `6bc7c51e`)

- **Today's synthetic cities are built past the importer.** `src/fixtures/town.ts` is one fixed 18 by 18 grid; the seed
  changes only populations (`build-city.ts:99`). No geo, no block, building, parking, walk way, water, bridge, roundabout or
  street name. `grid5x5.ts` is the same with 25 nodes.
- **The importer takes text.** `importOsm(xml, options)` (`importers/osm/index.ts:79`); `parse.ts` sorts by id, so ids, not
  file order, decide everything after.
- **Tags to write, or the importer guesses** (`roads.ts:390-500`): `highway`; `lanes` with `lanes:forward` and
  `lanes:backward` (an even `lanes` alone counts as inferred); `maxspeed`; `oneway`; `turn:lanes:forward` and `:backward`
  on two-way streets; `bridge=yes` with `layer=1`; `sidewalk`; `name`. Roundabouts: a one-way ring with `junction=roundabout`
  (`controls.ts:221`). Signals: `highway=traffic_signals` on the junction node (`controls.ts:92`, programs derived at
  `:172`). Zebras need `highway=crossing` nodes (`network/crossings.ts:407`). Turn bans: restriction relations (`turns.ts:68`).
- **Shapes to avoid.** A link of at most 30 m and 1.5 road widths makes a junction group (`split.ts:12-15`); a road whose
  setbacks leave under 5 m is `road_too_short` (`network/lanes.ts:578`); curves are smoothed only 30 m from a node
  (`smooth.ts:22`); degree-two nodes under 30 m apart are merged (`split.ts:568`).
- **Map edge.** Only a road cut by the bounds gets a gateway (`places.ts:212`), so entries must run past `<bounds>`.
- **Place on Earth.** Country, theme and side come from the centre of the bounds (`country.ts`, `index.ts:166-175`). At
  54.5 N 6.5 E (North Sea) the importer says `de`, right.
- **The label.** `GeoSource` (`schema/city.ts:247`) has `kind` `osm` or `file`; the importer writes the OSM attribution
  (`project.ts:65`) and the name "OpenStreetMap import" (`index.ts:171`). Every reader but one uses `geo.source.attribution`
  (`ui/run-bar.tsx:121`, `ui/import/wizard.tsx:293`, `diagnostics-step.tsx:14`, `project/geojson.ts:67`); only
  `project/manifest.ts:43` reads `kind`, for ODbL. Tiles are made for any city with `geo` (`render/scene.ts:896`,
  `render3d/scene.ts:415`). So the caller can import the text and then replace `geo.source` and the name, with no importer
  change. Roads keep `provenance.source` `osm`: crossings, walk and parking read it (`crossings.ts:407`, `walk.ts:225`,
  `parking.ts:181`).
- **Determinism.** Node and Chromium both run V8; Firefox (SpiderMonkey) and Safari (JavaScriptCore) do not. The XML can be
  exact everywhere if the generator uses exact or correctly rounded operations only. The `City` cannot be promised beyond
  V8: in `geo`, `network` and `importers` (tests excluded) 211 lines call `sin`, `cos`, `tan`, `atan`, `atan2`, `asin`, `acos`,
  `log`, `exp` or `pow` (the projection: `geo/projection.ts:23`, `:39`), and 74 call `Math.hypot`, which no standard makes
  correctly rounded. 42 calls of `localeCompare` or `toLocaleLowerCase` sit in `importers` and `network`, 38 of them without a
  locale (`tram-stops.ts` 9, `rail.ts` 8, `walk.ts` 6, `parking.ts` 5, `trains.ts` 4, `strips.ts` 3, seven files one each), so
  their order follows the process's or browser's default locale. `Random.normal` uses `log` and `cos` (`geo/random.ts:24`).
  On a regular grid ties matter: the first strict minimum wins (`places.ts:450`), so one last digit can move an entrance.
- **Size.** Import runs `compile` about ten times (`index.ts:431-470`, `strips.ts:256`, `lots.ts`, `parking.ts:278-305`).
  The bbox limit (25 km sides, 50 km², `project.ts:53`) is not the limit; time is. At 150 m blocks TASK-425's "1,000 roads under
  15 s" holds (6.5 s) and 5.8 km² is the first size.

## The case against: build `City` directly

Building `City` in code would make the city exact on every engine (no importer trigonometry) and save the import (6.5 s at
1,000 roads). The cost is everything the importer adds after the roads, which lives in `importers/osm` and `network`: kerb
strips and parking (`strips.ts`, `parking.ts`), the walk network (`walk.ts`), crossings (`crossings.ts`), buildings to places
and gateways (`buildings.ts`, `places.ts`), lots, bus stops, signals (`controls.ts`) and junction groups (`split.ts`). A direct
`City` either lacks them (as `town.ts` does) or copies them. **The XML route is kept** because the owner accepted
repeatability on V8 only and 150 m blocks keep the first sizes at about 6.5 s. Reopen it if a promise beyond Chromium is
wanted, or sizes above about 2,600 roads (15 km² at 150 m).

## Goal

`generateStreets(options)` gives OSM XML, the same bytes for the same options and seed on any engine; `importGenerated(options)`
imports it with one set of options and labels it generated. Grid, organic and radial plans, a river with bridges, up to about
5.8 km².

## Scope

In: `src/citygen/` (new: options, seeded skeleton, XML writer; imports `geo` only); `src/importers/generated.ts` (new:
`generatedImportOptions(options)` and `importGenerated(options)`: generate, `importOsm` with those options, then set
`geo.source` and the name; the one function 464's worker and 465's gates call); `eslint.config.js` (the layer rule and the
operations rule below); `AGENTS.md` (layer table); `GeoSource.kind` `generated` with the generator's version and options
(`schema/city.ts`, `city.schema.ts`); `project/manifest.ts` (no ODbL for `generated`); `render/scene.ts`, `render3d/scene.ts`
(no tiles for `generated`); `bench/gc-probe.ts` (new); `docs/architecture.md` 4 and 13; tests. Out: every file of
`importers/osm` and `network` (a shape the importer draws badly is not generated, and is reported), `src/fixtures/`, buildings
(462), transit (463), the dialog (464), the size ladder (465 phase 4), airports (466).

**Operations allowed in `src/citygen`** (lint rule, `no-restricted-properties` and `no-restricted-syntax`): `+ - * /`,
`Math.sqrt` (correctly rounded), `Math.imul`, `floor`, `round`, `trunc`, `min`, `max`, `abs`, integer bit operations. Not:
`sin`, `cos`, `tan`, `atan`, `atan2`, `asin`, `acos`, `log`, `exp`, `pow`, `**`, `hypot`, `cbrt`, `Random.normal` (uniform
draws only, or their sums), `localeCompare`. Turns and rings come from unit vectors normalised by `sqrt` and repeated
rotation; metres become integer units of 1e-7 degrees with constants written for the chosen origin.

## Phases

1. **The label (own merge, S).** `kind: 'generated'` with version and options; manifest without ODbL; no tiles or terrain;
   architecture section 4. *Gate:* the ten archives and every hash unchanged; a generated `City` saves and reopens with its
   options.
2. **Writer and first plan.** XML writer, ids, word list, a jittered 150 m grid with arterials and gateways,
   `importGenerated`, the lint rule. *Gate:* same XML bytes and same `City` hash in two Node processes and in Chromium (two
   locales, en-US and da-DK); one Firefox reading of both, reported only; no error, no `road_too_short`, one component, no
   junction group the plan did not make; the credit line reads "Generated city".
3. **Organic grid** (first pattern): bent arterials, collectors, local blocks, T and four-arm junctions, one-way pairs,
   signals at arterials with turn lanes, stop and yield signs, a roundabout. Edge at least 45 m, arm angle at least 60 degrees.
   *Gate:* 20 seeds at about 240 roads as in phase 2; 465 rule 3 per road.
4. **Radial, and water.** Ring and spokes; a river polygon, bridges as `layer=1` ways meeting the ground at their ends, no
   street in the water. *Gate:* as phase 3 for each pattern; each bridge's approach length and slope reported.

## Tests that fail without it

- `src/citygen/streets.test.ts` (unit, no import): "same options and seed, same bytes"; "another seed, another plan"; "no
  edge or angle under the minimum"; "every arterial leaves the bounds"; "no street crosses the river but on a bridge".
- `tests/project/T461-label.test.ts` (unit, a hand-made `City`): "no ODbL, says generated"; "save, reopen: the options are there".
- `tests/importers/T461-import.city.test.ts`: "20 seeds a pattern: no error, one component, no too-short road, no unintended
  junction group"; "signals where the plan put them"; "lanes, speeds and turn lanes read, none inferred"; "bridges above the river".
- `tests/importers/T461-same.city.test.ts`: "same seed, same `City`, twice in one process and in two"; "two locales, same hash".
- `tests/e2e/T461-engine.spec.ts` (added to the light list in `playwright.config.ts`): "XML and `City` hash in Chromium equal
  Node's".

## Identical

Town, grid and the ten cities: archives, state hashes, imports. The importer's output for any file.

## Risks

- **Generated cities test the importer:** a defect shows in all of them at once. Reported, not worked round.
- **Forks.** TASK-431 is merged (PR 38, `1991769e`) and 449's rule 1 (PR 66), yet no bundled city has zero roads with a lane
  over 2 m outside its block (`bench/fork-lanes.ts` "outside": Lübeck 3 of 1,513 roads to Freiburg 10 of 1,017). Arms under 60
  degrees are not generated; 465 rule 3 judges the rest per road.
- **Roads keep `osm` provenance and OSM-like ids.** No inspector links an id to openstreetmap.org today.
- Dual carriageways are not generated: medians and crossovers are the importer's hardest part.

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| Where the city lies | 54.5 N 6.5 E for `de`; tested sea points for `gb` and `us` | Theme, country and side follow by the importer's rule |
| Themes | `de` first; `gb` and `us` through 464's Country field, with left-hand streets tested | "Selectable" is approved; no new importer code |
| Label | `geo.source.kind` `generated`, set by `importGenerated` after import; roads stay `osm` | Importer unchanged; only the manifest reads `kind` |
| Where the code lives | `src/citygen` (depends on `geo`) and `importers/generated.ts` | The operations rule needs a module of its own |
| First pattern | Organic grid, as approved | |
| Dual carriageways | Not in this package | One lane pair a side up to 2+2 is enough at 0.15 |
| Street names | 60 invented words of plain a to z, two parts | TASK-425 rule 7; plain letters keep 38 locale-dependent sorts stable |
| Firefox | Read once in phase 2, reported, no gate | Owner, 2026-12-01 |

Not known: Firefox's hashes; the audit's worst German values per road for the three patterns; the slope the 3D bridge rule needs.

Critical path: phases 1 to 4, then 462, then 465 (465 needs all three patterns). 464 needs phase 3. Parallel with: 465 phase 1,
466 phase 1, 463 phase 1 after phase 3.

## Changes from the first draft

- Block size 150 m and first sizes up to about 5.8 km², from the owner's probe; old timings (10 to 63 s) dropped.
- Repeatability for Chromium-family engines only, said plainly; Node and Chromium are both V8; one Firefox reading.
- Locale-dependent calls (42, 38 without a locale) and `Math.hypot` (74 lines) listed; the generator's operations and a lint rule stated.
- The label is set after import by the caller (`importGenerated`), and is its own merge (phase 1); `GeoSource` is at `schema/city.ts:247`.
- "No unintended junction group" asserted.
- The ladder (old phase 4) moved to 465 phase 4; radial and water (now phase 4) are on 465's critical path.
- TASK-431 is merged; the fork measure is named and judged per road in 465.
- Heavy tests renamed `*.city.test.ts`; the e2e is added to the light list.
- The case against (building `City` directly) stated.
