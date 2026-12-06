# Road geometry of the ten bundled cities, again (TASK-492)

2026-12-05, main `898189df`. Report only: nothing under `src/`, `fixtures/` or `bench/` changed. The 2026-11-29 audit
(TASK-402, [README](../2026-11-29-geometry-audit/README.md)) found 143 visible places. This re-run re-checks each of them,
screens today's audit for new places, groups what is left by cause and maps the groups to the geometry sprint's
packages.

**Result.** 110 visible places are left, down from 143. Of the 143, 37 are fixed, 14 are better but still visible, 92
are unchanged and none is worse. The screen found 4 new visible places; all four were already wrong on 11-29 but were
not on that list. Most of the change is the fork rule (TASK-431 and 449 rule 1): Heathrow went from 34 visible places to
25 and Boston from 15 to 8. Munich, Sindelfingen, York, London City, Lübeck and Zurich changed little. Freiburg and
Munich together still have 30 visible places, 15 of them acute or lobed junctions.

## How it was done

- **Audit.** `npm run geometry-audit -- <out.json> --bundled all` at `898189df` took 177.3 s (3 min 0 s wall), with one
  close-up job running beside it. The measures and thresholds are unchanged. For a like-for-like "before", the same
  command ran at `402448c1`: that is the first main with TASK-438's measures, and its archives are 11-29's apart from
  the helipad merge. That run took 302.3 s, with four browser jobs beside it (TASK-438 measured 279.9 s).
