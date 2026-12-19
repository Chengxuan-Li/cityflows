# TASK-557 — Generation lab phase 2: superblock and Asian estate morphologies

Status: built 2026-12-17 on `task/557-superblock-gated` (Claude subagent for the lead), on TASK-556 (PR 168),
TASK-562 (references, `task/562-references`) and TASK-563 (judge). Calibrated reference-first: the fingerprints
of seeds 1 and 2 are the gate, then the blind judge.

## In scope

`src/citygen/morphology/superblock.ts`, `gated.ts`, `estate.ts` (new, helpers for both), their tests
`tests/citygen/T557-superblock-gated.test.ts` (unit) and `T557-import.city.test.ts` (city). Extra files:
`types.ts` (roles `slab`, `school`, `clubhouse`, `gatehouse`, `workshop`, additive), `T556-morphology.test.ts`
(phase 1's "only three built" check widened), and TASK-562's target tooling for the lead's split of the
superblock targets (`fixtures/reference/manifest.json`, `targets.json`, `src/importers/reference/targets.ts`
`targetKeyOf`, `dev/reference/measure.ts`, `dev/reference/capture.ts` presets, `T562-references.city.test.ts`,
a note in `TASK-562.md`).

## Superblock: the Barcelona superilla (default) and the microdistrict (preset)

Lead decision: "superblock" is the Barcelona superilla (references Sant Antoni and Poblenou); Moscow's
Cheryomushki becomes the `Microdistrict` preset with its own targets (`superblock/microdistrict`).

**Superilla.** Cerdà's grid, 133.3 m street to street (113.3 m blocks, 20 m streets); 3 × 3 blocks a superilla,
its inner streets calmed to living streets (`lane`), the ring kept as through streets (`collector`). Rules read
from the references:

- Passatges: `passatgeShare` (0.6) of the blocks get a narrow street (`street`, 13 m between facades) across
  their middle, `deadEndShare` (0.35) of them ending halfway in. A block a through passatge halves is built back
  to back (plots to its middle, no yard). This is what brings the median block, the junction density and the
  dead ends into the references' range. A dead-end passatge is a straight cul-de-sac with a plain end: its
  houses line both sides in straight rows and stop at its end line, and the plots facing the street's end stay
  yards, so no row wraps round it (lead review of PR 173).
- Plots 7-16 m frontage, 28 m deep, 3-9 storeys; houses 24 m deep on the building line of the 20 m street (10.5 m from its
  centreline, also on a calmed street, measured from the centreline); chamfered corners (xamfrà, 15 m), the
  corner divided into a corner house and houses on each arm.
- `interiorBuilt` (0.6) of the whole blocks have their interior built over (one-storey `workshop`s from each
  house's back to the plot's), round a 14 m light well; the others keep a courtyard.

**Microdistrict.** Avenues 400 m apart, each two carriageways (`collector`) 28 m apart with the median open
about every 110 m and where entrances face each other; inside each, a service-road loop; slabs (`slab`, 4-5
storeys, 45-65 × 12 m) lining the avenues 15 m behind the lot line. Two service roads cross inside the loop and
make four courts: one a park, one the school's (70 × 18 m in the middle, SNiP 2.07.01-89 gives 2-2.5 ha for
1,176 pupils; a kindergarten in a corner), two of housing whose rows run east-west or north-south (drawn per
court), rows 2 × the slab height apart (sun) and ends 18 m apart (fire), the last row's slab the tall one
(9-14 storeys, `tallSlab`), a row of garages and a boiler house in the corners. The work-unit superblock (China)
is a preset of the same.

## Asian estate: the Singapore HDB precinct (default), condominium and xiaoqu (presets)

References: Punggol and Sengkang (HDB new towns), so the default is the HDB precinct; the condominium and the
Chinese xiaoqu (walled, gated, shops along the street, slabs facing south with sun spacing) are presets.

- Precincts on a 200 m grid (2.5-3.5 ha, HDB); every second line a corridor: two carriageways 16 m apart,
  slip roads (40 m legs, bowed) where corridors cross, the median open every ~80 m and at facing entrances; local
  streets between.
