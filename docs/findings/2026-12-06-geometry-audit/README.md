# Road geometry of the ten bundled cities after batches 2 and 3 (TASK-495)

2026-12-06, main `520aa1e1`. Report only: nothing under `src/`, `fixtures/` or `bench/` changed. This re-runs the
2026-12-05 audit ([README](../2026-12-05-geometry-audit/README.md), TASK-492, 110 visible places) after the eight
sprint merges `e31cf7b9..520aa1e1`: 2a TASK-437 phase 3 with 371 (PR 100), 2b TASK-449 rule 2 with 439 (PR 102), 2c
TASK-494 paint (PR 101), 3a TASK-440 phase 2 (PR 103), 3d TASK-437 phase 4 rule B (PR 104), 3b TASK-471 leftovers, 447
A/C and York 45 (PR 105), 3e TASK-447 H/G/F parking (PR 106), 3c TASK-432 lot junctions (PR 107).

**Result.** 99 visible places, down from 110. Of the 110, 17 are fixed, 21 better but still visible, 70 unchanged
and 2 worse. Six places are visible that were not on the 110: four are new (made by the merges), one is a 12-05 fix
that came back, and one was already wrong on 12-05 but not listed. Freiburg and Munich together still have 30.
**The bar is not met** on any of its three counts (below). The merges made five places visible (Heathrow `s03`,
`x01`, `s65`; Freiburg `x01`; Philadelphia P35) and two worse (Sindelfingen `n453`, Heathrow 26): three from TASK-440
phase 2's widening, four from TASK-449 rule 2 and TASK-437 phase 4 at Heathrow.

## How it was done

- **Frames.** Each place was shot at the centre and size TASK-492 recorded for it (`shots.json` of 492's run), so
  both sides of a pair line up pixel for pixel. `places.json` keeps 12-05's `at` and adds `centre` in metres.
- **Left, 12-05.** TASK-492's "today" images at `898189df`. Between `898189df` and `e31cf7b9` (the 12-05 main) only
  `bench/day-gates.ts` changed under `src/`, `fixtures/` and `bench/`, so they are the 12-05 tree. A trial of three
  places shot on `520aa1e1` matched them to 0.002 % of pixels where nothing had changed.
- **Right, now.** `npm run geometry-shots -- <dir> --list <file>` at `520aa1e1`, trees off (`CITYFLOWS_TREES=0`),
  against a Vite server started with a scratch config outside the repository (`CITYFLOWS_SHOTS_URL`), as TASK-492 did,
  because a worktree whose `node_modules` is a junction cannot serve the fonts. 737 places: 147 re-check (110 visible,
  33 fixed on 12-05, 4 parked) and 590 screened.
- **New places.** `npm run geometry-audit -- <out> --bundled all` at `520aa1e1` (141 s). TASK-492's grouping (each
  measure's five largest entries per city, grouped within 15 m) gave 581 places. 37 lie more than 30 m from every 12-05
  place (`x01`...); 14 more lie near one but carry a reading that was not among 12-05's (`e01`...). These 51 were shot
  in a scratch worktree at `e31cf7b9` (since removed) and at `520aa1e1`.
- **Judging.** Three reviewers (subagents), one per group of cities as on 12-05, on 492's scale. Pixel-identical
  re-check pairs were not opened; screened places under 0.2 % changed pixels kept their 12-05 verdict (375 of 590).
  The lead re-judged thirteen pairs (Freiburg `n651`, `n403`, `x01`; Sindelfingen `n453`, `s06`; Heathrow `s03`, `x01`,
  `26`, `s65`, `52`; York 30; Philadelphia `s57`, `P35`) and agreed with each. Two corrections: Boston `s38` is B29's
  pair of roads, so it follows B29 (fixed); Heathrow `w05`'s "worse" is the new place `s03` at its frame's corner and
  is counted once, there.
- The scratch images, lists and verdicts are in `D:/cityflows-wt/495-audit-shots` (`pairs/`, `screen-pairs/`,
  `new-pairs/`, `judged/`, `lists/`). `places.json` holds every place with its 12-05 verdict (`was`), today's (`now`
  or `verdict`), `change` and `diff` (share of changed pixels). It also repairs the "ß" lost in 12-05's file.

## Per cause group

