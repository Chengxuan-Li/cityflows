# Fork follow-ups (TASK-449)

**Rule 1 is in `main` (owner, 2026-12-01); rule 2 is not accepted and not in `main`.** What follows describes both; rule 1 alone is
under "Rule 1 alone".

2026-12-01, base `6ae8eb7a`. The places PR 38 listed, each traced by compiling the ten committed archives with one switch at a
time. Two rules are built, one commit each (`bendForks`, `sideBySide`); the rest is reported. Every committed archive
compiles with both, no connector moves. Archives and pins are not rebuilt.

| Place | Cause | Verdict |
|---|---|---|
| Heathrow `n:2327` (S-bend) | `n:2533`, 28 m on: the side-by-side block follows the mean line of Wayfarer Road and Wallis Road, 2.5 m off Wayfarer Road's own line at the parting. TASK-431's rule 1 ends the hold at 14.5 m (before 151 m), so the block steps back within 15 m, next to `n:2327` | **rule 2** |
| Heathrow `n:8424` (Lines 1, 2) | `fitContinuations` gives each branch half of its 21 m road, since the plain node at its far end also counts as a transition: 0.7 and 0 m of hold where the blocks part at 5 m. What is left is 0.02 m² and a 0.05 m join | not built |
| Heathrow `n:2711` (throat) | rule 1 ended a hold of 80 m; the branches' own blocks have parted at their 10 m cuts, so there is no block to hold. The polygon joins one 3 m lane to two parted lanes over 7.5 m. No rule is at fault; the measure reads the second branch's mouth | none |
| Zurich trunks (`n:1063`, `n:2092`, `n:2089`) | importer: `placeRoads` centres an untagged trunk on its line. The line stays on the main lanes' divider along the whole trunk (aerial below) | importer, reported |
| the same, before the node | rule 2 of TASK-431 bends the fork onto the mean of both branches' lines, so the main lanes stay off their line for the whole hold | **rule 1** |
| Zurich overlap `r:2091`/`r:2093` | the same two causes: 1.75 m of jog across the median at `n:2092`, held over 76 m | **rule 1** (gone) |
| Zurich void `r:2982`/`r:3044` | `n:2981`'s trunk `r:2988` is centred too; before TASK-431 the longer hold hid it (62 m² overlap). The void is the mapped gap of the two carriageways, the 2 m to the bus lane the one of two parallel ways | not a fork rule, reported |

## Rule 1: a bent fork follows the branch the others leave or join

Where the branches have all the trunk's lanes between them and one branch has most, the fork's line bends onto that branch's own line
instead of the mean of all. Carried windows (TASK-221) do so already. Once the bend is over (the taper, 16 to 40 m) the main
lanes are on their mapped line, while the ramp is still held beside them. 4 of the 11 bent forks: Zurich `n:1063`, `n:2092`, `n:2356`,
Boston `n:2041` (a fifth, Zurich `n:2152`, is a carried window and does so already). Six roads in Zurich and two in Boston change; nothing elsewhere.

Without "all the trunk's lanes" it also takes York `n:938`, Heathrow `n:3787` and Boston `n:4224` (an added lane, two shared lanes): their
narrow branches go 2.1, 1.9 and 1.4 m off and `n:4224` overlaps by 7 m² more.

