# Forks and merges drawn off the map (TASK-431)

Diagnosis at `dc52024e` (Phase 1), the rules as they land below (Phase 2). Phase 1 compiled the ten committed archives with each rule by a switch. With both rules off the
refactored code gives every lane length and distance bit-identical to main. No archive or pin is rebuilt.
`bench/fork-lanes.ts` makes the counts.

## Cause

The audit's suspicion (arms held on a straight ray from the node until their lane blocks part, `continuity.ts`) is
right, in two halves. A long hold is harmless on a line that follows the road, and the ray is harmless over a short hold;
each half alone also makes places the other does not.

1. **The hold ends at the last overlap, not where the blocks part** (`separation`, `chainSeparation`, the scan in
   `sideBySide`). Boston `r:4212`/`r:4210` part 57 m out, run side by side and meet again at 350 m: held for 294 m.
   Heathrow `r:1968`/`r:1973` part at 6 m and meet again at 125 to 140 m: held 66 m. `sideBySide` has the same fault (`n:3012`,
   `n:4981`, `n:60`, Zurich `n:3340`: both arms of a loop between the same two nodes).
2. **The held block follows a straight ray.** Where the blocks do overlap for long and the road curves, the ray leaves it:
   Zurich `n:1063` (105 m), `n:2092`, `n:2356`, `n:1098`, Sindelfingen `n:433`. At a lane shared by two branches the hold is also at least the taper, past
   the parting (Zurich `n:3404`, `n:2726`, York `n:61`).

Controlled experiment, one switch each; metres outside the road's block / lane less centreline:

| Road | main | only 1 changed | only 2 changed (widest branch) | both (unrestricted) |
|---|---|---|---|---|
| Boston `r:4212` | 119.6 / 172.5 | 1.1 / -2.6 | 1.5 / 3.0 | 1.1 / -2.6 |
| Boston `r:4210` | 29.5 / 35.4 | 0 / 5.6 | 0.9 / 3.4 | 0 / 5.6 |
| Heathrow `r:1968` | 55.3 / 80.7 | 2.0 / 3.7 | 2.9 / 3.4 | 2.0 / 3.7 |
| Heathrow `r:1973` | 44.8 / 66.6 | 0 / 0.4 | 4.2 / -3.9 | 0 / 0.4 |
| Heathrow `r:9294` (side by side) | 71.9 / -7.5 | 0 / -7.5 | 71.9 / -7.5 | 0 / -7.5 |
| Zurich `r:1064` | 10.9 / 6.2 | 10.9 / 6.2 | 0 / 0.8 | 0.3 / 0.5 |
| Zurich `r:4810` | 7.7 / 3.4 | 7.7 / 3.4 | 2.4 / 0.6 | 1.8 / 0.3 |
| Sindelfingen `r:435` | 5.9 / 4.9 | 5.9 / 4.9 | 0.7 / -1.6 | 0.7 / -1.6 |

Cause proved for these; the synthetic tests T33.4 (rule 1) and T33.5 (rule 2) each fail without their rule, T33.6 without rule 2's restriction.

## Counts

Roads, as main / rule 1 / both rules as landed, the last on fresh builds. "Outside": a lane centre over 2 m outside the road's block
(TASK-402's measure). "Off": over 1 m off its own line beyond the road's end offset. The last two: lane over 3 m longer
than the centreline, or 3 m off its own offset line's length.

| City | outside | off | over centreline | off own length |
|---|---|---|---|---|
| Freiburg | 12 / 10 / 10 | 9 / 7 / 7 | 2 / 2 / 2 | 0 / 0 / 0 |
| Munich | 8 / 8 / 8 | 5 / 5 / 5 | 0 / 0 / 0 | 0 / 0 / 0 |
| Sindelfingen | 4 / 4 / 4 | 10 / 10 / 10 | 2 / 2 / 2 | 2 / 2 / 2 |
| Philadelphia | 14 / 14 / 13 | 5 / 5 / 4 | 3 / 3 / 3 | 4 / 4 / 4 |
| Lübeck | 3 / 3 / 3 | 7 / 7 / 7 | 1 / 1 / 1 | 3 / 3 / 3 |
| York | 3 / 3 / 3 | 6 / 6 / 6 | 0 / 0 / 0 | 0 / 0 / 0 |
| London City | 3 / 3 / 3 | 9 / 9 / 9 | 1 / 1 / 1 | 2 / 2 / 2 |
| Heathrow | 107 / 85 / 81 | 188 / 166 / 163 | 22 / 17 / 15 | 41 / 32 / 30 |
| Zurich | 28 / 25 / 19 | 47 / 44 / 38 | 6 / 6 / 4 | 12 / 10 / 8 |
| Boston | 45 / 43 / 39 | 47 / 46 / 44 | 10 / 9 / 7 | 7 / 5 / 4 |

By kind ("outside", all cities; the last figure is rule 2 without its restriction): forks on a ray 117 / 108 / 44; side-by-side blocks and chains 84 / 68 / 68; a lane gain
or drop with one branch 9 / 5 / 5; neither 9 / 9 / 9. The rest, not the ray:

- Side-by-side blocks keep the trunk's median edge while the reference is the branches' mean line, so at the parting the whole
  block lies up to half a block to the curb (Boston `r:494` 8.4 m, `r:691`, `r:2403`; most of the 68). TASK-080's own rule.
- Converging shifts of 6 to 8 m on Heathrow's `r:3613`, `r:8508`, `r:8523`, `r:8526` (gyratory).
- Heathrow `r:8095`/`r:8096`: the reference line itself is 40 m off at a sharp corner (`corridor.ts`), no transition.
- Two windows on a short road (Zurich `r:1642`, Heathrow `r:2732`).

Cusps follow the same causes (Boston `r:4212#0`, `#1`, Heathrow `r:1968#0`, `r:1973#0`: gone with rule 1).

## Rules

**Rule 1.** The branches have parted once their blocks stay clear for the length of the taper (plus the cuts, side by side).
Later meetings are not this node's fork. 35 roads at Heathrow, 4 at Zurich, 3 at Boston, 4 in Freiburg, none in the other
six. No road is worse than main by 0.5 m in either distance.

**Rule 2, restricted.** Where a branch leaves the strip between the ray and its held place by more than a lane width (3.5 m)
during the hold, the fork follows the ray bent by a smootherstep onto the mean of the branches' lines (TASK-221's `bentRay`).
A fork whose branches share a trunk lane does so only if that lane's split, over the whole speed taper, is over by the parting and all branches are one-way.
Against rule 1 alone: no road worse, no new fold or join step, lane overlap down everywhere but `r:2091`/`r:2093` in Zurich
(+1.4 m², by a net fall of 384 m²).

