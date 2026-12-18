# TASK-568 — Generation lab round 2: Japanese presets, UK estates and back-to-backs, Haussmann orientation

Status: built 2026-12-17 on `task/568-japan-uk` from `main` at `6e328b1e`, main merged in at `ab0af029`
(TASK-565) (Claude subagent for the lead, round 2 of the Generation lab; rules shared with TASK-565 to 567 in
the lead's round-2 brief).

**Goal.** Four morphologies of TASK-558/559 brought nearer their references, keeping the gate:

1. Japanese: less regular, with two presets that have their own targets: `Tokyo residential` (default;
   Suginami) and `Kyoto machiya` (Nishijin).
2. UK post-war: slabs longer and joined (L shapes, linked rows), garage courts kept.
3. UK terraces: a `backToBack` parameter and a `Leeds back-to-back` preset; the default stays through
   terraces.
4. Haussmann: street orientation order (0.68-0.80 at seeds 1-3) towards the target (at most 0.65) with
   short angled connector streets; two attempts.

## In scope

- `src/citygen/morphology/japanese.ts`, `uk-postwar.ts`, `uk-terrace.ts`, `haussmann.ts`.
- Tests: `tests/citygen/T558-haussmann-terrace.test.ts`, `T558-fingerprint.test.ts`,
  `T559-postwar-japanese.test.ts`, `T559-fingerprint.city.test.ts`, `tests/importers/T562-references.city.test.ts`.

Files outside this task's ownership, kept minimal (TASK-565 owns them):

- `fixtures/reference/manifest.json`: `kyoto-nishijin` gets `"targets": "japanese/kyoto-machiya"`, so the
  Kyoto preset has its own targets and `japanese` is Suginami's alone. `fixtures/reference/targets.json`
  measured again with `dev/reference/measure.ts`.
- `src/importers/reference/targets.ts`: `tree.perKm2` unreliable for `japanese` (Suginami maps no tree, a
  range of 0-0).
- `dev/reference/gate.ts`: a preset is checked against its own key (`<id>/<preset slug>`) where it has one,
  else against the morphology's.
- `src/citygen/morphology/parcels.ts` (TASK-566's): none now. This branch's one-line yard guard was dropped
  when TASK-566 landed with its own ("a block's yard is dropped wherever a plot reaches into it").
- `src/citygen/morphology/greenery.ts` (TASK-565's), `importerPlaces`: land with no footprint of a use on it
  is a place of the land's use, as the importer makes it (`footprintCoverage`). Garden sheds shifted the UK
  terrace style draws so that a works block at seed 2 drew only school tags; its residential lot became an
  importer place that the prediction lacked (T565-access: 90 against 91). Land under half a person or job (TASK-566's
  3 m² sprawl sliver at seed 1) makes no place there either, as the importer rounds it away.

## Japanese

### Tokyo residential (default; `tokyo-suginami`)

- **Streets (`fieldNet`).** The area was farmland built over field by field in the 1920s-60s, each field
  laid out on its own: a bending main road and a two-lane street, `fields` old farm roads wandering between
  them, and in each patch between those, lanes at the patch's own angle about two plot depths apart
  (`laneSpacing` 48 m), short cross lanes at staggered places (`crossSpacing` 92 m), some stopping short
  (`deadEnds` 25 %). Junctions jog (`jog` up to 4 m) and lanes bend (`irregularity`).
- **Roji.** Faces wider than 52 m and larger than 2,500 m² get an alley down the middle, through or stopping
  18-24 m short of the far street (`rojiThrough`).
- **Narrow clearances.** Lot lines 4 m from a street's centre, 2.5 m from a lane's and 2 m from an alley's:
  the 4 m road of Building Standards Act art. 42 and the 2 m setback from an older narrow road's centre
  (art. 42-2).
- **Plots** reach the block's middle (up to twice the plot depth). On them detached houses 0.5 m or more
  from the side lines (Civil Code art. 234), pencil pairs (two houses 4-6 m wide on a split lot) where a
  mini-development would not fit, small apartment blocks on the wider plots, corner shops.
- **Shrine and temple.** A temple hall (20 × 16 m) placed where its precinct fits it, 8 m in from the lot
  line, else a shrine (11 × 8 m, 5 m in); one or two sacred buildings in all.
- **School.** A school on a block of 6,000-16,000 m² (Suginami's elementary schools: 8,000-15,000 m²):
  a bar 26-72 × 14 m along an edge of 30 m or more, and a gym of 30 × 20 m.

### Kyoto machiya (preset; `kyoto-nishijin`)

- **Streets (`kyotoGrid`).** Hideyoshi's 1590 reform cut the old square blocks into long ones (tanzaku):
  rows about 58 m apart, cross streets 200 m, 40 % of them offset from band to band (T junctions). The
  row street nearest a random line is the main road (as Imadegawa-dori is). Streets 4-4.5 ken wide, so the
  lot line is 4 m from the centre.
- **Roji.** Into the blocks every 25-45 m (`alleyShare` 0.8), 30 % through, the others stopping 18-24 m
  short of the far street.
- **Machiya** (55 % of the plots): a front row house wall to wall (9-13 m deep, frontage 6-9 m), a garden of
  2-3.5 m (tsuboniwa) and a rear room or storehouse (kura) 4-6.5 m deep across the plot behind it, 0.5 m
  from the lines. Detached houses get a rear room too.

## UK post-war (`uk-postwar`; `london-thamesmead`, `london-aylesbury`)

- **Slabs.** `slabLength` 70 → 110 m (Aylesbury's deck-access slabs run 100-200 m). Half of the slabs and
  deck-access maisonette blocks (`turnShare` 0.5) turn a corner in an L: a wing 30-50 % of the block's
  length, square to it at one end, joined at the deck (Aylesbury's and Thamesmead's blocks run on round
  corners). Each of the four L orientations is tried before a straight block. Maisonette blocks up to 72 m
  (were 48).
- **Linked rows.** Half of the neighbouring pairs of square rows (`linkShare` 0.5) are joined at their far
  ends by a link block 8 m deep across the footpath between them, a court open to the road (Thamesmead's
  linked terraces).
- **Garage courts** unchanged.
- **Footpaths** (`footpaths`, on; TASK-565's `footway`, which bounds no block): between two neighbouring closes
  off the same road, a path leaves the road midway and runs on beside them, square to the road, until it
  meets the next street (a close from the other side, or a road), at most 220 m, 7 m from every other street.
  The estate layout keeps buildings 2 m off a path (towers and slabs 4 m). About 0.4-1.3 km a km² at seeds
  1-3, against 13-19 km of paths a km² in the references (which map every path across the grounds; the
  judge's finding, "paths through the green ... against none"): a first network, not the whole of it.
  Plan: `D:/cityflows-wt/568-shots/uk-postwar-footpaths-plan.png`.

## UK terraces (`uk-terrace`; `london-walthamstow`, `leeds-harehills`)

- **`backToBack`** (toggle, default off; alleys off when on). A whole row is one plot; pairs of houses one
  room deep (`houseDepth` 4.5 m), back to back across the row's middle under one roof, 4.5-5 m wide
  (`frontageMin`/`Max`), no yard, a front garden each. A pair is one outline, as Harehills is mapped (its
  footprints' median, 43 m², is a pair's 4.5 × 9 m). A row deep enough for two lines of pairs and their
  gardens takes two. Where a skewed or tapering lot cuts the line, a pair moves up to 4 m off it; a pair
  that loses more than a quarter of its outline to the lot's edge is left out. Rows step 0.7 m in
  stagger (`B2B_STAGGER`).
- **`parks`** (0-0.4, default 0): whole estates of 8,000 m² or more left as recreation grounds, largest first,
  up to this share of the area: open grass, not a park with tree rows (Harehills' are mapped without trees;
  as parks they took 150-390 trees a km² against the references' 0-95).
- **`sheds`** (0-1, default 0.2): a garden shed (3.6 × 4.2 m, one storey, felt roof) at the back fence of a
  middle plot, on the side away from the outrigger, at least 1 m from the house.
- **`Leeds back-to-back`** preset: Harehills 1890-1909: streets about every 31 m (`plotDepth` 9 m, a 4.5 m
  front garden), rows up to 140 m, dead ends 0.7, three estates, recreation grounds 30 %, trees every 40 m.
- **Targets.** The Leeds preset and the default share the `uk-terrace` targets (Walthamstow and Harehills).
  A split (Harehills alone for the preset, Walthamstow alone for the default) was tried and undone: the
  default cannot meet Walthamstow's block area alone (6-11k m² against 12.7-19.9k; see Parked).

## Haussmann (`haussmann`; `paris-8e`, `paris-17e`)

- **Connectors** (`connectors` 0.7): short angled streets across the fabric's bands, the passages and older
  lanes the percements left (in the 8e rue de Miromesnil's and rue de la Bienfaisance's turns, the angled
  streets of the Batignolles in the 17e). Each band of a patch, the open ones at its edges too, takes
  about 0.7 of a street per cross-street spacing of its length: from a row (or the patch's edge) to the
  next row 35-45° off the cross streets, running on over the next band a third of the time, 30 m or more
  from the band's cross streets and from other connectors where it meets a row, and whole inside the
  patch. Their own random stream, so the fabric is unchanged by them.
- `blockLength` 220 → 250 m: the connectors cut the blocks, and median block area fell under its core range at
  220.
- Attempt 1 (one connector in some whole bands only) moved the order little (seed 2: 0.80 → 0.78).
  Attempt 2 (per length, open bands too): 0.68/0.80/0.74 → 0.65/0.72/0.71 at seeds 1-3. Target met on
  seed 1 only; parked.

## Found by TASK-565 (lead, 2026-12-17)

- **A close left unjoined** (uk-postwar, 1,000 m, seed 2: "Wubim Close", its 32.7 ha superblock without a
  lot). The close left its road 1 cm from one of the road's vertices; `StreetDrafts.network()` skips a join
  within 1 cm of the node before it, so the close's first point became a node of its own. Closes and crescents
  now join at the vertex when within 5 cm of one (`snapped`). Every street is joined at 600-1,200 m, seeds 1-6;
  tested at 700, 1,000 and 1,200 m.
- **Yards over plots** (Japanese up to 25 m² at 500 m seed 2; Haussmann up to 27 m² at 1,000 m seed 3).
  Where a block is narrower than two plot depths the back lines cross (Japanese plots reach the block's
  middle by design), or a run's back line is folded and untangled, and the yard drawn from the back points
  lies over the plots. A yard any plot reaches into is now none (this branch's guard in `parcels.ts`, since
  replaced by TASK-566's equivalent one). Japanese, Haussmann, UK
  terrace, medieval, grid and sprawl yards keep off their plots at the sizes and seeds checked (sprawl 600 m
  seed 4 among them, TASK-565's third case). Greenery already cut plots out of a yard (`less`), so no
  drawn garden changes where a yard was dropped.

## Gate (`dev/reference/gate.ts`, seeds 1 and 2; core = block area, junctions/km², plot area, footprint area, ground coverage, attached share)

| Run | Targets | Before (main 6e328b1e) s1 / s2 | After (with main 3e3d24bb) s1 / s2 |
| --- | --- | --- | --- |
| japanese (Tokyo residential) | `japanese` (Suginami) | 14/19 FAIL (core 5/6) / 14/19 FAIL (5/6) | 18/19 PASS / 18/19 PASS |
| japanese: Kyoto machiya | `japanese/kyoto-machiya` (Nishijin) | default: 13/20 FAIL (3/6) / 12/20 FAIL (2/6) | 17/20 PASS / 18/20 PASS |
| uk-postwar | `uk-postwar` | 19/20 PASS / 19/20 PASS | 19/20 PASS / 19/20 PASS |
| uk-terrace | `uk-terrace` (shared) | 20/20 PASS / 19/20 PASS | 20/20 PASS / 19/20 PASS |
| uk-terrace: Leeds back-to-back | `uk-terrace` (shared) | (no preset) | 18/20 PASS / 19/20 PASS |
| haussmann | `haussmann` | 20/21 PASS / 18/21 PASS | 20/21 PASS / 20/21 PASS |

Before for Japanese is main's town against the split targets (Suginami alone; Nishijin alone); against
main's combined targets it passed 20/20. Leeds against Harehills alone (the undone split): seed 1 16/19 FAIL (84 %, core 6/6; frontage
p50 9.46 m against 9.53-14.89, block length, orientation), seed 2 17/19 PASS. Remaining misses after:

- japanese: building street distance p50 4.0 m (Suginami 6.3-9.8 m; Nishijin 10.3-16.1 m against Kyoto's
  5.5 m). The fingerprint measures to the street's centre line; the narrow clearances put buildings near it.
- Kyoto: trees at seed 1 (76 /km² against 131-205), frontage p50 at seed 1 (9.84 m against 9.85-15.39, since
  TASK-566's parcels), four-way share at seed 2 (0.67).
- Leeds: block length density 27.0 at seed 1 (15.9-25.7), orientation order 0.76/0.80 (to 0.74).
- haussmann: orientation 0.716 at seed 2; seed 1 four-way share 0.138 (from 0.14).

Gate outputs: `D:/cityflows-wt/568-shots/gate-before.txt`, `gate-before-split.txt`, `gate-after.txt`,
`gate-leeds-harehills-only.txt`, `gate-terrace-walthamstow-only.txt`.

## Judge (one run per pair, seed 1 against each reference)

`npm run judge` (Codex, one run per pair, seed 1 against each reference; series in
`D:/cityflows-wt/568-shots/judge-series-before` and `-after`, verdicts in `judge-before` and `judge-after`). The
judge picked the reference in every run, before and after; similarity is its 1-5 overall score.

| Reference | Generated (before → after) | Similarity before | Similarity after |
| --- | --- | --- | --- |
| tokyo-suginami | japanese s1 | 3.11 | 3.44 |
| kyoto-nishijin | japanese s1 → Kyoto machiya s1 | 2.22 | 2.44 |
| london-thamesmead | uk-postwar s1 | 2.78 | 2.78 |
| london-aylesbury | uk-postwar s1 | 2.67 | 2.44 |
| london-walthamstow | uk-terrace s1 | 3.22 | 3.22 |
| leeds-harehills | uk-terrace s1 → Leeds back-to-back s1 | 2.89 | 2.89 |
| paris-8e | haussmann s1 | 3.44 | 3.33 |
| paris-17e | haussmann s1 | 3.22 | 3.11 |

Single runs, so differences of 0.1-0.3 are within a run's noise. Findings reported by two or more runs
before: block size (larger blocks in the references), grain, street distance, and footpaths through the
estates' green (19.5 km/km² in Thamesmead against none). The footpaths are taken up below; the others are
TASK-559's and TASK-558's calibrations and are not changed here.

The judge reads `meta.source`, which main's capture does not write (it writes `kind`); the series were
copied with `source` added (TASK-565 fixes the judge to read `kind`).

## Parked

- **Haussmann orientation order** at most 0.65: met on seed 1 only after two attempts (0.72 at seed 2). The
  rows of one fabric run on through every patch along the same boulevard; the next step would be fabrics
  per patch rather than per boulevard, a change to TASK-558's street rule.
- **Separate terrace targets.** With Walthamstow alone the default fails block area (core) at every setting
  tried (terrace length, plot depth, estates, alleys, merging small faces): its blocks are 6-11k m², the
  reference's 12.7-19.9k. Both presets gate on the shared targets.
- **Japanese street distance** under range on both presets: a measuring question (to the centre line) as
  much as a rule one.
- **Estate footpath density**: 0.4-1.3 km a km² against the references' 13-19. Paths along the square rows and
  across the high-rise greens would need the footprints stage to add streets (the network is drawn first).
- **Back-to-back roofs**: each pair is one outline 9 m across the row and 4.5-5 m along it, so the renderer
  puts its ridge across the row (gables to the street); Harehills' ridges run along the row. A
  `roof:orientation` per building needs a tags field on `Draft` (`types.ts`), not changed here.
- **Wedge rows** on the Japanese main road: where a lane meets it at an acute angle, the shops' row tapers
  to 4.4 m wide pieces (each one clean, at least 3.5 m; the judge noted it once).

## Screenshots (`D:/cityflows-wt/568-shots`)

- Before/after sheets (references, main at seeds 1-2, this branch at seeds 1-2), figure-ground and oblique-a:
  `sheet-japanese-tokyo-*.png`, `sheet-japanese-kyoto-*.png`, `sheet-uk-postwar-*.png`,
  `sheet-uk-terrace-*.png`, `sheet-uk-terrace-leeds-*.png`, `sheet-haussmann-*.png`.
- Capture series: `series-before/` (main 6e328b1e), `series-after/`.
- Seeds 1-6 figure-ground scans: `scan-japanese-.png`, `scan-japanese-kyoto-machiya.png`,
  `scan-uk-postwar-.png`, `scan-uk-terrace-.png`, `scan-uk-terrace-leeds-back-to-back.png`, `scan-haussmann-.png`.
- Lab: `lab-leeds-back-to-back.png` (the Leeds preset in the lab, 600 m, passing the gate).