- A service road loops inside each precinct, entered south and north.
- The ring: blocks 28-46 × 22 m in the strip outside the loop, 9 m behind the street's lot line (URA road buffer
  7.5 m and up), turning the corners, half of them linked end to end (a shared lift core), their outlines
  articulated with 6 × 2.5 m bays about every 12 m; inside the loop point blocks as four-winged crosses
  (26 m ± 15 %, drawn per precinct), 20 m apart, beyond a multi-storey car park (60 × 32 m, 5-8 storeys) by the
  north or south entrance (drawn per precinct). 12-18 storeys.
- Condominium: towers 24-26 m, 30 m apart, 24-36 storeys, gated with guard houses, a clubhouse. Xiaoqu: arterials
  280 m apart, a walled estate each, shops along the street (`mall` role, one or two storeys), a guard house at
  each gate, slabs facing south 1.0 × height apart (GB 50180-2018), 13 m fire spacing, round a central garden or
  in rows.

Parking: both morphologies take TASK-560's `PARKING_PRESETS.superblock` and `.gated`. After the lead's review the
superblock row is underground plus kerb only (a basement under 2 % of the blocks of flats, kerb parking on the
through streets, none inside the superilla; no lots or car park sites): parking covers 0.1-0.4 % of the superilla
(Sant Antoni 0.2 %, Poblenou 0.5 %) and 0.3 % of the microdistrict (its garage rows are footprints); the HDB
precinct keeps 9.8-10.5 % (range up to 14.4 %), its own multi-storey car park a footprint of the precinct.

Greenery after TASK-561: the morphologies keep their own form lists (TASK-561's `GREEN_FORMS` rows put the
microdistrict's and the estates' green share and trees past their ranges: 17-18/21 for the estate). The estates'
ground inside the ring is TASK-561's planted `courtyard` (its `garden` form now draws house gardens only).

## Gate (fingerprints, seeds 1 and 2, 800 m; core: block area, junctions, plot area, footprint, ground
coverage, attached share)

| Morphology / preset | Before (b5aa4153) | After |
| --- | --- | --- |
| Superilla vs Barcelona | 10/21, 10/21; core fails block area, junctions, plot area, footprint | 18/21, 19/21 (19/21, 20/21 before TASK-561's street trees); core all pass (fails: dead-end share 0.060 < 0.063 on s1, courtyard blocks 0.28 / 0.27 < 0.285: a dead-end block's courtyard opens onto its passatge; trees 360-380 a km² after TASK-561, see Parked) |
| Microdistrict vs Moscow | 11/21, 11/21; core fails block area, junctions, footprint | 19/21, 19/21; core all pass (fails: four-way share 0.14, trees) |
| Asian estate default vs Singapore | 9/21, 9/21 (xiaoqu default); every core measure failed (HDB preset 8/21) | 18/21, 18/21; core all pass (fails: orientation order 0.996 > 0.977, plot depth 36 < 41, trees) |

The capture harness confirms these numbers through the app's importer (meta `check` of each series).

## Judge

TASK-563's judge (Codex), blind A/B with the order swapped run to run, on the capture harness's series
(`D:/cityflows-wt/557-shots`). Before: 3 runs × seeds 1 and 2 against each reference (30 runs). After the fixes:
3 runs on seed 1 against the first reference of each (9 runs). Similarity 1-5, mean over runs; the judge picked
the reference in every run (confidence 99).

| Pair | Before | After |
| --- | --- | --- |
| Superilla vs Sant Antoni (s1 / s2) | 3.33 / 3.33 | 3.67 (s1) |
| Superilla vs Poblenou (s1 / s2) | 3.33 / 3.33 | not re-run |
| Microdistrict vs Cheryomushki (s1 / s2) | 2.33 / 2.56 | 2.56 (s1) |
| HDB precinct vs Punggol (s1 / s2) | 3.00 / 3.00 | 3.00 (s1) |
| HDB precinct vs Sengkang (s1 / s2) | 2.78 / 2.78 | not re-run |

Findings reported by two runs or more and fixed as geometry rules:

- Superilla: the narrow range of footprints (10 runs) and storeys (6), the regular open courtyards (5): frontages
  7-16 m, 3-9 storeys, `interiorBuilt` 0.6. After: coverage 3 → 4, the footprint finding gone.
- Microdistrict: too little built ground (6 runs), one height (5), too few buildings (4), no parks (3): the
  four courts above (park, school, two housing courts with their own row direction, a tall
  slab, garages, boiler house). Gate 18 → 19/21 (green share now in range). After: grain 2 → 3, street wall
  2 → 3, character 2 → 3.