What the restriction gives up: about 45 roads at shared-lane forks of three cities stay on the ray, with Sindelfingen `n:433`, York `n:61` and Zurich `n:1098`, `n:3404` (the unrestricted rule leaves
51 roads outside at Heathrow, 14 at Zurich, 29 at Boston). Tried for them:

| Variant | Result against rule 1 |
|---|---|
| no restriction | new cusps `r:9730#0` 3.7 m, `r:4276#0` 2.1 m; 31 lane pairs overlap more, by 85 m² |
| shared forks split and blend over the parting length | 36 joins get worse (to 0.3 m); cusps stay |
| shared forks on their own lines, no hold | joins to 2.6 m, 26 pairs more |
| shared only where the fitted taper fits the parting | Zurich `n:1098` +16 m² on its own street, `r:9730#0` cusp |
| shared also needs the whole taper and one-way branches | clean: this one |

| Audit, main / rule 1 / both as landed | Heathrow | Zurich | Boston |
|---|---|---|---|
| width max (m) | 47.8 / 28.5 / 28.5 | 12.6 / 12.6 / 7.4 | 22.5 / 6.8 / 6.3 |
| overlap (m²) | 893 / 762 / 707 | 1402 / 1336 / 1073 | 930 / 423 / 423 |
| lane overlap (m²) | 5163 / 4864 / 4770 | 2214 / 2088 / 1704 | 2551 / 1456 / 1368 |
| bulge (m²) | 342 / 242 / 242 | 184 / 184 / 184 | 355 / 355 / 355 |
| fold cusps | 12 / 9 / 9 | 0 / 0 / 0 | 3 / 1 / 1 |
| joins over 5 cm | 214 / 216 / 216 | 43 / 43 / 43 | 53 / 53 / 53 |

Rule 1 leaves Munich, Sindelfingen, Philadelphia, Lübeck, York and London City identical in every measure; rule 2 moves two
roads in Philadelphia and two in York (`r:1600`, `r:940`). Freiburg: voids 3443 to 3158 m², sharp corners 60 to 59, through nodes over 10 cm 28 to 30
(near 1.5 m at `n:1259`, 0.2 m at `n:1261`: a road no longer in a transition zone the measure leaves out).

## Connectors past a shortened lane

All ten committed archives compile with both rules as landed. A fresh build re-derives every connector: three archives change (Freiburg `pk:2719`; Zurich
`pk:7252`, `pk:7298`; Heathrow four places and five parking facilities); no road or node does. A saved user project whose connectors no longer fit (only
`connector_invalid` or `parking_invalid` errors) loads with them moved to the lane's end, or a lot's mapped portal to the station beside its mouth,
each with a `connector_moved` warning (`src/project/fit-connectors.ts`). It is in the session's first compile, not `openProject`, which does not compile: the good path costs nothing.

## History

- TASK-080: side by side until the blocks part, then one taper. Rule 1 is what it says; rule 2 keeps it on another line.
- TASK-214: `r:1262` (S4) is the one named case that moves with rule 1, still straight (its block from `n:1261` ended at
  `n:1259`, 88 m on). J6 `n:27`, `n:194`, S1, S2, S3 do not. Rule 2 moves none.
- TASK-221/235: carried windows with more lanes on one branch unchanged; ties now pass `forkLine` (none in Freiburg or Munich
  moves at 3.5 m). TASK-364 (one branch), TASK-085 and 385 (placement) not touched.
- `splits-merges`, `carry-tapers`, T25, T33, T34 and V217 city tests pass.

## Pictures

Before is main; after is both rules as landed (Phase 2 state). Boston and Heathrow are rule 1's change, Zurich is rule 2's.
Munich `n:27` is unchanged (identical files, one kept).

`boston-logan-r4212`, `heathrow-r1968`, `zurich-airport-n1063` (`-before`, `-after`), `munich-n27`.