Against the aerial (SWISSIMAGE, TASK-446's method; distance of the drawn left and right edge from the visible one, m):

| Place | Station: main / rule 1 |
|---|---|
| `n:2092`, `r:2093` | 250 m: 0.1, 0.3 / 0, 0.2. 270 m: 0.9, 1.0 / 0, 0.1. 295 m: 1.6, 1.7 / 0, 0.1. 310 m (14 m before the node): 1.6, 1.6 / 0.8, 0.9 |
| `n:1063`, `r:1064` | 205 m: 0.3, 0.3 / 0, 0. 230 m: 0.3, 0.3 / 0, 0. 270 m: 1.6, 1.6 / 0.1, 0.1. 285 m: 2.0, 2.0 / 0.1, 0.1. The ramp's lane too (270 m: 1.6 / 0.1) |
| Boston `n:2041`, `r:4179` | divider, 385 m: 2.1 / 2.1. 400 m: 2.3 / 2.6. 415 m: right edge 0.8 further over the parapet. **Main closer.** The mapped line is 2 m off the paint here (TASK-446), and the trunk runs on from the ramp (0.8 degrees, the two-lane branch 12.4) |

## Rule 2: a street that runs on past a side branch keeps its line

At a split or merge outside the continuation rule (TASK-080's side-by-side block), the block follows one branch's own line where
that branch alone has the trunk's name, its whole lane block at the median-side edge and more lanes than the others, and the branches have
room to part and ease over the whole speed taper. 7 nodes: Heathrow `n:2533`, `n:3635`, `n:4323`, `n:5103`, `n:5653`; Philadelphia `n:473`; and Boston
`n:1814`. 11 roads at Heathrow, two in Philadelphia, four in Boston. `n:2327`'s join goes from 0.151 to 0.01 m and Wayfarer Road's lane
from 2.69 to 0.01 m off its line. No road is farther off its own line than before.

Variants of the same idea against main, with what they break:

| Variant | Result |
|---|---|
| the common shift eased along the mean line, over the hold / hold and taper / spread so that only the branches' difference waits for the parting | folds (Heathrow 9 to 65 / 25 / 12 cusps), sharp corners, joins |
| the widest branch's line | Freiburg `n:1132` becomes a signal conflict (the archive is rejected), Zurich `r:2091`/`r:2093` +50 m² |
| ... where it has the trunk's block (36 nodes) | Munich `r:663` +6.2 m² on a dead-end lane, folds, sharp corners; but Heathrow 79 to 69, Boston 36 to 32, Zurich 18 to 15 roads outside |
| ... and room for hold and taper | Munich +6.2 m², Heathrow `n:3615` near 1.6 to 5.4 m, void `r:3792`/`r:3795` +76 m², Boston bulge +1.1 m²; 79 to 74, 18 to 16 |
| ... and the trunk's street, unnamed roads by class | as above without Munich |
| ... by name, any lane count | `r:6527` and `r:3618` 1.7 to 4.8 and 2.8 to 4.6 m outside, voids +34 m² |
| ... by name, more lanes | **built** |

The wider variants gain most of the 68 side-by-side roads TASK-431 listed as TASK-080's own rule; they need the owner's view on Munich and the gyratory.

## Trunk placement (importer, not built)

| Trunk | Ground along it (edges by eye, m right of the OSM line) | Drawn |
|---|---|---|
| `r:5846` (`n:2092`) | 5 m: -3.4, 7.4. 40 m: -4, 6.5. 120 m: -3.9, 6.6 | -5.25, 5.25 |
| `r:2956` (`n:1063`) | 5 to 170 m: -7, 3.5 | -5.25, 5.25 |
| `r:2961` (`n:2089`) | 5 to 120 m: -3.7, 7 | -5.25, 5.25 |

- Controlled: with these three placed ±1.75 m in memory the jogs at the nodes are 0, overlaps fall by 58.6 m² (`r:5846`/`r:5848` 38 to 0, `r:2091`/`r:2093` to 0) and the
  voids by 169 m² net. With `r:2988` placed, `r:2982`/`r:3044`'s overlap (9.7 m²) goes and the void grows to 37 m² (and 108 m² more at `r:2988`/`r:3016`).
- 48 one-way lane gains or drops of this shape (two branches, unequal, all lanes matched) in eight cities: Freiburg 4, Munich 2, Sindelfingen 1, Philadelphia 6, York 2,
  Heathrow 12, Zurich 13, Boston 8. The three with a `placement` tag (Freiburg `n:447`, `n:453`, Sindelfingen `n:462`) put the trunk exactly on the
  through branch's edge; the other 45 are centred.
- The trunk's jog in the network instead (the trunk shares the through branch's edge at the node and eases back over its taper), all 45: refuted. It moves the jog
  to the trunk, Freiburg `n:536` bulges by 15.9 m² (TASK-385's on-ramp), Philadelphia 12 more joins over 5 cm and one lane fold, Zurich 11 and Heathrow 10 more roads outside.
- Where it belongs: `placeRoads`, as a fallback for an untagged trunk of such a fork, inside its seam loop and `rampDoesNotFit` (the far end and the next road
  decide: `r:2956` ends at a drop). Which branch the line continues is not always the wider one (`n:1063` 2.9 against 0.9 degrees,
  `n:2152` 5.0 against 2.3, `n:2041` 12.4 against 0.8), so it needs a ground check beyond Zurich.

## `n:8424`: the rule tried

A plain far end takes no room from a fork that still holds. For all forks: 10 joins worse at Heathrow (to 0.87 m), six roads over 2 m wider. Only to the
parting, only forks without a shared lane (13 ends): `n:8424` clean and `r:2071` -6.5 m², but York `r:1684` keeps the
ray while its line turns 44 degrees (its lane 2.8 m longer), Heathrow `r:3845` +1.1 m, Zurich `r:1178` +0.8 m.

## Audit

`geometry-audit --bundled`'s measures on the archives as the app opens them, main / both rules. Freiburg, Munich, Sindelfingen, Lübeck, York and
London City are identical in every measure and in every lane length.

| | Philadelphia | Heathrow | Zurich | Boston |
|---|---|---|---|---|
| width max (m) | 5.064 / 4.948 | same | same | same |
| overlap (m²) | same | same | 1072.8 / 1062.4 | same |
| lane overlap (m²) | same | same | 1704.1 / 1694.7 | same |
| bulge (m²) | 50.95 / 51.01 | 242.19 / 242.07 | same | same |
| voids (m²) | same | same | 15644.6 / 15692.2 | same |
| joins over 5 cm | same | 216 / 214 | same | same |
| folds, end overlap, through | same | same | same | same |
| sharp corners | 19 / **20** | same | same | same |
| roads over 2 m outside | 13 / 12 | 79 / 76 | 18 / 19 | 36 / 35 |
| roads whose lanes change length | 2 | 11 | 6 | 6 |

Outside the tolerance, for the owner:

- Philadelphia `n:625`, corner `r:628>r:624`: turns 23.7 before, 32.2 degrees after, over the 30 of a sharp one ([before](philadelphia-n625-before.png), [after](philadelphia-n625-after.png)).
- Zurich void `r:2091`/`r:2093` 193.7 to 241.4 m²: the main lanes no longer lie over the barrier. The ground has 2 m between the
  edge lines; the audit allows 0.5.
- Width on the stretch outside the audit's transition zones: Heathrow `r:5104` 1.60, `r:5658` 1.11, `r:5656` 0.38, Boston `r:1130` 0.58, `r:4181` 0.36, Zurich `r:2357`
  1.20, `r:68` 0.68 m. The zones end earlier; the lanes themselves are nearer their own line (`r:5104` 4.16 to 3.33 m, `r:5658` 4.30 to 3.35) or
  as far (`r:68`, `r:2357`), except Zurich `r:4810` 3.51 to 4.15 and Boston `r:4181` 3.51 to 3.69.
- `r:4810` is 2.40 m outside its block (1.76): the ramp's hold is clipped to half its road.

## Rule 1 alone

The ten rebuilt archives against `68405c0b`, the same measures. Eight cities are identical in every measure; of the exceptions
above, Philadelphia's `n:625` and all of Heathrow's are rule 2's. Six roads change in Zurich, two in Boston; no archive's connector
or strip moves.

| | Zurich | Boston |
|---|---|---|
| overlap, lane overlap (m²) | 1072.8 to 1062.4, 1704.1 to 1694.7 | same |
| voids (m²) | 15644.6 to 15692.2 (`r:2091`/`r:2093` 193.7 to 241.4) | same |
| roads over 2 m outside | 18 to 19 (`r:4810` 1.8 to 2.4) | same |
| width outside the zones (m) | `r:2357` 0.59 to 1.20, `r:68` 0.35 to 0.68; `r:5839` 0.60 to 0.04, `r:1064` 0.29 to 0.06, `r:2093` 0.34 to 0.04 | `r:4181` 0.17 to 0.36; `r:4179` 0.18 to 0.11 |
| joins over 5 cm, folds, corners, bulge, end overlap, through | same (none moves over 5 mm) | same (`n:2041` 0.015 to 0.020 m) |

## Pins that would move (left)

`test:city`: 379 passed, 8 skipped, 2 failed, both for one reason: Heathrow's archive is no longer a fresh build (`bundled-cities`, `T451-stops`). Three
kerb strips are 0.3 m shorter, since their lanes are: `pk:29228` (`r:4148`), `pk:29236` (`r:4207`), `pk:29297` (`r:5104`). Nothing else in it
changes; fresh builds of Zurich, Philadelphia and Boston equal their archives. No other city pin moves; the traffic tier, its hashes and the airside gates
were not run (17 roads at Heathrow and Zurich, and Philadelphia's and Boston's mornings, change by at most 4.2 m of lane).

## Pictures

`-before` is main, `-after` both rules: Heathrow `n2327`, `n5103`, `n4323`, `n3635`, Zurich `n1063`, `overlap`, `n2356`, Philadelphia `n473`, `n625`. Unchanged, one
picture each: Heathrow `n8424`, `n2711`, Zurich `void`. Aerial overlays are not in the repository, and no picture of Boston was added;
`bench/aerial-places.ts` makes them (three trunk places added). Heathrow has no open imagery.
