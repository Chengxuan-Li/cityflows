# TASK-565: Generation lab round 2, cross-cutting fixes

Round 2 of the Generation lab (TASK-556 to 564). This task fixes defects that round 1 left in the
shared pipeline files: the street network, the fingerprint, the judge, origins, greenery, the
renderer's street trees and the perimeter yard. Agents 566 to 568 work on morphology realism at
the same time. The rules they share are in the lead's round-2 brief (`round2-common.md`).

## Items

### 1. Footways (`network.ts`, `types.ts`)

- `StreetRole` has a new role, `footway`:
  - written as `highway=footway`, with a name and no other tags;
  - a 2 m path (Manual for Streets, 2007, 6.3.22) plus a 0.5 m margin, so its clearance is 1.5 m;
  - no lanes and no speed.
- A footway does not split blocks (`splitsBlocks`), so it is left out of faces, lot lines and
  plots.
  - The references show why. Their paths run through blocks:
    - Thamesmead and Aylesbury: 13-16 km/km² of `highway=footway|path`;
    - Punggol and Sengkang: 15-16 km/km².
  - TASK-562's fingerprint does not count paths as block streets (`BLOCK_STREETS`).
  - If footways split blocks, the generator's blocks would no longer be the blocks the
    fingerprint measures.
- A footway's junction keeps trees 10 m back (`parking-site.ts`).
- `street-drafts.ts` needed no change: `drafts.add('footway', ...)` works.
- No morphology draws footways yet. Adding them is for 566 to 568.

### 2. Main-road classes (`src/importers/reference/fingerprint.ts`)

- The fingerprint now counts `highway=secondary` as an arterial, as it already did
  `motorway|trunk|primary`. Only `tertiary` counts as a collector.
  - Source: OSM wiki "United States roads tagging": secondary is a minor arterial.
  - The references tag main roads primary or secondary interchangeably.
  - The generator writes arterial = secondary and collector = tertiary.
- Fingerprint version 2. `fixtures/reference/fingerprints.json` was re-measured.
- `targets.json` and `manifest.json` are unchanged: no checked measure depends on the class.
  - Rebuilt with `dev/reference/measure.ts`: identical.
- Generated arterials now measure as arterials. For example, haussmann's arterial length was
  0 km/km² and is now 5.3; japanese's is now 4.0.
- The gate result is identical for all nine morphologies (table below).

### 3. Judge input (`bench/judge/judge.ts`)

