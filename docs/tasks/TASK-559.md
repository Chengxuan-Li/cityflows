# TASK-559 — UK post-war housing and the Japanese neighbourhood

Status: built 2026-12-17 on `task/559-postwar-japanese` (Claude subagent for the lead), on TASK-556's
Generation lab, measured against TASK-562's references and reviewed by TASK-563's judge.

**Goal.** The lab's `uk-postwar` and `japanese` morphologies, with rules taken from their reference areas
(`london-thamesmead`, `london-aylesbury`; `tokyo-suginami`, `kyoto-nishijin`). The rules are general ones,
measured from the references; no reference footprint is copied and no OSM id is curated.

## In scope

- `src/citygen/morphology/uk-postwar.ts` and `japanese.ts` (the two morphologies).
- `src/citygen/morphology/site.ts` (new): frames, rectangles and a `Site` that places outlines inside a lot
  with spacing by kind. `street-drafts.ts` (new): streets drawn as polylines and joined before they become
  a `Network`.
- `src/citygen/morphology/types.ts`: `BuildingRole` gains `tower`, `slab` and `shrine` (additive, one union).
- Tests: `tests/citygen/T559-postwar-japanese.test.ts` (each one's rules), `T559-fingerprint.city.test.ts`
  (the gate below). T556's tests now accept more built morphologies and expect left-hand traffic for the
  British origin.

## UK post-war estate (`uk-postwar`, 700 m)

- **Streets.** Existing roads on the four sides (the south one a main road). A spine road (`... Drive`)
  crosses the estate in a gentle S, and two estate roads (`... Way`) meet it at staggered T-junctions,
  with no crossroads. Loop roads leave the estate roads and come back to them: half of them are squared
  (out, across and back, with 14 m corners) and half are crescents bowed out, of varied width and depth.
  Closes (cul-de-sacs, Radburn) run square to every road except the main one. All streets keep 30 m from
  each other.
- **Superblocks.** Each superblock is one council holding (one plot).
  - High-rise superblocks are chosen so that their area comes nearest `highRiseShare` of the estate's.
    They hold point blocks (18-22 m square, 12-22 storeys) and deck-access slabs (10.5 m deep, up to 70 m
    long, 6-12 storeys) on a lattice along the long axis, 30 m apart (24 m between slabs).
  - An open park with no buildings is the superblock whose area comes nearest `parkShare`. A superblock
    with closes counts against the choice.
  - The rest are low-rise.
- **Low-rise.**
  - Terraces face the road along some sides, with 2.5 m front gardens, back gardens of up to 10 m and
    houses in pairs stepped 1.5 m.
  - From every straight stretch of road, square rows run in tiers: gable ends 1.5 m from the road, rows
    21 m apart, fronts to footpaths, up to 12 houses of 5.4 m in pieces of 6.
  - Row depths are 7.5-9.5 m, with 2-3 storeys.
  - Maisonette blocks (3-6 storeys) take the ground left over.
- **Garage courts.** Each close ends in a garage court (`building=garages`, 2.6 × 5.4 m bays) across its
  end and along its last stretch.
- **Shops.** A parade of shops with flats above stands where the spine leaves the main road.

## Japanese neighbourhood (`japanese`, 500 m)

- **Main roads.** An arterial runs along the south side and another through the middle, running north
  (Suginami's main roads cross its residential blocks). Collectors run along the other sides, and a
  two-lane street crosses the area. These roads cut the area into superblocks of 200-400 m.
- **Lanes.** Inside each superblock, lanes (`lane`, a living street: the 4 m roads of Building Standards
  Act art. 42) run about 80 m apart. They slant and wobble. Each superblock's lanes run their own way:
  along its longer side, or either way when it is square.
- **Cross lanes and alleys.** Cross lanes join neighbouring lanes about every 110 m, as staggered
  T-junctions. 35 % of them stop a plot short of the alley, as dead ends. An alley (`service=alley`,
  roji) runs between two lanes in 90 % of strips.
- **Plots.** Plots are perimeter plots 6-10.5 m wide and 16 m deep (median about 180 m²). In a block too
  deep for two plot depths, a plot is two lots: a house at the front and a flag lot (hatazao-chi)
  behind it, reached by a 2.5 m pole. Building Standards Act art. 43 asks for 2 m of road frontage.
- **Houses.** Houses are detached, 2-3 storeys, 7-10 × 8.5-12 m. They stand 0.8 m behind the front and
  at least 0.5 m from every other line (Civil Code art. 234), so neighbours are 1 m apart. 35 % have a car
  pad: beside the house where the plot is wide enough, otherwise in front.
- **Other buildings.**
  - Small apartment blocks: 2-5 storeys.
  - Roadside mansions: 4-10 storeys.
  - Corner shops.
  - One shrine on a quiet block.
  - Pocket parks on small lots.
  - Vacant plots: 3 %.

## Sources

- **Reference measurements.** All fingerprints are TASK-562's.
  - Thamesmead: 110 junctions/km², 38 % dead ends, attached share 0.87, staggered and square terrace rows.
  - Aylesbury: slabs about 10 m deep and 100-150 m long. Its north-west corner keeps an older mixed fabric.
    TASK-562's targets take the estate and that corner together, so the generator leaves the old fabric out
    and the targets still cover it.
  - Suginami: alleys 12.3 km/km² (30 % of street length), 215 junctions/km², 46 % of plots without frontage
    (flag lots), coverage 0.38.
  - Nishijin: an orthogonal grid with attached machiya (attached share 0.43).
- **Lock-up garages.** Council lock-ups are 2.4-2.8 × 4.7-5.2 m:
  - Islington: 5.2 × 2.575 m.
  - Fareham: 4.7 × 2.76 m.
  - York: 5 × 2.5 m.
  - North Tyneside: at least 4.8 × 2.44 m.
- **Tower and slab heights.** From the Alton Estate (Wandsworth conservation area appraisal): 11-storey slabs
  and 12-storey point blocks with four flats a floor.
- **Back gardens.** About 10 m deep, giving the 21 m back-to-back distance long used by English councils.
- **Japanese law.**
  - Civil Code art. 234 (50 cm from the boundary): mc-law.jp; japaneselawtranslation.go.jp.
  - Building Standards Act art. 42 (4 m roads) and art. 43 (2 m frontage).

## Gate: fingerprint against the target ranges (seeds 1 and 2)

| Morphology | Seed | Before: metrics in range | Before: core | After: metrics in range | After: core |
| --- | --- | --- | --- | --- | --- |
| uk-postwar | 1 | 13/20 (65 %) | fail: block area null, junctions 53 | 19/20 (95 %) | ok |
| uk-postwar | 2 | 13/20 (65 %) | fail: block area null, junctions 51 | 19/20 (95 %) | ok |
| japanese | 1 | 14/20 (70 %) | fail: block area 2,571, junctions 652, coverage 0.27 | 20/20 (100 %) | ok |
| japanese | 2 | 14/20 (70 %) | fail: block area 2,485, junctions 696, coverage 0.27 | 20/20 (100 %) | ok |

The metric still out of range after the work:

- uk-postwar, seed 1: plot depth 17.5 (target 18.6-32.5).
- uk-postwar, seed 2: orientation order 0.87 (target 0.55-0.77). The squared loops order the network.

`T559-fingerprint.city.test.ts` holds the gate.

## Judge (TASK-563; gpt-6.3-astra, medium; 3 runs × 2 seeds × each reference)

The judge picked the reference in every run of every round, at a confidence of 99. Similarity is scored
from 1 to 5; each value is the mean over dimensions, the median of 3 runs.

| Pair | Round 1 (before) | Round 2 (attempt 1) | Round 3 (attempt 2) |
| --- | --- | --- | --- |
| Thamesmead vs uk-postwar s1 / s2 | 2.44 / 2.33 | 2.78 / 2.78 | 2.78 / 2.78 |
| Aylesbury vs uk-postwar s1 / s2 | 2.33 / 2.33 | 2.44 / 2.56 | 2.44 / 2.67 |
| Suginami vs japanese s1 / s2 | 2.78 / 2.78 | 2.89 / 2.56 | 3.22 / 2.67 |
| Nishijin vs japanese s1 / s2 | 2.11 / 2.11 | 2.11 / 2.33 | 2.22 / 2.22 |

Verdicts: `D:/cityflows-wt/559-shots/judge-1`, `judge-2` and `judge-3` (`summary-*.md` in each).

Findings reported by 2 or more runs, and what was done:

| Finding | Done |
| --- | --- |
| UK: buildings set too far back from the street (13 m against 7) | Gable ends and front gardens moved nearer. Lot lines keep each role's clearance, so the gap cannot close below 8 m (parked) |
| UK: two storeys where the reference has three | Terraces now 2-3 storeys, maisonettes 3-6 |
| UK: repeated semicircular loops | Half of the loops are now squared, all of varied size |
| UK: a narrow range of block sizes | Loop width now 0.7-1.4× and depth 0.7-1.3× |
| UK: buildings inside the park | An open park with no buildings; towers stand in their own grounds |
| UK: every house 8.5 m deep | Row depths 7.5-9.5 m |
| UK: low tree density (2,519 against 1,529 trees/km²) | Street trees every 9 m, then every 6 m |
| UK: long uninterrupted bars, larger footprints | Parked: pieces of 4 doubled plot areas past the core target |
| UK: more green space (25 % against 13 %) | Second attempt (park share 0.2, three loops in four squared) put orientation order and plot frontage out of range at 3 of 4 seeds; reverted and parked |
| UK: dead ends and loops with branches | Parked: 37 % dead ends is inside the target (16-48 %), and the closes carry the junction density |
| Japanese: a rigid two-axis network, compact blocks | Lanes slant and wobble more; patches run either way; the crossing streets run off square |
| Japanese: no arterial through the area | An arterial now runs through the middle |
| Japanese: few dead ends | Dead-end lanes now 35 % of cross lanes |
| Japanese: buildings set too far back from the street (11 m against 7.8) | Two attempts: side car pads first, then fewer alleys. Parked: fewer alleys leave deep blocks that the flag lots fill poorly, and coverage fails |
| Japanese: few tall buildings (round 1), then too many 6-9 storeys on the main road (round 2) | Mansions 4-10 storeys, then 3-8 |
| Japanese: small, uniform footprints; coverage 30 % against 45 % | Houses 7.5-11 × 8.5-12.5 m at 70 % plot coverage (coverage 0.31-0.32). Larger houses put the footprint median past the core target (71.3); parked |
| Japanese: no shared walls (43 % in Nishijin) | Parked: Suginami's houses stand apart (Civil Code art. 234); the two references disagree |
| Japanese: courtyard ring, surface parking | Parked: a one-off institution; parking forms are TASK-560's |
| Japanese: 200 junctions/km² against Nishijin's 84 | Parked: Suginami has 215; the references disagree |

## Parked

1. **Footpaths.** No `footway` role exists, so the Radburn paths between rows are not drawn. The judge
   reported their absence in 10 of 12 runs. A path role in `network.ts` is TASK-556's to add.
2. **No primary-road role.** The `arterial` role is written as `highway=secondary`, which the fingerprint
   classes as a collector, so every generated town measures zero arterial length. One of the two (the
   role's tag or the fingerprint's class) should change.
3. **A narrow-road role.** Japanese 4 m roads are `lane` (4 m clearance, `living_street`). A role of about
   2.5 m clearance as `highway=residential` would measure as Suginami's local roads do.
4. **Street distance.** Lot lines keep each role's clearance: 8 m for a local road, 4 m for a lane. The
   fingerprint measures to block streets only, and alleys are not among them, so a house on an alley
   counts its distance to the nearest lane.
5. **Parking.** Both morphologies take TASK-560's presets (merged late): half the Japanese vacant
   plots become coin lots and houses without a pad may get a driveway pad; UK estates have no unbuilt
   plot, so their parking is the garage courts (1.3-1.5 % of the ground). The judge still asks for
   surface lots behind slabs (Thamesmead, Aylesbury) and more coin lots (Nishijin 5.7 %); a site form
   on the high-rise grounds is the next step.
6. **Long bars against per-house plots.** Thamesmead maps each house and Aylesbury whole slabs. Pieces
   longer than 2 houses in facing rows double the tessellated plot area and fail the core target.
7. **The judge's input.** TASK-562's capture writes `meta.json` with `kind` and a `source` object, while
   TASK-563's judge reads `source` as `reference` or `generated`. The series were adapted by a copy for
   this task; one of the two should change.
8. **Japan's origin.** Japan uses the British origin (left-hand traffic; TASK-556 parked item 2).