- **Re-check.** All 147 places (143 visible and 4 known, parked) were shot with `bench/geometry-shots.ts --list`, trees
  off, at one centre and size, in two trees:
  - **before:** a worktree at `b63111d0`, the tree the 11-29 reviewers judged;
  - **after:** `898189df`.

  The 11-29 lists were not in the repository; 402c1's and 402c2's (not 402c3's) turned up afterwards in the reviewers' session notes (`402c1-shots`, `402c2-shots`), too late for this run, so the 11-29 framing was not repeated. Each place was framed again on its
  first 11-29 id. Every one of the 489 ids named in the 11-29 rows still exists today at the same position (to 1 m), so
  each place could be re-shot by its own id; none is "gone". Each committed image is one before/after pair, with the
  11-29 tree on the left.
- **New places.** The five largest entries of each measure per city were taken:
  - measures 1 to 3, 5 to 7 and 10 to 12;
  - measure 4 by far, near and lane;
  - measure 9 by all, same-corridor and road ends;
  - measure 13 by outside and over centreline;
  - measure 8 in Munich, Freiburg, Sindelfingen, Lübeck and Zurich only.

  That gave 803 entries. Entries within 15 m of each other were grouped, giving 590 places, and each was shot in both
  trees. A place counts as **new** when no 11-29 row names its ids or lies within 30 m: 80 places.
  - **Carried over (325 places):** the 11-29 verdict was minor, not visible or mapped data, and under 0.2 % of the
    pixels had changed. These were not looked at again.
  - **Looked at (265 places):** all the rest, each judged on today's image.
- **Judging.** Three reviewers (subagents) judged one group of cities each, as 402c did, on TASK-402's scale: visible,
  minor, not visible, mapped data, plus airside. The lead spot-checked ten pairs. The verdicts and the measure
  readings of every place are in [places.json](places.json); `at` and `size` there are the shot list for the next
  re-run. The images not committed are in `D:/cityflows-wt/492-audit-shots` (`pairs/`, `screen-pairs/`, `judged/`,
  `lists/`).
- **No tool change.** `geometry-shots` needed no fix. A second worktree whose `node_modules` is a junction cannot serve
  the font files, because Vite's `fs.allow` refuses them. The shots therefore ran against Vite servers started with a
  scratch config outside the repository (`CITYFLOWS_SHOTS_URL`). Nothing in `bench/` changed.

## Per city

| City         | visible 11-29 | **visible today** | of which better | new | fixed since 11-29 | minor | not visible | mapped data | airside |
| ------------ | ------------: | ----------------: | --------------: | --: | ----------------: | ----: | ----------: | ----------: | ------: |
| Heathrow     |            34 |            **25** |               2 |   1 |                10 |    11 |          16 |           4 |         |
| Freiburg     |            28 |            **23** |               2 |     |                 5 |    16 |          21 |             |         |
| Zurich       |            13 |            **12** |               2 |     |                 1 |     9 |          25 |           2 |      10 |
| Boston       |            15 |             **8** |               3 |   1 |                 8 |    20 |          23 |             |       1 |
| Philadelphia |            11 |             **8** |               1 |   2 |                 5 |    14 |          26 |           2 |         |
| Sindelfingen |            11 |             **8** |                 |     |                 3 |    19 |          30 |             |         |
| London City  |             8 |             **8** |               1 |     |                   |     7 |          30 |           6 |         |
| Munich       |            10 |             **7** |                 |     |                 3 |    16 |          20 |           3 |         |
| York         |             8 |             **7** |               2 |     |                 1 |    11 |          32 |           4 |         |
| Lübeck       |             5 |             **4** |               1 |     |                 1 |    15 |          34 |             |         |
| **Sum**      |       **143** |           **110** |          **14** | **4** |            **37** | **138** |     **257** |      **21** |  **11** |

- **What the columns mean.**
  - "Visible today" = the 11-29 visible places not fixed (still visible or better) plus the new ones.
  - Minor, not visible, mapped data and airside are today's screened places. They leave out places that are the same as
    a re-checked one. They are not comparable with the 11-29 columns of the same names, which also held each
    reviewer's own extra places.
  - The 11 airside places are counted apart, as 402c3 did. Heathrow's four 11-29 "airside road" rows stay in its
    visible count, as on 11-29: `31`, `49` and `50` are still visible, `w01` is fixed.
- **The four known, parked places** (TASK-368/371):
  - nothing shows at Freiburg `n:1784` or Sindelfingen `n:198` and `n:241`;
  - Freiburg `n:828` is minor: signal heads stand in the junction and no crossing is painted.
- **New visible places:**
  - Heathrow `s57`: a car-park dead end with a 5 m spike on its round cap;
  - Philadelphia `s36`: the other end of P22's overlap `r:1630`/`r:748`;
  - Philadelphia `s54`: gore chevrons of `r:17` running past the stop lines into the junction;
  - Boston `s25`: KEEP CLEAR legends piled across Porter Street at a lot mouth.

  All four look the same in the 11-29 tree, so the rule changes since then did not cause them. Boston `s38` is also
  visible, but it is the same pair of roads as B29 and is counted there.
- **Nothing got worse.** Two small changes for the worse were found:
  - London City `w02` (still visible for its cap): the give-way line beside Connaught Roundabout is now drawn in two
    offset pieces (TASK-471).
  - Freiburg `s18` (minor): the redrawn fork leaves a broken 1 m pale sliver between the carriageways.

### Fixed since 11-29 (37)

| City | Fixed | What fixed it (from the picture) |
| --- | --- | --- |
| Heathrow | `w12` (the 100 m triangle at Terminal 4), `w05`, `35`, `w01` (airside), `24`, `09`; `42`, `43`, `10`, `55` | forks and ends follow the map (431, 449); edge lines no longer cross a joining road's lanes |
| Boston | B35 (`r:4212`/`r:4210`, 120 m off), B04, B36, B32, B09, B57, B34; B16 | forks (431), with clean gores; B16 the lot mouth (432) |
| Philadelphia | P34, P35, P36; P23, P24 | forks (431), crossing edge lines and median bars gone; P23, P24 the lot mouths (432) |
| Freiburg | `r:2192`, `r:1014`, `n:607`; `r:2910`; `n:1584` | keep-clear boxes follow bends (436); lot mouth (432); taper (440) |
| Munich | `n:635`; `n:28`; `r:589` | V stop line now straight (437 band); lot aisle no longer cuts the box (432, 436); box follows the bend (436) |
| Sindelfingen | `n:294`, `n:512`; `r:435` | aisles no longer cut boxes and hatching (432, 436); a pavement strip gone from the asphalt (cause not traced) |
| York, Lübeck, Zurich | York `47`; Lübeck L26; Zurich Z34 | merge arms meet in a clean V (431, 449); the width step is a taper (440); carriageways apart (431) |

Some of the fixed places carry a minor leftover (a nib on a cap, a stray dash, a doubled KEEP CLEAR); `places.json` names
them.

## What the audit numbers say

Selected totals at `402448c1` (11-29 archives, today's measures) and at `898189df`:

| Total | Boston | Heathrow | Zurich | Freiburg | Philadelphia | Lübeck | the other four |
| --- | --- | --- | --- | --- | --- | --- | --- |
| widest error, measure 1 (m) | 22.5 → 6.3 | 47.8 → 28.5 | 12.6 → 7.4 | 10.49 = | 5.06 = | 8.57 = | equal |
| width excluded (m) | 4,431 → 4,146 | 5,372 → 4,682 | 4,487 → 4,282 | 1,774 → 1,613 | 1,519 → 1,485 | = | equal |
| overlap, measure 5 (m²) | 930 → 423 | 893 → 707 | 1,402 → 1,062 | = | = | = | equal |
| lane overlap, measure 9 (m²) | 2,551 → 1,368 | 5,163 → 4,770 | 2,214 → 1,695 | = | 610 → 609 | = | York 179.5 → 179.0 |
| roads with a lane over 2 m outside its block | 42 → 36 | 106 → 79 | 27 → 19 | 10 → 8 | 14 → 13 | = | equal |
| worst lane outside its block (m) | 119.6 → 8.4 | 71.9 → 38.6 | 10.9 → 7.9 | = | = | = | equal |
| joins over 5 cm, measure 7 | = | 214 → 216 | = | 73 → 72 | = | 31 → 27 | equal |
| bulge, measure 6 (m²) | = | 342 → 242 | = | = | = | = | equal |
| sharp corners, measure 10 | = | = | = | 60 → 59 | = | = | equal |

- **Unchanged cities.** Munich, Sindelfingen, York and London City read the same on every measure except a few
  hundredths. Their visible places are pixel-identical in most pairs.
- **What the measures cannot see.** The marking and outline changes of 436, 437 and 471 move no measure. The audit sees
  the fork class and little else of what was fixed. As on 11-29, no measure sees leftover marks, edge lines across lanes
  or lobed group kerbs (below). The audit is still a pointer to places, not a gauge of what looks wrong.

## Cause groups and the sprint's packages

| Group | Visible | Where | 11-29 class | Fix belongs to | Package |
| --- | ---: | --- | --- | --- | --- |
| **D** Acute and lobed junctions: crossings in pieces, bent stop lines, kerb lobes and nubs, dividers in an S, gyratory links bent outward, splinters left in group surfaces | 31 | Freiburg 12, Heathrow 6, Munich 3, Zurich 3, Sindelfingen 2, York, London City, Philadelphia, Lübeck, Boston 1 each | 4 | compiler (junction outline, group surface, crossing band) | **2a**, TASK-437 |
| **H** Stub inner roads (Freiburg `n:776` kerb spur; Philadelphia P17 stop line, signal and arcs in the parkway) | 2 | Freiburg, Philadelphia | parked | compiler (member outlines) | **2a**, TASK-371 |
| **A** Fork and merge arms still off the mapped line: London City's ring arms (44, 43, `w04`), Zurich Z05, Z11, Z35, Z40, Z50, Munich's bridge diverge and merge (`r:1189`/`r:735`, `n:305`), York's tunnel ramps (`w01`) | 16 | Zurich 5, London City 3, Munich 2, Freiburg, York, Heathrow, Philadelphia, Lübeck, Boston 1 each | 1 | compiler (`continuity.ts`) | **2b**, TASK-449 rule 2 and follow-ups |
| **E** Two parallel ways drawn on each other (Sindelfingen J6 `r:1029`/`r:1178`, `n:926`; London City Barge House Road; Heathrow Wagtail Road, Wayfarer Road and three airside pairs; Philadelphia P13; Zurich Z19) | 11 | Heathrow 6, Sindelfingen 2, London City, Philadelphia, Zurich 1 each | 5 | importer (`fitGuessedWidths`) | **2b**, TASK-439 |
| **J** The two directions of one street drawn on each other, centrelines on one line (Heathrow 51, 52, 53, 54 on Western Perimeter and Stanwell Moor Road; Zurich Z42) | 5 | Heathrow 4, Zurich 1 | (11-29 left-hand pattern 2) | importer (corridor pairing) or compiler, not traced | **none**; propose TASK-439 phase 3 |
| **F** Leftover marks: stop lines, crossing scraps and centre lines on short inner links (Freiburg `n:1787`, `n:14`, `n:1132`, `n:303`); arrows on each other (Sindelfingen `n:910`, Lübeck L53); gore hatching in pieces or past the stop line (Boston B33, B13, B08, Philadelphia `s54`, Heathrow 45); KEEP CLEAR legends piled at a lot mouth (Boston `s25`) | 12 | Freiburg 4, Boston 4, Sindelfingen, Heathrow, Lübeck, Philadelphia 1 each | 6 | inner-link marks: compiler (crossings, stop lines); hatching, arrows, legends: renderer | **none**; propose below |
| **B** Edge lines of overlapping arms drawn across each other's lanes (Philadelphia P22, P30, `s36`; Boston B40, B29; Zurich Z38; Heathrow 19) | 7 | Philadelphia 3, Boston 2, Zurich, Heathrow 1 each | 2 | renderer | **none**; propose below |
| **G** Width or lane-layout steps without a taper, on two-way roads or at a lane-count change (Munich `n:670`, Freiburg `n:717`, `n:1232`, Heathrow 38, 39, Lübeck L28's crossing pair) | 6 | | 7 | compiler (`lanes.ts`) | **none**: TASK-440 tapers one-way roads only |
| **fan** One lane fanning into several in a few metres (Sindelfingen `n:364` Tor 5, Freiburg `n:1146`, `n:1313`, Zurich Z43) | 4 | Freiburg 2, Sindelfingen, Zurich | 5 (second half) | compiler (lane block transitions) | TASK-439 names it, its rule does not touch it; propose with G |
| **C** Car-park roads crossing without a junction, or an aisle without a mouth (York 30, 34; London City 27, 31) | 4 | York 2, London City 2 | 3 | importer (shared OSM node not kept) | **none**: TASK-432's importer fix (PR 25) is parked |
| **R** Levels and edges: see-through or opaque decks over ramps (York 63, Heathrow 57), parapets into a junction (York 59), pavement scalloped over an underpass (Munich `n:168`), railing and pavement scraps on the carriageway (Sindelfingen `n:741`) | 5 | York 2, Munich, Sindelfingen, Heathrow | (renderer notes of 11-29) | renderer | **none** |
| **K** Road ends: one run past its bend and back 30 m off its line (Heathrow `w03`, private cargo road), spiked or square caps (Heathrow `s57`, 41; Sindelfingen `n:554`), a dead-end cap beside a roundabout (London City `w02`) | 5 | Heathrow 3, Sindelfingen, London City | (11-29 left-hand pattern 1) | compiler | `w03` with 449's follow-ups; the caps **none** |
| **I** A crossing bent round a moved stop line (York 45; also the split give-way line at London City `w02`) | 1 | York | new with 471 | compiler | **3a**, TASK-471 leftovers |
| Freiburg `n:108`, the through street offset at a T | 1 | Freiburg | | compiler | held by B43 (owner decision) |
| **Sum** | **110** | | | | |

What each batch can remove at most, if its fix works everywhere it applies:

- **Batch 2a** (437, 371): 33. That includes 16 of the 30 in Freiburg and Munich.
- **Batch 2b** (439, 449 rule 2): 27, or 33 with group J and Heathrow `w03`.
- **Batch 3a**: 1, the 471 leftovers. TASK-447 A and C are about car bodies and conflict pairs, not about what is drawn:
  they remove no visible place.
- **Batch 3b** (447 H, G, F) and **Batch 4** (433, 434, 378, 379, Boston, 130, 131 phase 3, 447 B and I) are traffic
  work: they remove none.
- **No planned package (43 places):** F 12, B 7, G 6, fan 4, C 4, R 5, the caps of K 4, and B43 1.

Proposals for the classes no package takes:

- **Class 2, edge lines (B, 7), and the renderer half of class 6 (gore hatching, arrows and legends: Boston B33, B13,
  B08, `s25`, Philadelphia `s54`, Heathrow 45, Lübeck L53; 7).** A new renderer package, a TASK-436 follow-up: an edge
  line or hatch is not painted where it lies inside another drawn road of the same level, and lot-mouth legends are
  painted once per mouth. It touches only `src/render/marking-geometry.ts` and the markings layer, so it can run in
  **Batch 2b** beside 439 (importer) and 449 (`continuity.ts`). Removes up to 14.
- **Class 6, marks on short inner links (Freiburg `n:1787`, `n:14`, `n:1132`, `n:303`, Sindelfingen `n:910`; 5).** This
  is where crossings and stop lines are compiled on links of a few metres: the same code as 471's leftover "crossings
  compiled after a moved stop line". Add them to **Batch 3a**'s 471 package. Removes up to 5, 4 of them in Freiburg.
- **Class 7, width steps (G, 6) and lane fans (4).** A **TASK-440 phase 2**, compiler: taper two-way roads and
  lane-count changes over a length set by speed. TASK-440 phase 1 fixed Freiburg `n:1584` and Lübeck L26, so the rule
  is known to work. It shares `lanes.ts` with nothing in 2a or 2b, so it fits **Batch 3a** beside 447, which is in
  `src/sim`. Removes up to 10, 5 of them in Freiburg and Munich.
- **Group J (5).** Ask 439's owner to take it as a phase 3: Heathrow's Western Perimeter Road pairs are mapped on one
  line, and the importer should place the two directions side by side.
- **Group C (4).** Revive TASK-432's importer fix (PR 25, parked on the London City gate) in **Batch 3b**, which already
  works on lots.
- **Caps and levels (K caps 4, R 5).** These are small and scattered, with no common rule. Leave them for after the
  sprint; the bar below allows for them.

## Recommended order and the sprint-end bar

| Order | Package | Batch | Visible places it can remove | Of them in Freiburg and Munich |
| ---: | --- | --- | ---: | ---: |
| 1 | TASK-437 acute and lobed junctions, with 371 stub roads | 2a | 33 | 16 |
| 2 | TASK-449 rule 2 and follow-ups (incl. `w03`), TASK-439 with J | 2b | 33 | 3 |
| 3 | New: paint of overlapping roads (class 2, hatching, legends) | 2b | 14 | 0 |
| 4 | New: TASK-440 phase 2, tapers on two-way roads and lane fans (class 7) | 3a | 10 | 5 |
| 5 | TASK-471 leftovers with the inner-link marks (class 6) | 3a | 6 | 4 |
| 6 | TASK-432 importer fix revived | 3b | 4 | 0 |
| | Not planned: caps, levels and railings, B43 | | (10 stay) | 2 |

Applied in full, these six would leave 10 visible places. Fixes do not apply in full: TASK-437 phase 2 straightened 3
of 8 V-shaped stop lines. At three-quarters effect the six leave about 35.

- **Bar: 30 visible places or fewer** across the ten cities, from 110.
- **No more than 5 in Freiburg and Munich together**, from 30. Freiburg `n:108` (B43) and Munich `n:168` are outside
  every package.
- **No new visible place**, and none made worse, at any re-run of this list (`places.json`).
- **The lead's 20 is not supported by the planned packages alone.** 2a, 2b and 3a as listed can remove 61 at most, which
  leaves 49. 20 is reachable only if the three proposed packages (rows 3, 4 and 6) are added and every package works
  at about 90 %. Keep 20 as the stretch goal and 30 as the bar.

## Gaps found on the way (not counted, for the packages)

- **Spiked or nibbed caps on dead ends:** Heathrow `s57`, `s65`, `09`; London City `s49`; Freiburg `s59` at the extract
  edge; Sindelfingen `n:554`. No measure sees them.
- **Lot mouths since 432 and 436:**
  - KEEP CLEAR legends pile up or double at mouths (Boston `s25`, `s17`, `s57`, B16; York 34);
  - an aisle ends square at the kerb with no mouth (London City 31).
- **Bridges drawn in straight facets**, with railings and centre lines kinking at the mapped points (Sindelfingen
  `s63`, minor).
- **Pedestrian signal heads without a painted crossing** (Freiburg `n:828`, `s52`, minor).
- **No measure sees most of what was fixed or is left:** marks, edge lines, lobes, caps. A re-run of this list by eye
  is the gauge. `places.json` holds every place, its frame and its verdict for that.

## Images

Each image is one pair: left the 11-29 tree, right today, same frame. At most eight a city.

- Munich: [n635](munich/munich-n635.png) (fixed, the V stop line), [n28](munich/munich-n28.png),
  [r589](munich/munich-r589.png) (fixed), [n27](munich/munich-n27.png), [r1304-r1306](munich/munich-r1304-r1306.png),
  [n670](munich/munich-n670.png) (still visible).
- Freiburg: [n1584](freiburg/freiburg-n1584.png) (taper), [r1014](freiburg/freiburg-r1014.png),
  [r2910](freiburg/freiburg-r2910.png) (fixed), [sc13](freiburg/freiburg-sc13.png),
  [s18](freiburg/freiburg-s18.png) (fork redrawn), [n651](freiburg/freiburg-n651.png),
  [r1364-r433](freiburg/freiburg-r1364-r433.png), [n717](freiburg/freiburg-n717.png) (still visible).
- Sindelfingen: [n294](sindelfingen/sindelfingen-n294.png), [n512](sindelfingen/sindelfingen-n512.png) (fixed),
  [n364](sindelfingen/sindelfingen-n364.png) (lane fan), [r1029-r1178](sindelfingen/sindelfingen-r1029-r1178.png)
  (J6, still visible).
- York: [47](york/york-47.png) (fixed), [45](york/york-45.png) (crossing bent round a moved stop line),
  [34](york/york-34.png), [w01](york/york-w01.png).
- London City: [31](london-city-airport/london-city-airport-31.png), [43](london-city-airport/london-city-airport-43.png),
  [42](london-city-airport/london-city-airport-42.png), [w02](london-city-airport/london-city-airport-w02.png).
- Heathrow: [w12](heathrow/heathrow-w12.png), [w05](heathrow/heathrow-w05.png), [35](heathrow/heathrow-35.png),
  [w01](heathrow/heathrow-w01.png) (fixed), [w23](heathrow/heathrow-w23.png) (better),
  [53](heathrow/heathrow-53.png) (J), [s62](heathrow/heathrow-s62.png) (`w03`, worst left), [s57](heathrow/heathrow-s57.png) (new).
- Philadelphia: [P34](philadelphia/philadelphia-P34.png), [s53](philadelphia/philadelphia-s53.png) (P36),
  [P23](philadelphia/philadelphia-P23.png) (fixed), [P22](philadelphia/philadelphia-P22.png),
  [s36](philadelphia/philadelphia-s36.png), [s54](philadelphia/philadelphia-s54.png) (new).
- Lübeck: [L26](luebeck/luebeck-L26.png) (taper), [L28](luebeck/luebeck-L28.png), [L13](luebeck/luebeck-L13.png).
- Boston: [s51](boston-logan/boston-logan-s51.png) and [s64](boston-logan/boston-logan-s64.png) (B35's ramps, fixed),
  [B36](boston-logan/boston-logan-B36.png), [B32](boston-logan/boston-logan-B32.png) (fixed),
  [s25](boston-logan/boston-logan-s25.png) (new), [B33](boston-logan/boston-logan-B33.png).
- Zurich: [Z34](zurich-airport/zurich-airport-Z34.png) (fixed), [Z35](zurich-airport/zurich-airport-Z35.png),
  [Z11](zurich-airport/zurich-airport-Z11.png) (better), [Z42](zurich-airport/zurich-airport-Z42.png).