- The schema is the capture's: `meta.kind` is `reference` or `generated`, and `meta.source` is an
  object (a file or the generator's options).
- The judge's `Source` type is now `Kind`. Reports are named by kind.
- Tests:
  - the end-to-end test writes the capture's meta shape;
  - the leak test still drops a `source` key from the table.
- `dev/reference/capture.ts` (header) and `TASK-563.md` document `kind`.

### 4. Blocks with no plots (`network.ts`, `parcels.ts`)

There were three causes.

1. **A face that passes a junction twice** (a block wrapping round a dead end).
   - `lotLine`'s check of its own face failed: the wider street's end sits across the narrower
     street.
   - `clearLot` now skips that check.
   - On a real violation it raises the clearances at every pass of the street end nearer the
     offending edge.
2. **A dead end's round cap crossed another street's lot line**, so the lot ring was not simple.
   - `untwist` splits a self-crossing lot ring at its crossings and keeps the largest
     counter-clockwise loop.
3. **`parcels.ts`** (566's file, one line): a depth that drew no plot at all was taken as the
   answer "drops none".

The test (`T565-crosscut.test.ts`):

- Scope: every built morphology over seeds 1-6.
- Assertion: no face with room for a 150 m² house plot is left without plots.
  - The room is the face inset by its largest clearance.
  - Parks, squares and open ground are the exceptions.
- Cases built by hand:
  - a 4 m lane ending 5 m short of a 3.5 m alley;
  - a face that passes a junction twice.
- The new tests fail on the old code (7 failures).

Remaining faces without plots at default sizes, all intended or too small:

- uk-terrace faces of 400-535 m² whose lots are below a plot;
- one 447 m² haussmann face;
- gated's medians between dual carriageways.

At 1,000 m, uk-postwar seed 2 has a 32.7 ha face with no lot.

- Cause: the close "Wubim Close" (street 61) is not joined to the network.
- That is in `uk-postwar.ts` (568), and is reported to the lead.

### 5. Country origins (`xml.ts`, `importers/country.ts`, `importers/osm/*`)

- Generated towns sit at sea off their own country:
  - Japanese at a `jp` origin;
  - Haussmann at an `fr` origin;
  - the Singapore estate (gated) at an `sg` origin.
- Each origin's ±640 m square lies in its country's box (tested).
- The country decides the driving side and the marking theme. The importer knows only `uk`
  (left) and the geographic default (right), so the new countries use stand-ins:
  - `fr` takes the right-hand default, like `de`;
  - `jp` and `sg` take the left-hand `uk` theme (`countryMarkingTheme`).
- `osmMarkingTheme` now maps the `JP`, `JAPAN`, `SG` and `SINGAPORE` country tags to `uk`. Real
  Tokyo, Kyoto and Singapore imports therefore drive on the left, as they should.
- Speeds are in mph only for `gb` and `us` (`mph`).
- One-line edits in other agents' files: `japanese.ts` (568), `haussmann.ts` (568) and `gated.ts`
  (567) now set their `country`.
- The T556 and T557 import tests now check the driving side by country.

### 6. Turning circles (`generate.ts`)

- Only a cul-de-sac's dead end gets `highway=turning_circle`. It is the role that has a turning
  head.
- A passatge end, an alley end or a street cut by the edge gets none.
- Tested on every built morphology.

### 7. Street trees on calmed streets and passatges (`greenery.ts`, `greenery-species.ts`)

- A living street (no sidewalk) is planted on the ground its facades leave, measured from the
  buildings (`facadeM`, at most 25 m).
  - A superilla's calmed street keeps the 20 m street's building line (`superblock.ts`), so its
    trees stand there.
- The crown fits between the kerb and the lot line (or the facades) less the 0.5 m every crown
  keeps from a building.
  - Before, a street whose facades stood on the lot line (the Eixample) lost its trees.
- The superblock profile lines passatges (`street`) and calmed streets (`lane`) too.
- A two-way single-lane street's kerb is a lane's width out, not half of it.
  - The importer draws such a street a lane each way (TASK-233, `roads.ts`).
  - Before, trees on calmed streets stood in the drawn carriageway, and the renderer hid 729 of
    1,787.
- **A share of the street length is lined.** Streets are taken in a seeded random order until
  the profile's share of the length is reached. Each street no longer draws on its own.
  - With few long streets the per-street draw spread grid between 475 and 1,461 trees/km² over
    seeds 1-6.
  - With the length share it stays between 633 and 767 at the grid's share of 0.3.
  - The share changed from 0.8 to 0.3 because a lined street now keeps its rows.
    - Manhattan UWS maps 41.5 trees per street km.
    - A row each side every 10 m gives about 110 trees per street km.
- Trees/km² at seeds 1/2. All are in range or were out before (medieval below its range, gated
  above it, sprawl not checked):

| Morphology | Before | After | Range |
| --- | --- | --- | --- |
| superblock | 376.6 / 353.1 | 2,368.7 / 2,284.3 | 1,172 to 3,232 |
| grid | in range | 766.7 / 763.9 | 37.9 to 921.6 |
| haussmann | in range | 977.8 / 872.2 | 814.3 to 1,356 |
| japanese | in range | 172 / 168 (seeds 1-6: 144 to 204) | 0 to 204.75 |
| uk-terrace | in range | 56 / 44 | 0 to 94.9 |
| uk-postwar | in range | 1,242.9 / 1,579.6 | 93.2 to 3,149 |

### 8. The importer's access points (`greenery.ts`)

- The preferred fix was one neutral module shared by greenery and the importer. The lint layers
  forbid it:
  - `src/citygen` may import only its own modules and `geo/random` (`eslint.config.js`);
  - the brief rules out `render/` and `citygen/` as the module's home.
- Instead, `importerAccess` copies the importer's rule, and a test runs the real importer and
  checks that the two agree (`T565-access.city.test.ts`).
- The rule that greenery now follows:
  - **Blocks.** The importer's places are the buildings of one use in one street block. Its
    street blocks are the faces of the streets that are not service ways and are over
    1,000 m²; an alley does not divide them (`addBuildings`, `streetBlocks`).
  - **Weighting.** Each building weighs its floor area: footprint times levels.
  - **Uses.** Uses come from the `building=*` value, as the importer reads them. `yes` takes the
    block's land use.
  - **Styles first.** For this, styles now run before greenery in `generate`. Greenery reads
    their uses and levels, but the styles still draw from the style seed alone.
  - **Car parks.** A car park mapped as an area (`amenity=parking`) is a place of its own
    (`addOsmPlaces`).
  - **The lane.** The entrance is on the nearest car street. It is kept 10 m (or half the lane)
    off the ends of the lane between the importer's nodes (`layoutSnap`). Those ends start past
    a crossing street's carriageway.
- **Agreement over nine morphologies × seeds 1-2:**
  - the place counts are equal in every run;
  - the median distance is 1.5 m (the lane's offset);
  - 91 % of the places are within 6 m (the test asks for 88 %).
- **What stays off:**
  - the other carriageway of a four-lane street;
  - connectors the importer's repair moves.
- **Trees the renderer hides at seed 1:**
  - grid: 28 of 278 before, 2 of 228 after;
  - superblock: 5 of 1,703;
  - japanese: 1 of 61;
  - sprawl: 6 of 1,165 (81 of 1,334 before car parks were added).
- `ENTRANCE_CLEAR_M` stays a copy, checked equal to the renderer's by TASK-564's test.

### 9. The lab's double street trees (`schema`, `render`, `genlab`)

- A new city flag, `context.streetTrees: 'mapped'`, says that every street tree is mapped in the
  context features. The renderer then places none of its own along the streets
  (`vegetation.ts`). `treeContext` keeps the flag.
- The Generation lab sets the flag on generated towns, not on references.
- Tested on a grid town:
  - without the flag the renderer adds street trees;
  - with it, none;
  - the mapped trees are the same either way.

### 10. Medieval yard overlaps (`parcels.ts`, 566's file, three lines)

- Cause: at a corner capped by TASK-564, the yard ring still turned at the far meeting of the two
  back lines. That made a spike into the plots beside the corner (medieval at 1,000 m, seed 2:
  4.1 m²).
- Fix: the yard now turns at the kite's back.
- Medieval yards keep off their plots at 400-1,200 m, seeds 1-6 (tested).
- Not fixed here: other morphologies' yards also overlap plots. These belong to 566 and 568:
  - japanese: up to 27 m², from middle plots inside the block;
  - haussmann at 1,000 m: up to 10 m²;
  - sprawl at 600 m, seed 4: 36 m².

## Gate (nine morphologies, seeds 1-2)

| Morphology | Before (main 6e328b1e) | After item 2 | After all items | Misses after |
| --- | --- | --- | --- | --- |
| medieval | 20/21, 20/21 | 20/21, 20/21 | 20/21, 20/21 | trees 22.2 (55.8 to 264) |
| grid | 21/21, 21/21 | 21/21, 21/21 | 21/21, 21/21 | none |
| superblock | 18/21, 19/21 | 18/21, 19/21 | **19/21, 20/21** | dead-end share 0.06 (s1); courtyard share 0.28/0.269 |
| haussmann | 20/21, 18/21 | 20/21, 18/21 | 20/21, 18/21 | orientation; compactness and 4-way (s2) |
| uk-terrace | 20/20, 19/20 | 20/20, 19/20 | 20/20, 19/20 | compactness 0.719 (s2) |
| uk-postwar | 19/20, 19/20 | 19/20, 19/20 | 19/20, 19/20 | plot depth 17.5 (s1); orientation (s2) |
| sprawl | 17/19, 17/19 | 17/19, 17/19 | 17/19, 17/19 | street length; dead ends (s1) or 4-way (s2) |
| gated | 18/21, 18/21 | 18/21, 18/21 | 18/21, 18/21 | orientation 0.996; plot depth 36; trees ~1,970 |
| japanese | 20/20, 20/20 | 20/20, 20/20 | 20/20, 20/20 | none |

- Every run passes every core measure.
- No morphology fell below the gate because of item 2.

## Judge (one run per pair, seed 1)

- Pairs: seed 1 against each reference of the two morphologies whose look changed (superblock
  trees, grid trees). One Codex run per pair (`gpt-6.3-astra`, medium).
- Series:
  - before: main 6e328b1e;
  - after: this branch.
  - Both are kept in `D:/cityflows-wt/565-work/series-{before,after}` and
    `judge-{before,after}`.

| Pair | Picked the reference, before / after | Similarity (1-5), before / after | Greenery score, before / after |
| --- | --- | --- | --- |
| barcelona-sant-antoni / superblock | 100 % / 100 % | 3.56 / 3.44 | 3 / 2 |
| barcelona-poblenou / superblock | 100 % / 100 % | 3.33 / 3.44 | 3 / 3 |
| portland-pearl / grid | 100 % / 100 % | 2.67 / 2.56 | 3 / 3 |
| manhattan-uws / grid | 100 % / 100 % | 3.00 / 3.11 | 3 / 3 |
| philadelphia-point-breeze / grid | 100 % / 100 % | 2.89 / 3.00 | 2 / 3 |

The single-run changes are within a run's noise, about ±0.1 to 0.2. No finding was reported by
two runs. The greenery findings, one run each:

- Before, Sant Antoni: the generated town had "a tree row along nearly every principal block
  edge".
- After, Sant Antoni: the generated town has about 113 trees per km of street against 71, and
  regular spacing.
- After, Poblenou: the generated rows are "nearly parallel rows with repeated intervals", while
  the reference has gaps.

Spacing irregularity (gaps, missing trees) could follow as a rule. It is parked, because only one
run reported it.

## Parked and reported

- **uk-postwar** (568): at 1,000 m, seed 2, a close is not joined to the network. Its 32.7 ha
  face has no lot.
- **Yard overlaps** in japanese, haussmann and sprawl (item 10): for 566 and 568.
- **Footways** in morphologies: the role exists, but drawing paths through estates (postwar,
  gated, superblock) is for 566 to 568.
- **Sprawl's tree count** (about 1,490/km²) is far above Plano's mapped trees. Its measure is
  marked unreliable because the references do not map garden trees, so it is left alone.
- **Sprawl seed 1 cannot be opened with the capture's study-square bbox, on main as here.** The
  importer throws in `layoutConnector`: `snap(point)!` finds no lane, because the clipped town
  has no core lanes. Seed 2 was captured instead. This is for the importer and 566.
- **Street-tree spacing**: regular spacing, no gaps (one judge run, see above).
- **gated's tree count** (about 1,970/km² against 2.5-15.6) was out before this task. It is the
  Singapore estate's own calibration (567).
