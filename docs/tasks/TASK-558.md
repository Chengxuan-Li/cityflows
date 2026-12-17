# TASK-558 — Generation lab: Paris Haussmann and UK row houses

Status: built 2026-12-17 on `task/558-haussmann-terrace` (Claude subagent for the lead). Builds on TASK-556
(the generation pipeline and lab); calibrated against TASK-562's references and fingerprints and reviewed with
TASK-563's blind judge ("reference-first", owner-approved 2026-12-17).

**Goal.** The two morphologies of TASK-556's list that phase 1 left as drafts: Paris under Haussmann
(boulevards cutting an older fabric, star places, wedge blocks, perimeter blocks round light courts, mansards
at one cornice per street) and Victorian and Edwardian by-law terraces (parallel terrace streets, back to back
rows of narrow plots, back alleys, two-storey houses with rear outriggers, corner shops).

## In scope

- `src/citygen/morphology/haussmann.ts`, `src/citygen/morphology/uk-terrace.ts` (rewritten).
- New helpers: `bodies.ts` (a footprint cut into bodies along party walls), `planar.ts` (planar overlay of
  street lines and its clean-up), `patchwork.ts` (patches between
  fixed lines, fabrics laid over them, lot lines recovered where `network.ts` finds none), `plot-frame.ts`
  (outlines drawn in a straight plot's own frame).
- Tests: `tests/citygen/T558-haussmann-terrace.test.ts` (invariants and rules), `tests/citygen/T558-fingerprint.test.ts`
  (the merge gate). Phase 1's `T556-morphology.test.ts` (registry list) and `T556-import.city.test.ts` (driving
  side for `gb`) take the two new built morphologies.

## Design

Both morphologies lay out streets the same way (`patchwork.ts`, `planar.ts`):

1. **Fixed lines** divide the area: the frame (a street 15 m outside the area, so the area is a window on a
   fabric that runs on, as a reference area is, not a town with a ring road), and the morphology's main lines.
2. **Patches** are the faces of the fixed lines. Each takes a **fabric**: rows along a direction, cross streets
   every so far along each band between rows, square or leaning; a share of bands starts its cross streets
   afresh (`stagger`: Ts, not crossings). Patches can share a fabric, so that its streets run on across a
   fixed line.
3. **Overlay and clean-up**: all lines are planarised (crossings become junctions); short pieces collapse (a
   junction on one fixed line may slide along it); crossings left are removed; streets meeting at under 20°, or
   running alongside another nearer than their clearances, go (no lot fits there); faces with no lot, or too
   small or narrow, merge with a neighbour (where a street not their own grazes them, only that one goes);
   kinks left by removed junctions are straightened.
4. **Lots** where `network.ts` finds none (a face it cannot offset cleanly): the lot line pulled back by 0-6 m,
   or plain mitres, used only if simple, inside the face and clear of every street.

**Haussmann.** Fixed lines: a star (a round place, its ring a boulevard; `arms` boulevards out of it, an arm
that would leave the area within 30 m of a corner runs into the corner) and one boulevard crossing elsewhere,
drawn again while it would leave a patch under 4,000 m². Each patch's fabric runs along its longest boulevard,
rows at whole `blockDepth` (68 m) spacings from it (none runs alongside it); patches along the same boulevard
share the fabric, so their cross streets cross it (four-way), the others meet it in Ts. Cross streets every
`blockLength` (220 m), leaning up to ±0.35 × `irregularity`. Boulevard lot lines at half `boulevardWidth`;
corners cut (pans coupés). Perimeter plots (9-20 m frontage, 26 m deep, shallower where the block asks; small awkward
ilots up to 3,000 m² built over whole, as the flatirons at the boulevards' sharp ends). A middle plot's building
is a 14 m body on the street, a wing along one party wall and a rear body across the back round a light court
of 4 m or more that meets the neighbour's (the courts of 1884: 30 m², 4 m across; the wings alternate so two
courts close into one); on a shallow plot a U or an L open to the back. Five to seven storeys on the boulevards
(shops below), four to seven on the streets, under a zinc or slate mansard or a flat roof (3:2): the 1859/1884
cornice caps would give one height per street, but both references mix heights and flat roofs, so the
references win. The place (radius 32 m) is a square with trees; boulevards carry tree rows every 6 m.

