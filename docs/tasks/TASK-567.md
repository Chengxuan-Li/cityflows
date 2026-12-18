# TASK-567 — Generation lab round 2: microdistrict, HDB estate, Eixample

Status: built 2026-12-17 on `task/567-estates` (Claude subagent for the lead), from main 6e328b1e, under the
round-2 rules (`D:/cityflows-wt/round2-common.md`): gate on seeds 1 and 2, one judge run a pair before and
after, seeds 1-6 looked at.

## In scope

`src/citygen/morphology/superblock.ts`, `gated.ts`, `estate.ts`, `grid.ts` (the Eixample preset only),
`tests/citygen/T557-superblock-gated.test.ts`. Extra file: `dev/reference/gate.ts` (565's; a preset is
checked against its own targets, `<morphology>/<preset slug>`, when they exist, and `--targets <key>`
overrides; needed to gate the Eixample against the superilla's targets). `parking-presets.ts` is unchanged:
the parking shares stay in range (below).

Extra file after merging main ab0af029 (565): `src/importers/osm/places.ts`. Three city tests crashed on
the gated estate (T556 import, T561 greenery import, T565 access) in `layoutSnap`: a multi-storey car park's
centre lay exactly the nearest distance from a lane along an axis, whose index box has no height, and the box
search round the point at that distance rounded one ulp short and found nothing. The search reach is now the
nearest distance plus 1e-6 m. The greenery's prediction (`greenery-ground.ts`) was not at fault. Gate after
the merge: `gate-after-merge.txt` (gated, microdistrict, superilla and Eixample all pass, core 6/6).

## Moscow microdistrict (`superblock`, preset `Microdistrict`)

Reference: Cheryomushki (fixtures/reference, `moscow-cheryomushki`): 169 buildings a km², footprint p50 662 m²,
coverage 0.14, storeys p50 4 (p90 13), attached 0.04; khrushchyovka rows 60-120 m long, 12 m deep, in groups of
two to four with a yard between groups; schools and kindergartens in their own grounds (typical projects: the
school an H or Π of 3-4 storeys, about 50-70 m, the kindergarten an H or Π of two storeys, about 40 m).

The microdistrict is now drawn whole, once per estate (`planOnce` in `estate.ts`), each building then given to
the plot it lies in (`onPlot`):

- **Lines vary** (`vary`, 0.15): each interior grid line shifts by up to 15 % of the pitch, so microdistricts
  differ in size; the cross of service roads is drawn per estate (`crossShift` 0.2, kept 20 m from the gates and
  40 m from the loop's corners), so courts differ too.
- **Along the avenues**, 15 m behind the lot line, 11-14 m deep: at each corner an **L block** turning the
  corner (`cornerShare` 0.75; arms 40-90 m), then per side a **U block** (70-110 m, wings up to 24 m), a long
  slab (90-150 m, the tall one) or slabs cut to 60-120 m with 18 m fire gaps; gates and their spurs kept clear;
  a shop pavilion (30-42 × 20 m) on the south side.
- **Courts**: the school's (the largest court) holds an H (52 × 66 m, wings 14) or Π (72 × 44) school near its
  middle; a park court; two housing courts with **groups of rows** (`groupRows`): groups of 1-4 rows (weights
  0.15/0.4/0.3/0.15), rows 30 m apart in a group (sun: 2 × five storeys of 3 m), 30-46 m yards between groups,
  1-2 slabs a row staggered, 18 m between ends; each court's rows **turned** off the grid by its own draw
  (`turn` 0.5: 15-45°, or ±90°); a kindergarten (H 36 × 40 or Π 44 × 30) in a corner of one housing court (and
  of the school's court where it is over 24,000 m²); garage rows (30-48 × 6 m), a boiler house (12 × 9) and a
  substation (6 × 4.5) along court edges.
- Retried from 557: corner-turning slabs (done, L blocks); 100-200 m complexes (the U blocks and long slabs).
- Point towers along the avenues were tried and removed: they cut the plot frontage p50 to 88 m (< 100).

## Singapore HDB estate (`gated`, default)

References: Punggol and Sengkang (`singapore-punggol`, `singapore-sengkang`): about 190 buildings a km²,
footprint p50 760-990 m², short side 27-35 m, storeys p10 4-5, street distance p50 22-25 m, junctions 97-127 a
km², multi-storey car parks at precinct edges, hawker centres and community clubs as low broad blocks.
Carriageway separations measured on the references' OSM (dual carriageways, centreline to centreline): p50
about 9 m (6-15); generated was 16.

- **Roads to the references' widths**: corridor median 16 → 10 m, slip legs 40 → 25 m (`median`, `slip`
  defaults; the condominium keeps 16/40 in its preset).
- **Access roads differ** (`access` in `EstateSpec`, drawn per precinct, weights loop 0.2 / spur 0.35 / U 0.25
  / through 0.2): the loop with two gates, a spur (a dead end in to the car park), a U in and out of one street,
  or a road through; from a minor street where the precinct has one. Retried from 557 (parked: "the same access
  loop in 16 precincts").
- **Each precinct drawn whole** (`precinctPlan`): the **multi-storey car park** (60 × 32 m, else 48 × 30 or 36
  × 30) by the access road's end; in one precinct of each neighbourhood (the precincts between two corridors)
  the **neighbourhood centre**: a hawker centre (44 × 34), a row of shops (56 × 16), a community club (46 × 30),
  low and broad (`centres` toggle). Retried from 557 (parked: "low broad buildings").
- **Blocks along the streets**, 14 m behind the lot line (`roadSetback` 9 → 14: URA's 7.5 m road buffer plus
  the planting and covered-walkway strip; street distance p50 now 22 m as the references'), 22-26 m deep, cut
  around the access roads and the car park with the 18 m fire gap (`blockGap` 14 → 18) kept across the roads
  too, some linked by a shared lift core (`linked` 0.6); a side in five lined with point blocks (cross plans)
  instead; on a loop the band stays clear of the loop road.
- **Inside**: a playground lawn (40 × 30 m) and a precinct pavilion (14 × 10), then point blocks (65 %) or slab
  rows slid along each row to the first clear place.
- **Line jitter** (`vary` 0.15) as the microdistrict.

## Eixample (`grid`, preset `Eixample`)

Decision: a thin alias of the superilla generator without the calmed streets (`eixample: 1`): the grid's
`Eixample` preset builds the superilla's ctx (`variant 0`, `calmed 0`, block pitch from `blockLength` 133 m)
and delegates streets, zoning and footprints to `superblock.build`; parking and greenery stay the grid's rows.
Plots 8-19 m frontage (the superilla's 7-16 widened after the judge's grain finding, two runs: Barcelona's
footprints average about 365 m², the alias's 245; footprint p50 now 270-300 m², in both target ranges), 28 m
deep, houses 24 m deep, 3-9 storeys, 15 m chamfers.
Why: the Eixample *is* Cerdà's grid that the superilla recalibrated (133.3 m pitch, 20 m streets, 15 m
chamfers, passatges, built-over interiors); recalibrating the grid's own generator would duplicate that work
and still miss the passatges and the light wells. Against the Barcelona targets (the superilla's) it goes from
10/21 and 11/21 (core 3/6) to 19/21 and 20/21 (core 6/6); against the grid's own targets from 17/21 (core 4/6)
to 19/21 and 20/21 (core 6/6).

### Passatge share (lead review of PR 178)

The alias first inherited the superilla's passatge share 0.6 and dead-end share 0.35: about half the blocks
split, several with comb or E-shaped buildings along dead ends. Measured in the two Barcelona references: the
faces of the named grid streets (ways named Passatge left out), interior blocks of at least 2,000 m², and in
each an open-air internal street (block-street class or service) or a way named Passatge at least 15 m long;
garden paths through building passages, tunnels and garage ramps are not passatges. Sant Antoni 2 of 29
blocks (Passatge de Sant Antoni Abat through, Pere Calders a dead end), Poblenou 5 of 21 (Masoliver, Ferrer i
Vidal, Caminal, Passatget and Cantí, Pere Ripoll and Bosch i Labrús, all through): 7 of 50, 0.14, one dead end
in seven. With edge blocks too: 3 of 56 and 14 of 48. Counting every internal footway instead gives 0.31 and
0.48, nearly all of it interior-garden paths.

Attempt 1, the measured 0.15 and 0.15: both seeds fail a core measure against both target sets. Barcelona's:
junctions 83-91 a km² (< 103); the reference counts each OSM node of degree 3 or more, and many crossings are
mapped as several nodes (merged within 30 m, Sant Antoni has 91 a km² and Poblenou 108, not 128 and 158). The
US grid's: median face 17,400 m² (> 14,500). Attempt 2, the least share that passes: 0.35 passes seed 2 only,
0.4 passes Barcelona's targets but not the grid's block area on seed 2, 0.45 passes both on both seeds. The
preset sets 0.45 and dead ends 0.15 (`EIXAMPLE_PASSATGES`, `EIXAMPLE_DEAD_ENDS` in `grid.ts`); the
superilla keeps 0.6 and 0.35. Seeds 1-6 show 1-3 dead-end combs per 16 blocks. Files:
`gate-eixample-passatges.txt` (0.15), `gate-eixample-final.txt` (0.45), `sheet-eixample-figure-ground.png`,
`sheet-eixample-oblique-a.png`, `scan-grid-eixample-figure-ground-s1-6.png` (0.6 sheets: `*-p060.png`).

## Parking (goal 4)

| | before s1 / s2 | after s1 / s2 | range |
| --- | --- | --- | --- |
| Microdistrict | 0.003 / 0.003 | 0.006 / 0.004 | 0-0.131 |
| HDB | 0.098 / 0.105 | 0.075 / 0.078 | 0-0.145 |
| Eixample | 0.042 / 0.043 | 0.018 / 0.018 | 0-0.165 |

## Gate (fingerprints, seeds 1 and 2; core: block area, junctions, plot area, footprint, coverage, attached)

Files: `D:/cityflows-wt/567-shots/gate-before.txt`, `gate-after.txt`, `gate-after-eixample-vs-superilla.txt`;
the Eixample rows are from `gate-eixample-final.txt` (passatge share 0.45).

| morphology (targets) | before s1 / s2 | after s1 / s2 | after, what fails |
| --- | --- | --- | --- |
| Microdistrict (`superblock/microdistrict`) | 19/21, 19/21, core 6/6 | 19/21, 19/21, core 6/6 | four-way share 0.14 / 0.13 (< 0.22), trees |
| HDB (`gated`) | 18/21, 18/21, core 6/6 | 19/21, 18/21, core 6/6 | orientation order 0.998, trees; s2 plot frontage 114.9 (> 110.5) |
| Eixample (`grid`) | 17/21, 17/21, core 4/6 | 20/21, 19/21, core 6/6 | four-way share 0.26 / 0.27 (< 0.41, the US grids'); s2 plot coverage 0.71 (> 0.64) |
| Eixample (`superblock`, Barcelona) | 10/21, 11/21, core 3/6 | 19/21, 19/21, core 6/6 | trees 439 / 453 (< 1,172, see TASK-557); dead ends 0.028 / 0.013 (< 0.063) |

HDB seeds 3 and 4 (not gated): 19/21 and 17/21 (seed 4: block area p50 14,600 m² and compactness, few median
strips on that seed's corridors). Microdistrict seeds 3 and 4: 19/21 each.

## Judge (one run a pair, seed 1, `gpt-6.3-astra` medium)

Before: the main snapshot 6e328b1e's generator (`D:/cityflows-wt/567-shots/judge-before`), after: this branch
(`judge-after`). The judge picked the reference every time, at 98-99 confidence, before and after.

| pair | similarity before | after |
| --- | --- | --- |
| Moscow Cheryomushki vs microdistrict | 2.56 | 3.00 |
| Singapore Punggol vs HDB | 3.00 | 3.11 |
| Singapore Sengkang vs HDB | 2.78 | 2.67 |
| Barcelona Sant Antoni vs Eixample | 2.78 | 3.22 |
| Barcelona Poblenou vs Eixample | 3.00 | 3.11 |

Rubric medians after (microdistrict / Punggol / Sengkang / Sant Antoni / Poblenou): street pattern 2/2/2/3/3,
block size 2/2/2/4/3, grain 4/3/2/3/3, coverage 4/4/3/3/3, heights 3/4/3/3/3, street wall 3/3/3/4/4, parking
3/4/3/3/4, greenery 3/3/3/3/2, character 3/3/3/3/3. The after runs on the Eixample were made with 7-16 m
frontages, before the grain change above.

Findings reported by two runs after:

- HDB building alignments on two axes (orientation order 0.998 vs 0.643): two attempts, parked (below).
- Eixample footprints smaller than Barcelona's (245 vs 365 m² mean): fixed, frontages 8-19 m.
- Eixample pitched roofs in the references, flat in generated: roofs are `style.ts` (568's); not here.
- Eixample street distance 6.5-10.5 m vs 3-14 m: the facades stand on Cerdà's building line by rule (the
  superilla's, accepted in TASK-557); kept.

Before-run findings this task fixed: the repeated 16 square groups with one 60 × 32 m box and two towers each
(HDB: access roads, plans and centres now differ per precinct); the junction's corner islands (slips 40 → 25 m,
median 16 → 10 m); separate slabs only (microdistrict: L and U blocks); Eixample blocks of 17,420 m² and
courtyard share (now the superilla's 133 m pitch with passatges).

## Parked

- **HDB orientation** (judge 2 runs; gate orientation order 0.998): attempt 1 turned the slab rows inside a
  precinct off the grid; inside the ring of street blocks there is no room (0-1 interior buildings a town), so
  nothing changed. Attempt 2 set a quarter of the precincts in turned rows over the whole precinct: turned rows
  cannot keep clear of the access road and the car park on a 180 m precinct, 2-4 slabs were left in each, and
  those precincts became the empty lawns the brief asked to remove. Both reverted. Curved and oblique streets
  (`network.ts`, 565's) are the way to this measure.
- **Microdistrict four-way share** (0.13-0.14 < 0.22, as TASK-557): T junctions at the median openings; fewer
  openings drop the junction density below its range, through service roads add dead ends. Unchanged.
- **Trees** (Moscow and Singapore references map 3-16 trees a km²; superilla trees): 565's greenery rules.
- **Sengkang similarity** fell 2.78 → 2.67 (one run each, within a run's spread): its findings are the 
  orientation above, the lanes per carriageway (two-way roles only in `network.ts`) and the paths network (no
  footpaths in the generator).
- Seeds 1-6 looked at (`scan-*-figure-ground-s1-6.png`): no giant footprints, slivers, wrapped buildings or
  overlaps; HDB precincts on loops keep thinner bands (12 m least) where the loop runs close to the street;
  some microdistrict courts are wide and open (the park court and the school's), coverage 0.11-0.12 in range.

## Owner questions (each with the recommended default)

- The grid's sliders that the Eixample alias ignores (block width, avenue every n, alleys, blocks of rows,
  setback, rear wings, coverage, park share): hide them when `eixample` is on (a visibility rule in the lab's
  ParamSpec, 565's files). Default: leave them visible for now, the preset's help says it is the superilla's.
- The Eixample uses the grid's US brick apartments style: give it the superilla's Barcelona style. Default:
  yes, in a follow-up (style rows are 568's this round).
- HDB median 10 m and slips 25 m now; the condominium preset keeps 16 / 40. Default: keep.

## Screenshots (`D:/cityflows-wt/567-shots`)

- Reference vs before vs after, seeds 1 and 2: `sheet-microdistrict-figure-ground.png`,
  `sheet-microdistrict-oblique-a.png`, `sheet-hdb-figure-ground.png`, `sheet-hdb-oblique-a.png`,
  `sheet-eixample-figure-ground.png`, `sheet-eixample-oblique-a.png`.
- Seeds 1-6 after: `scan-superblock-microdistrict-figure-ground-s1-6.png`, `scan-gated-figure-ground-s1-6.png`,
  `scan-grid-eixample-figure-ground-s1-6.png`; series in `series-before`, `series-after`.
- Lab: `lab-hdb-s1.jpg` (HDB at 600 m, 19/21, passes), `lab-eixample-s1.jpg` (19/21, passes).