- HDB precinct: four-corner rectangles (8), the same arrangement in 16 precincts (3): articulated slabs, cross
  point blocks, car park side and point size per precinct.

Parked (≥ 2 runs, not this task's geometry, or two attempts made):

- Oblique and curved streets, wider arterials, more lanes, roundabouts (all three, 6-10 runs): the street network
  is a straight grid by design here; lanes and cross-sections are `network.ts`'s.
- Continuous street-tree rows and grass verges (4-6 runs): `greenery.ts` (TASK-561) and the street sections.
- The precinct's access loop repeated in 16 precincts (9 runs): the estate road loop is the estates' rule; an
  isolated drive per precinct is a network variant for the next step.
- HDB low broad buildings beside towers (12 runs): those are schools, malls and the car parks of the new town's
  centre, an amenity layer the morphology does not have.
- Superilla half blocks (4 runs): two attempts on `passatgeShare` (0.4: the median block grows past the core
  range; 0.5 with more dead ends: the dead-end passatges are themselves a finding, 5 runs); kept at 0.6.
- Microdistrict corner-turning slabs and 100-200 m linked complexes (3 runs): the avenue band ends at the
  chamfered corners; a corner wing rule is the next step.

## Parked

- Trees: the Moscow and Singapore references map 3-16 trees a km² (OSM mapping, not the streets); the generator
  keeps its street trees, so trees fail there by design.
- Orientation order (Asian estate): Singapore's roads curve; the generated grid is straight but for its slip
  roads. A curved local street rule is the next step.
- Microdistrict four-way share (0.13-0.14 < 0.22): the courts' crossing service roads do not count as block
  streets; four-ways need streets crossing the avenues, which the dual carriageways' medians keep shut.

## Interface needs (other owners)

- Fences and walls round an estate (`barrier=fence`), pools and landscape decks (greenery forms), `access=private`
  and `oneway` tags for estate roads and carriageways (`network.ts`), per-role storeys for non-main roles (a
  microdistrict's slab levels come from its style, not the storeys sliders).
- Street trees in the superilla after TASK-561 (lead asked for one attempt in `superblock.ts`; parked, the cause
  is in TASK-561's files). Superilla trees fell from about 1,240 to 360-380 a km² (target 1,172-3,232; seeds 1
  and 2 18/21 and 19/21, core all pass). Seed 1 counted by street: collectors 4.8 km, 341 trees planted and
  1,399 refused by the clearance check; passatges (`street`, 2.2 km) and calmed streets (`lane`, 6.4 km) none.
  Causes, all in `greenery.ts` / `greenery-species.ts`: the superblock profile's roles (`ALL_STREETS`) leave out
  `street`, so passatges get none; `streetTrees` skips every role without a sidewalk (`lane`, living
  streets) before it looks at the lot, so moving the calmed street's lot line back to 10.5 m would plant
  nothing; on the collectors the crown is sized to reach the lot line (`rMax`) but the building margin (0.5 m)
  then refuses it where facades stand on the lot line, as the Eixample's do, and each passatge mouth's node
  clears 15.5 m. Tried here: the calmed streets as `street` (sidewalks): no change (382 and 364 a km²), so
  kept as living streets. Fix for TASK-561's owner: plant living streets where the building line leaves room
  (from the facades, not the role's clearance), add `street` to the superblock profile's roles, and size the
  crown to the lot line less the building margin. Re-measured after TASK-558's crown cap (main f81c119f):
  unchanged (341 trees on the collectors; 381 and 358 a km²): the cap sizes crowns beside the kerb bays, but
  the trees are refused by the building margin and the junction clearance, and the other streets get none.
  After TASK-564's entrance rule (main 6d31f849): 377 and 353 a km², gate unchanged.
- `generate.ts` tags every dead end `highway=turning_circle`; a passatge ends plainly, so it should carry no tag
  (no importer reads it today, so nothing is drawn).

## Acceptance

1. Plots and footprints clean over many seeds, sizes and every preset; deterministic; every building imports.
2. Seeds 1 and 2 of each morphology/preset in range on ≥ 85 % of the measures and all core ones.
3. `npm run check`; `test:city`; `test:traffic:light`; `test:e2e:light`.