**UK terraces.** Fixed lines: the frame, one or two main roads (collectors) through the middle third, the second
at 30-60° to the first, and `estates` older lanes (local) from a point each way to the first line they meet (a
T). Each patch is an estate laid out on its own: terrace streets square to one of its sides (a main road's more
often) or along it, `period` = 2 × (6.5 + `plotDepth`) + 7 m apart (two rows back to back, a 7 m alley
between), cross streets every `terraceLength` + 16 m, 85 % staggered. Plots front terrace streets, cross streets
and main roads (4.6-5.4 m frontage, 21 m deep). Houses: two or three storeys (the references average 2.8 on
their terraces), behind a 2.5 m front garden on 75 % of streets, main body 8.5 m across the plot, a paired rear outrigger 2.9 × 5.5 m, a yard of 3 m (10 ft) or more;
the main roads are shopping parades, the terraces' ends on cross streets a share of corner shops and pubs.
Slate gabled roofs, red and buff brick, built 1870-1914. `deadEnds` (default 0.2) cuts a share of terrace
streets short of their patch's edge. `works` (0.3) of the compact small blocks (600-3,000 m², no longer than
three times their width) are built over whole as a works, a depot or a board school, as the references' large
footprints among the terraces (building role `works`, added to `types.ts`).

## Sources (dimensions)

- Haussmann: Wikipedia, *Haussmann's renovation of Paris* (boulevards 30 m and more, places, ilots); techno-science
  / *Règlements d'urbanisme de Paris* (1859: cornice 20 m on streets over 20 m wide, 17.55-18 m on 9.75-20 m;
  1884: courts 30 m² and 4 m across, mansard within a 45° gabarit). Measured on the references: paris-8e and
  paris-17e (TASK-562).
- Terraces: Wikipedia, *Byelaw terraced house* and *Terraced houses in the United Kingdom* (Public Health Act 1875
  and model by-laws 1877: streets 36 ft (11 m), rear open space 150 sq ft, yards 10 ft deep; back alleys; houses
  15-17 ft (4.5-5.2 m) wide); measured on leeds-harehills and london-walthamstow (TASK-562).

## Gate (TASK-562 targets, seeds 1 and 2, the references' side: 600 m Haussmann, 500 m terraces)

Metrics inside the reference range; core metrics (block area p50, junctions/km², plot area p50, footprint area
p50, ground coverage, attached share) must all pass. `tests/citygen/T558-fingerprint.test.ts` holds the gate for
seeds 1 and 2.

| town | phase-1 draft (start of the resume) | after reference-first | after judge round 1 (merged) |
| --- | --- | --- | --- |
| Haussmann seed 1 | 15/21; failed junctions/km² 200 (core), compactness 0.754, street km 27.1, 4-way 0.403, φ 0.672, courtyard share 0 | 20/21 (courtyard 0.667) | 20/21 (φ 0.683) |
| Haussmann seed 2 | 14/21; failed block area 6,242 (core), junctions 180.6 (core), compactness, street km 25.8, 4-way 0.415, plot coverage 0.432, courtyard 0 | 20/21 (φ 0.709) | 18/21 (compactness 0.721, 4-way 0.349, φ 0.804) |
| Haussmann seeds 3-6 | | 19/21, 21/21 (3-4) | 20/21 each (φ) |
| UK terraces seed 1 | 16/20; failed dead-end share 0, 4-way 0.778, φ 0.996, street distance 6.50 | 19/20 (φ 0.767) | 20/20 |
| UK terraces seed 2 | 17/20; failed dead-end share, 4-way, φ | 19/20 (compactness 0.694) | 19/20 (compactness 0.719) |
| UK terraces seeds 3-4 | | | 20/20 each |

