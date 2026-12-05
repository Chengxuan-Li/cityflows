# TASK-494 — Road paint (package 2c): findings

Branch `task/494-paint` from main `e31cf7b9`. Drawing only: the compiled network, the simulation and every compile,
lamp and curb pin are unchanged; the Munich and Sindelfingen paint pins (V114, V117) move, with reasons in the tests.

## Rules

Each holds in the de, uk and us themes (edge lines are drawn only in uk and us, so rule 1 changes nothing in de cities).
Section, figure and diagram numbers (MUTCD 2009, TSRGD 2016, Traffic Signs Manual chapter 5, RMS) are cited from memory; none
was re-read for this task. Zurich draws with the de theme; VSS SN 640 850 has the same kinds of marking (lane-reduction
arrows, direction arrows, blocked areas, *Sperrflächen*) for the same purposes, so rules 2 to 5 read the same there.

1. **An edge line ends where another carriageway of its level crosses or lies on its lanes** (`clearOfArms` with
   `otherLanes`, `src/render/road-paint.ts`). TASK-436 did this for the arms of one fork; now also a carriageway further
   along an arm, one meeting from the side, or one crossing without a node. The road a carriageway carries on into
   (`to` of one is `from` of the other, turning less than 90 degrees) is the same carriageway; so are roads of one
   street group or corridor. *Reason:* an edge line marks the edge of the travelled way of its carriageway; where
   another carriageway's lanes are, it is not an edge (MUTCD 2009 section 3B.06; TSRGD 2016 diagram 1012.1, the edge
   line, is broken at junctions and accesses).
2. **A lane that splits into two roads has no lane-drop hatch or merge arrow** (`buildTransitionMarkings`). Its traffic
   goes on into more than one road, so nobody has to merge. *Reason:* MUTCD section 3B.09 and figure 3B-14 mark a lane
   that ends; TSRGD diagram 1014 (the deflection arrow) tells traffic to move over; RMS marks a lane's end, not a
   split, with its taper and arrow.
3. **A merge arrow is drawn whole, before its taper** (or at the widest point of a lane that opens and closes, V108),
   **and not on another carriageway's lanes**; otherwise none. A lane-drop hatch is cut where a carriageway that shares
   no node with the road crosses the taper. *Reason:* the arrow tells traffic in the full-width lane to move over (MUTCD
   figure 3B-14, TSRGD diagram 1014, RMS 1 place it ahead of the narrowing); centred on the taper it was sheared with the
   narrowing lane. A fork's arms share the pavement where they part, so their hatch stays whole.
4. **A turn arrow is drawn whole**: one whose tail would reach back past its lane's start moves forward to fit before the
   stop line, else it is left out. *Reason:* a glyph has a fixed shape in each country's guidance (TSRGD diagram 1038,
   MUTCD figure 3B-24, RMS arrow shapes; numbers cited from memory); squashed at the lane start it was another shape.
5. **A gore's chevrons end at the first stop or give-way line drawn on a branch beside it** (`paintedGores`). *Reason:*
   past the stop line is the junction (MUTCD section 3B.16; TSRGD diagram 1040 hatching stands between carriageways, not
   across a junction mouth). Only drawn lines of lanes next to the gore count.
6. **US and UK keep-clear legends of one mouth stand abreast across its lanes**, at the middle of the stretch the lanes'
   boxes share (where both words fit). *Reason:* one marking at one place across the lanes, as word markings are laid
   (Traffic Signs Manual chapter 5 on diagram 1026; MUTCD section 3B.20; cited from memory, not re-read for this task).
   Lanes' boxes start where each lane's own clear stretch starts, which staggered the legends into a pile (Boston
   `r:2668`).

No id lists; nothing in `src/network` or the importers changed. Rule 3's hatch cut and rule 5 each needed a second
attempt (below); every rule has a test in `tests/render/T494-paint.test.ts` that fails without it.

**Second attempts.** Rule 5 first counted every stop position along a branch chain: York `n:1211` lost most of its gore
to `r:3285`'s lane end at `n:115`, where no line is drawn. Now only drawn lines of lanes beside the gore count. Rule 3
first cut the hatch by every other carriageway: Zurich `r:2976`'s hatch was cut to a sliver by the service road
`r:1185` leaving the same node. Now only carriageways sharing no node with the road cut it.

## The worklist (TASK-492 re-audit), main against the branch at the same frames