| Group | Visible 12-05 | **Visible now** | Fixed | Better | Worse | New |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **D** acute and lobed junctions | 31 | **29** | 3 | 6 | 2 | 1 |
| **A** fork and merge arms off the mapped line | 16 | **15** | 3 | 2 | | 2 |
| **F** leftover marks | 12 | **9** | 3 | 1 | | |
| **E** parallel ways drawn on each other | 11 | **9** | 2 | 3 | | |
| **B** edge lines across another road's lanes | 7 | **7** | 1 | 2 | | 1 (old) |
| **G** width steps without a taper | 6 | **6** | | 2 | | |
| **R** levels and edges | 5 | **5** | | | | |
| **K** road ends | 5 | **5** | | 1 | | |
| **J** two directions on one line | 5 | **4** | 1 | 2 | | |
| **fan** one lane into several | 4 | **4** | | 1 | | |
| **C** car-park roads without a junction | 4 | **1** | 3 | 1 | | |
| **H** stub inner roads | 2 | **2** | | | | |
| **I** crossing vs moved stop line | 1 | **0** | 1 | | | |
| B43 (Freiburg `n:108`) | 1 | **1** | | | | |
| **W** (new) widening over footway or building | 0 | **2** | | | | 2 (1 re-opened) |
| **Sum** | **110** | **99** | **17** | **21** | **2** | **6** |

"Visible now" = 12-05 visible not fixed, plus new. "Better" places are still visible. Worse: Sindelfingen `n453` and
Heathrow 26. New: Heathrow `s03` (D), `x01` and `s65` (A), Freiburg `x01` (W), Philadelphia P35 (W; fixed on 12-05,
visible again); Heathrow `x05` (B) looks the same on 12-05 and was not on that list.

## Per city

| City | visible 12-05 | **visible now** | fixed | better | worse | new | minor | not visible | mapped data | airside |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Heathrow | 25 | **25** | 4 | 5 | 1 | 4 | 11 | 13 | 4 | |
| Freiburg | 23 | **23** | 1 | 4 | | 1 | 16 | 21 | | |
| Zurich | 12 | **11** | 1 | 3 | | | 7 | 27 | 2 | 10 |
| Sindelfingen | 8 | **8** | | 2 | 1 | | 19 | 30 | | |
| Philadelphia | 8 | **7** | 2 | 2 | | 1 | 13 | 27 | 2 | |
| Munich | 7 | **7** | | 1 | | | 16 | 20 | 3 | |
| London City | 8 | **6** | 2 | 2 | | | 7 | 30 | 6 | |
| Boston | 8 | **5** | 3 | 1 | | | 18 | 25 | | 1 |
| York | 7 | **4** | 3 | | | | 12 | 31 | 4 | |
| Lübeck | 4 | **3** | 1 | 1 | | | 12 | 37 | | |
| **Sum** | **110** | **99** | **17** | **21** | **2** | **6** | **131** | **261** | **21** | **11** |

Minor to airside are today's screened places, leaving out those that are a re-check place, as on 12-05.

### Fixed since 12-05 (17)