Every core metric passes on every seed listed. Haussmann's φ (orientation order, 0.68-0.80 against 0.43-0.65)
is the one metric failing on most seeds; see Parked.

## Judge (TASK-563, 3 runs × 2 seeds × each reference)

Round 1: three runs per pair on the reference-first build; round 2: one run per pair after the fixes below
(Codex kept to what the gate needs). Similarity is the rubric's mean (1-5); the judge picked the reference in
every run of both rounds (confidence 96-99).

| pair | round 1 similarity | round 2 similarity |
| --- | --- | --- |
| paris-8e / Haussmann seed 1 | 3.22 | 3.33 |
| paris-8e / Haussmann seed 2 | 3.22 | 3.44 |
| paris-17e / Haussmann seed 1 | 3.22 | 3.22 |
| paris-17e / Haussmann seed 2 | 3.22 | 3.44 |
| leeds-harehills / terraces seed 1 | 2.56 | 2.78 |
| leeds-harehills / terraces seed 2 | 2.78 | 2.67 |
| london-walthamstow / terraces seed 1 | 3.11 | 3.22 |
| london-walthamstow / terraces seed 2 | 3.11 | 3.33 |

Rubric medians that moved: Haussmann coverage 3 → 4, heights 3 → 4; terraces heights 3 → 4, coverage 3 → 2.5.

Fixed after round 1 (findings from two runs or more, geometry or tag rules):

- Haussmann blocks too small (8 runs: 8,568 against 13,570 m² mean): `blockLength` 170 → 220 m.
- Haussmann place too large (6 runs: 105 m across against 25-30 m): `placeRadius` 45 → 32 m (the test's
  place now needs 8 sides or more, not 12).
- Haussmann coverage low (5 runs: 44-46 % against 52-53 %): street body 12 → 14 m deep.
- Haussmann grain too uniform (5 runs; frontage 18 against 15 m): plot frontage from 9 m (was 12).
- Haussmann heights uniform at 5-6 and all mansards (4 + 3 runs): four to seven storeys per building, mansard
  or flat roofs 3:2.
- Haussmann green strips inside blocks (4 runs): no planted courtyards; boulevard trees every 6 m (was 8; the
  tree density target still holds).
- Terraces dead ends too few (6 runs: 3-5 against 14): `deadEnds` 0 → 0.2 (dead-end share 0.04-0.11).
- Terraces too low (5 runs: 2.1 against 2.84 storeys): two or three storeys.
- Terraces with no large footprints (5 + 4 runs): a share of compact small blocks built over as works or
  schools (2-5 per 0.25 km²).

## Lead review of PR 176

The gate did not catch two visible defects; both are fixed, with tests, and seeds 1-6 of both
morphologies were scanned for the like (no footprint over 1,200 m² outside the works' sheds, no convex
roofed body over 25 m wide, no row house under 7 m deep).