| Place | Class | Result | What |
| --- | --- | --- | --- |
| Philadelphia P22 (`n:814`) | 2 | unchanged | edge-on-lanes metric about 0 on the branch; the visible lines are separate carriageways and node lines |
| Philadelphia P30 (`n:1258`) | 2 | unchanged | `r:1491`/`r:1259` merge-arm lines, 1.5 m of overlap |
| Philadelphia s36 | 2 | better | the yellow edge across the lanes is gone |
| Boston B40 (`n:4233`) | 2 | fixed | edge lines in the lanes to the east gone (80 m frame) |
| Boston B29 (`n:541`) | 2 | fixed | the yellow and white lines across the lanes gone |
| Zurich Z38 (`r:2462`) | 2 | unchanged | de theme: centre lines of corridor partners `r:3509`/`r:4367` drawn over each other (two carriageways drawn on each other, geometry) |
| Heathrow 19 (`n:1846`) | 2 | unchanged | fork arms, TASK-436's case |
| Boston B33 (`n:493`) | 6 | fixed | the split's taper hatch and merge arrow gone (a small white nib left) |
| Boston B13 (`n:3490`) | 6 | unchanged | arrows off the lane and a curled edge; no drawn line beside the gore |
| Boston B08 (`n:1897`) | 6 | unchanged | median strip over the crossing and stacked crossings (compiled) |
| Boston s25 | 6 | better | KEEP CLEAR legends stand abreast in rows instead of a pile; still one per lane |
| Philadelphia s54 | 6 | better | chevrons end at the first stop line; the light side-by-side strip still runs on |
| Heathrow 45 (`n:5143`) | 6 | better | the merge arrow on the other arm's lanes gone |
| Lübeck L53 (`r:2417`) | 6 | better | the squashed merge arrow gone; a small taper hatch left |

**3 fixed, 5 better, 6 unchanged, 0 worse.** Freiburg `n:1787`, `n:14`, `n:1132`, `n:303` and Sindelfingen `n:910` (marks
on short inner links) are left to batch 3.

## The whole places list (737 places, ten cities)

Shot on main before any edit and on the branch's last commit, same frames (`bench/geometry-shots.ts`, trees off).
644 identical, 44 differ by 0.05% or less of the pixels (antialiasing), 49 more. Each of the 49 was viewed: edge lines
leave other carriageways' lanes (Heathrow 31, 49, 50, s27, s41 to s43, w10; Boston B06, s06, s10, s26, s40,
s42; Philadelphia s12, s26 to s28, s56; York 30; London City 27, 42, s12, s23), split hatches and arrows go (Boston s34, s62;
Heathrow 32, 41, s23, s28, s36, s40, s59, w20, w21), squashed arrows go (Heathrow s10, s30; Sindelfingen s34, n910),
gores end at stop lines (Philadelphia s46, s54; Zurich Z35), and the worklist's own places. No place is new or
worse. Two to note:

- Zurich Z35 (`n:3380`): the gore began at `r:5716`'s signal stop line, 0.3 m past the split, and ran on into the
  junction; it is gone, and the space between the branches now reads as an island (`zurich-airport-z3380.png`).
- Philadelphia s27/s34 (Commerce Street `r:784` with the service way `r:1860` drawn on it): both lose their edge lines
  where each lies on the other's lanes; the centre lines stay.

## Measured (`bench/paint-overlap.ts`, all ten cities, main → branch)

| city | theme | edge (m) | hatch polygons | arrow polygons | channel polygons | node channel polygons | edge on other lanes (m) | roads changed |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| Freiburg | de | - | 2,185 | 163 → 160 | 408 | 544 | - | 5 |
| Munich | de | - | 2,372 | 161 | 25 | 440 → 435 | - | 0 |
| Sindelfingen | de | - | 1,141 | 94 → 93 | 197 | 49 | - | 1 |
| Philadelphia | us | 57,882 → 57,645 | 39,631 | 511 → 510 | 193 | 351 → 212 | apart 178 → 0, chain 43 → 0, acute 2 → 2 | 22 |
| Lübeck | de | - | 4,135 | 104 → 102 | 35 | 0 | - | 3 |
| York | uk | 20,387 → 20,351 | 37,479 | 42 | 90 | 57 | apart 29 → 0, acute 1 → 1 | 9 |
| London City | uk | 43,895 → 43,838 | 20,464 | 33 | 92 | 0 | apart 51 → 3, acute 6 → 0, fork 2 → 2 | 10 |
| Heathrow | uk | 301,868 → 299,834 | 43,921 → 43,899 | 191 → 183 | 1,167 → 1,084 | 628 → 541 | apart 1,930 → 4, acute 48 → 11, chain 8 → 1, street 89 → 89 | 128 |
| Zurich | de | - | 4,919 | 88 | 878 | 1,296 → 1,220 | - | 0 |
| Boston | us | 188,442 → 188,009 | 44,407 → 44,385 | 236 → 234 | 1,071 → 801 | 1,371 | apart 222 → 6, chain 147 → 0, acute 34 → 2 | 50 |

`changed-roads.csv` lists every road whose measured paint changed (267 rows). No road gains paint.

## Simulation and airside

- Mornings 07:00 to 10:00, 0.15, seed 1, main `e31cf7b9` against the branch: Philadelphia state hash 394325222 on both,
  Boston 3371742164 on both; every other column equal. No traffic table needed.
- Airside (`D:/cityflows-wt/330-pilot/R/roads1204m/run.sh`'s four runs: LCY d1, ZRH d1 `--daily 730`, LHR p1 06:00 to
  08:00, BOS d1) at `dead5dea` against the main `984ebfb8` references: identical in every field but `wallS`.

## Pictures

Left main `e31cf7b9`, right the branch. `z*` files are close frames of the worklist; the others are the places list's
frames. Most telling: `boston-logan-zs25.png`, `boston-logan-zB33.png`, `philadelphia-zs54.png`,
`luebeck-zL53.png`, `heathrow-50.png`, `boston-logan-B06.png`.