| Place | Group | By (from the picture and the packages' own lists) |
| --- | --- | --- |
| Freiburg `n:403`; Heathrow 13; Philadelphia P15; London City 44 | D, D, D, A | 437 phase 4 rule B: no side-by-side block that turns lanes |
| Heathrow 52, 49, 50; Zurich Z50 | J, E, E, A | 449 rule 2 and 439 |
| Boston B33, B29 (with `s38`); Lübeck L53; Philadelphia `s54` | F, B, F, F | 494 paint: hatch pieces, edge lines, arrows, gores |
| York 30, 34; London City 31 | C | 432 lot junctions; one KEEP CLEAR a mouth |
| Boston B06 | A | the ground wedge at the lot mouth is gone (both 449/439's and 432's findings show this pair) |
| York 45 | I | 471, a crossing on a bending approach is one straight band |

Better (21): Munich `n27` (crossing one band, funnel left); Freiburg `n651` (S dividers gone, west lobe and splinter
left), `n717`, `n1234`, `n413`; Sindelfingen `n364` (fan now a taper, but see W), `n910`; London City 27, 42;
Heathrow `w20`, `w21`, 53, `w10`, 41; Philadelphia P01, `s36`; Lübeck L28; Boston B40; Zurich Z42, Z19, Z40.

### New and worse

| Place | Now | What | Cause | Merge |
| --- | --- | --- | --- | --- |
| Heathrow `s03` (= `s63`, `e03`, corner of `w05`) | visible, new | Inner Ring West runs straight on through the footway and the parapets into Camberley Road as a wide unmarked wedge | D | 437 phase 4 rule B at `n:2731` (its node list); audit bulge 78 m², end overlap 121 m² |
| Heathrow `x01` | visible, new | the one-way branch off Swindon Road swings in an S, the island squeezed to a needle | A | 449 rule B (`bendForks`) at `n:3859` |
| Heathrow `s65` | visible, new | Airport Way's outer kerb gets a torn step and a spike beside the Stanwell Moor link | A | 449 rule 2 by class at `n:3790` |
| Heathrow 26 (= `s22`, `s66`, `e02`) | visible, worse | lanes still restart half a lane over; a new right-angled kerb step on the slip | D | 449 rule 2 at `n:3615` (449's README calls it "mixed") |
| Sindelfingen `n453` (= `s21`) | visible, worse | median nubs remain; Tor 5's new widening runs the kerb across a building corner, the pavement gone | D, W | 440 phase 2 (its `n:364` fix) |
| Freiburg `x01` | visible, new | a carriageway widened so its north edge runs over the grass and the building outline, no pavement | W | 440 phase 2 (guess: the widening's clearance checks mapped footways, not buildings or the pavement band) |
| Philadelphia P35 (= `s40`, `s57`) | visible, re-opened | South Penn Square fans into a large unmarked paved wedge outside the edge line; the edge line jumps | W | 440 phase 2 (it listed P35 "better") |
| Sindelfingen `s06` (= `s60`, `e02`) | minor, worse | the doubled centre line is one line now, but a 3 m kerb pill lies in the lane where `r:873`/`r:874` merge | E | 439 width fit (guess) |
| York `s06` | minor, worse | gore hatching cut at the stop line leaves a chevron stub with a thin tail | F | 494 rule 5 |
| Boston `s37` (= `s59`) | minor, worse | a gore chevron in the gap between the Turnpike tunnel tubes, not on pavement | F | 494 (guess) |

Heathrow `x05` (B): a carriageway pinches into a neck and runs on as a sliver beside the other with an edge line
across its lanes; the same on 12-05, not listed then.

### Freiburg and Munich: what is still visible (30)

- **Munich (7):** `n27` D (better: funnel and curved lane lines into the crossing), `r1304-r1306` D (grass splinter on the
  tracks, loose centre-line bits), `n212` D (kerb lump between two-way and one-way street), `n670` G (4 m S jog),
  `r1189-r735` A (deck railings wave past the diverge), `n305` A (railings stop at the merge, edge swings), `n168` R
  (scalloped pavement over the underpass).
- **Freiburg (23):** D: `n651` (better), `r1364-r433`, `r1177-r1078`, `r1171-r1174`, `n1234` (better), `n413` (better),
  `n799`, `n1713`, `n18`, `n900`, `n2168`; A: `sc13`; G: `n717` (better), `n1232g`; fan: `n1146`, `n1313`; F: `r1563`,
  `n1132`, `n1787`, `n14`; H: `n776`; B43: `n108`; W: `x01` (new).

## What the audit numbers say

`898189df` (12-05) against `520aa1e1`; only changed totals shown.

| Total | Heathrow | Zurich | Freiburg | Lübeck | York | Munich | London City | Philadelphia | Boston | Sindelfingen |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| overlap, measure 5 (m²) | 707 → 569 | 1,062 → 874 | = | 240 → 90 | 92 → 54 | 138 → 129 | 60 → 47 | = | = | = |
| lane overlap, measure 9 (m²) | 4,770 → 4,314 | 1,695 → 1,508 | 89 → 84 | 303 → 157 | 179 → 142 | 170 → 161 | 204 → 170 | = | 1,368 → 1,378 | = |
| bulge, measure 6 (m²) | 242 → 318 | 184 → 145 | = | 25 → 22 | = | = | = | = | 355 → 350 | = |
| sharp corners, measure 10 | 297 → 309 | 103 → 106 | 59 → 55 | 62 → 63 | 109 → 110 | = | 56 → 53 | 19 → 20 | 30 → 33 | 25 → 26 |
| lanes over 2 m outside their block | 79 → 69 | 19 → 24 | 8 → 7 | 3 → 2 | = | = | 3 → 2 | 13 → 11 | 36 → 37 | = |
| widest error, measure 1 (m) | = | 7.37 → 5.81 | = | = | = | = | = | 5.06 → 4.95 | = | = |
| worst lane through a node, measure 4 (m) | 5.16 → 4.20 | = | 1.74 → 5.24 | = | = | = | = | = | = | = |

- Heathrow's bulge rise is `n:2715+n:2731`, 78 m², the new place `s03`. Freiburg's lane-through rise is `n:390`
  (5.24 m) inside the `n717` frame, which reads better by eye: the lanes there now run through a junction whose kerb
  lump is gone. Zurich's lanes outside their block rise 19 to 24 with no visible place behind them in the screen.
- As on 12-05, no measure sees most of what changed; the shots are the gauge.

## The bar

| | Bar | Now | Met |
| --- | --- | --- | --- |
| Visible places, ten cities | 30 or fewer | **99** | no |
| Freiburg and Munich together | 5 or fewer | **30** | no |
| No new or worse place | none | **5 new or re-opened** (6 with the old `x05`), **2 worse**, 3 minor worse | no |
| Stretch goal | 20 | 99 | no |

## What is left, and the smallest packages that reach the bar

Every batch 2 and 3 package has merged; batch 4 is traffic work. **No group has an open package.** The groups that never
had one are R (5), the caps of K (5), B43 (1) and the new W (2). The others had one and are left with what it did not
reach: D 29 (437 phase 4 parked its needle fill, `junction-fill.patch`), A 15, E 9, J 4 (449/439 partial), F 9 (inner
links parked by 471: "the fix is the importer's grouping or the renderer"), B 7 (494's rule 1 did not reach them), G 6
and fan 4 (440 phase 2 left nine for `continuity.ts`), H 2, C 1.

Smallest packages, in order. Counts are what each should remove at the effect the sprint has seen (about a third to
half of a group's places); "full" is if it works everywhere it applies.

| # | Package | Files | Places | Visible removed (expected / full) | Of them Freiburg and Munich |
| ---: | --- | --- | --- | ---: | ---: |
| 1 | **Regressions of 440 phase 2**: the widening keeps off buildings and the road's pavement band, or is not made | `src/network/lanes.ts` (`gainWidenings`, `widenFromOwn`) | Freiburg `x01`, Philadelphia P35/`s57`, Sindelfingen `n453` back to 12-05 | 2 / 2, and 1 worse undone | 1 |
| 2 | **Regressions of 449 rule 2 and 437 phase 4 at Heathrow**: `bendForks` at `n:3859`, `sideBySide` by class at `n:3790`, `n:3615`; rule B at `n:2731` | `src/network/continuity.ts` | Heathrow `x01`, `s65`, `s03`, 26's step; minor: Sindelfingen `s06` (439 fit, importer `fitGuessedWidths`) | 3 / 3, and 1 worse undone | 0 |
| 3 | **Paint touch-ups** (minor worse): no gore chevron off pavement or as a stub past a stop line | `src/render/road-paint.ts` (`paintedGores`) | York `s06`, Boston `s37` | 0 (2 minor) | 0 |
| 4 | **437 phase 5, group outlines**: rule A's needle fill, third attempt (pave a sliver only between the junction's own arms, never a mapped island's nose), and lobed group kerbs | `src/network/junctions.ts`, the junction fill in `src/render` | Freiburg `n651`, `r1177-r1078`, `r1171-r1174`, `n799`, `n2168`, `n1234`, `n413`; Munich `r1304-r1306`, `n212`; also Sindelfingen `n87`, `n453`, Heathrow `w22`, `w07`, Zurich Z07, Z09, Z25, Lübeck L13, Boston B51, London City 13 | 9 / 19 | 5 / 9 |
| 5 | **Crossings and stop lines in groups**: York 45's straight band on the local axis applied to group surfaces and acute arms | `src/network/crossings.ts`, `src/network/stops.ts` | Freiburg `r1364-r433`, `n900`, `n18`, `n1713`; Munich `n27`; Heathrow `w21`; York 33 needs `n:672`/`n:673` grouped | 4 / 7 | 3 / 5 |
| 6 | **Inner median-crossing links**: 5 m links join their junction group (importer), or carry no stop line, crossing or centre line (renderer) | `src/importers/osm` junction grouping, or `src/render/marking-geometry.ts` | Freiburg `r1563`, `n1132`, `n1787`, `n14`, `n776` (H); Sindelfingen `n910`; Philadelphia P17 (H) | 5 / 7 | 4 / 5 |
| 7 | **440 phase 3, jogs in `continuity.ts`**: `trunkJogs`, `convergingShifts`, TASK-348's widening for short ramps | `src/network/continuity.ts` | Freiburg `n717`, `n1232g`, `n1146`, `n1313`; Munich `n670`; Heathrow 38, 39; Zurich Z43 | 4 / 8 | 3 / 5 |
| 8 | **449 rule 3, decks and remaining arms** | `src/network/continuity.ts`, railings in `src/render` | Munich `r1189-r735`, `n305`; Freiburg `sc13`; Zurich Z05, Z11, Z35, Z40; London City 43, `w04`; York `w01`; Heathrow `w23`; Philadelphia P01; Lübeck L05 | 5 / 13 | 2 / 3 |
| 9 | **439 phase 3, parallel ways and two directions on one line** | `src/importers/osm` (`fitGuessedWidths`, corridor pairing) | E 9, J 4 | 6 / 13 | 0 |
| 10 | **Edge lines, second pass** (494 rule 1 extended to merges and pinches) | `src/render/road-paint.ts` | Philadelphia P22, P30, `s36`; Boston B40; Zurich Z38; Heathrow 19, `x05`; with F's Boston B13, B08, `s25`, Heathrow 45 | 6 / 11 | 0 |

- **Freiburg and Munich (30 to 5 or fewer).** Packages 1 and 4 to 8 at expected effect remove about 18, leaving 12;
  at full effect they remove 28, leaving 2 plus whatever is not reached. Two places are outside every package: Munich
  `n168` (R: pavement over an underpass, a renderer levels fix) and Freiburg `n108` (B43, the owner's decision). The bar
  of 5 needs packages 4 to 8 near full effect.
- **Ten cities (99 to 30 or fewer).** All ten packages at expected effect remove about 44, leaving about 55; at full
  effect about 83, leaving about 16 (the R levels, K caps, B43, Lübeck L28, London City 27). Reaching 30 therefore
  needs packages 1 to 10 at over 80 % effect, twice what the sprint has seen; 20 is not supported.
- **No new or worse place.** Packages 1 to 3 are needed for that part of the bar whatever else is done, and are the
  smallest: one file each. Every later package should re-shoot the whole of this `places.json` list (all 788 places:
  147 re-check, 590 screen, 51 new), not only its group, and screen a fresh audit: three of this run's five new places
  (Heathrow `s03`, `s65`, Philadelphia P35) were on the 12-05 list outside the packages' own groups, and two
  (Heathrow `x01`, Freiburg `x01`) were found only by today's audit screen.

## Images

Each image is one pair: left 12-05 (`898189df` = `e31cf7b9`), right `520aa1e1`, same frame. At most eight a city.

- Munich: [n27](munich/munich-n27.png) (better), [r1304-r1306](munich/munich-r1304-r1306.png),
  [n670](munich/munich-n670.png) (unchanged).
- Freiburg: [n403](freiburg/freiburg-n403.png) (fixed), [n651](freiburg/freiburg-n651.png),
  [n717](freiburg/freiburg-n717.png), [n413](freiburg/freiburg-n413.png) (better), [x01](freiburg/freiburg-x01.png)
  (new, W), [n1146](freiburg/freiburg-n1146.png), [n1787](freiburg/freiburg-n1787.png) (unchanged).
- Sindelfingen: [n364](sindelfingen/sindelfingen-n364.png) (better, with the building overlap),
  [n453](sindelfingen/sindelfingen-n453.png) (worse), [s06](sindelfingen/sindelfingen-s06.png) (minor, worse).
- York: [30](york/york-30.png), [34](york/york-34.png), [45](york/york-45.png) (fixed), [s06](york/york-s06.png)
  (minor, worse).
- London City: [44](london-city-airport/london-city-airport-44.png), [31](london-city-airport/london-city-airport-31.png)
  (fixed), [27](london-city-airport/london-city-airport-27.png), [42](london-city-airport/london-city-airport-42.png)
  (better).
- Heathrow: [13](heathrow/heathrow-13.png), [52](heathrow/heathrow-52.png) (fixed), [w20](heathrow/heathrow-w20.png)
  (better), [26](heathrow/heathrow-26.png) (worse), [s03](heathrow/heathrow-s03.png), [x01](heathrow/heathrow-x01.png),
  [s65](heathrow/heathrow-s65.png) (new), [x05](heathrow/heathrow-x05.png) (old, unlisted).
- Philadelphia: [P15](philadelphia/philadelphia-P15.png) (fixed), [P35](philadelphia/philadelphia-P35.png),
  [s57](philadelphia/philadelphia-s57.png) (re-opened, W).
- Lübeck: [L53](luebeck/luebeck-L53.png) (fixed), [L28](luebeck/luebeck-L28.png) (better).
- Boston: [B33](boston-logan/boston-logan-B33.png), [B29](boston-logan/boston-logan-B29.png),
  [B06](boston-logan/boston-logan-B06.png) (fixed), [s37](boston-logan/boston-logan-s37.png) (minor, worse),
  [s25](boston-logan/boston-logan-s25.png) (unchanged).
- Zurich: [Z50](zurich-airport/zurich-airport-Z50.png) (fixed), [Z40](zurich-airport/zurich-airport-Z40.png),
  [Z42](zurich-airport/zurich-airport-Z42.png) (better).