- **Haussmann, a pyramid over a wedge at the place**: a small ilot was one footprint whose mansard rose to a
  point. A small ilot is now built round its edge in bodies of a house's size (450 m², 18 m), wall to wall,
  and bodies standing inside give way to courts; any building over 1,200 m² (about 1.5 times the
  references' 90th footprint percentile, 555 m² in the 17e and 818 m² in the 8e), or a convex one wider than
  25 m, is cut into bodies along party walls (`bodies.ts`).
- **Terraces, a triangle's thin rim and a hook**: plots 10.5 m deep (half a narrow strip) took houses 5 m
  deep behind a garden and a yard; a dead-end street's stub poked 30 m into the block and the houses wrapped
  its head; corner plots at sharp corners ran 85-93 m along both streets as one bent house. Now a row house
  is 7 m deep or more (the garden goes first, else the plot stays a yard); a corner plot with more than 75 m
  of frontage stays a yard; a dead-end stub under 45 m is cut back to its junction; works are cut into sheds
  of one roof each (1,200 m², 25 m).

Before and after crops: `D:/cityflows-wt/558-shots/review/`. The gate is unchanged (the table above).

## After TASK-561 (greenery) merged

Both morphologies take `GREEN_FORMS` (TASK-561), the terraces without `yard-trees` (the references map next to
no garden trees: Harehills 0, Walthamstow 76 a km², most on streets; the yard trees came to 250-900 a km²) and
with street trees every 24 m. Three small changes in `greenery.ts` (TASK-561's file): a street's crown is
drawn no larger than the sidewalk beyond its kerb bays leaves (Haussmann's parked boulevards had lost every
row: 28 trees a km² against 814-1,356); a median row skips ground inside a lot (faces whose lot
`patchwork.ts` recovered); a works is driven into as a garage is (no street tree at its gate). The gate is
unchanged.

## Parked

Judge findings reported by two runs or more that were not fixed, with the reason:

- **Haussmann orientation order (φ) too high** (0.68-0.80 against at most 0.65; one judge run). Two attempts:
  `irregularity` 0.9 (φ unchanged, four-way share fell out of range on seed 4) and `blockLength` 200 (φ
  unchanged, courtyard share and trees fell out). The fabric's two families dominate; the references add short
  angled connectors and offset streets. Needs a rule for connectors (a later task); left at 0.5 and 220.
- **Haussmann repeated identical courts and modules** (the judge: rows of similar rectangular slots, 5-10 alike).
  Plot frontage now 9-20 m and heights vary per building; per-plot variety of the court shape (irregular courts,
  rear buildings, plots without frontage, 12 % in the references) is not built. Parked: it needs a second court
  form in the footprint rules.
- **Haussmann street trees in side streets**: side-street trees belong to `greenery.ts` (not this task's
  files). Parking: both morphologies now take TASK-560's presets (merged from main): kerb parking and
  basements in Paris (parking area share 2.5-5.3 %), kerb parking on terrace streets; the terraces' lots and
  garages go on vacant plots, and the generated terraces leave none, so the judge's parking compounds and
  rear-lane garages are still missing (parking area share 0).
- **UK block size**: the references disagree (Harehills' back-to-back strips, median 4,020 m², against
  Walthamstow's 15,930 m²); the generated median (5,300-7,500 m²) lies between, inside the target range. Not
  changed.
- **UK junction density and orientation order against Walthamstow** (42 against 32 junctions per 0.25 km²; φ
  0.77 against 0.49): inside the target range, which Harehills (192/km², φ 0.64) widens. Not changed.
- **UK parking compounds, garages along back lanes and the park** (Harehills: 7.4 % parking, 24 % park): the
  window's particular contents, not terrace rules; parking forms and parks belong to `parking.ts` and
  `greenery.ts`.
- **UK back-to-backs**: Harehills' rows are back-to-back houses (14 m plots, no yard, no alley). Not built; the
  morphology builds through terraces with alleys (`alleys` off gives rows back to back with yards). A
  `backToBack` form is an owner question.
- From the build: lots on concave faces fall back to mitred offsets (`patchwork.ts`); `parcels.ts` fans plots
  at acute corners (Haussmann builds such ilots whole); `zone` widens boulevard lot lines itself (a per-street
  clearance in `network.ts` would be cleaner); alleys keep `network.ts`'s 3.5 m clearance per side (7 m lot to
  lot; by-law alleys 3-4.5 m); ginnels are not modelled; the frame street runs 15 m outside the area;
  Haussmann uses country `de` (no `fr` driving profile asked for); the capture writes `meta.kind` where the
  judge reads `meta.source` (worked around with a copy for the judge; TASK-562/563 files).

## Evidence

Screenshots in `D:/cityflows-wt/558-shots`: `round1/` and `round2/` hold reference-against-generated sheets
(figure-ground, map, oblique, street) for each morphology, `series2/` the generated views after the fixes,
`lab-*.jpg` the Generation lab (oblique and top, seed 1). Capture series in `D:/cityflows-wt/558-series`
(round 1) and `558-series2` (round 2); judge verdicts in `D:/cityflows-wt/558-judge/round1` and `round2`.
