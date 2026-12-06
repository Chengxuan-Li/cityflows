# TASK-498: Heathrow arms, the regressions of TASK-449 rule 2, the fork rule and TASK-437 rule B (2026-12-06)

Geometry sprint. The TASK-495 re-audit (`docs/findings/2026-12-06-geometry-audit/places.json`) found four
Heathrow places new or worse since TASK-449 (PR 102) and TASK-437 phase 4 (PR 104), and one minor Sindelfingen
place. Each was traced to its line of code on main `520aa1e1` and fixed by a general rule in
`src/network/continuity.ts`. No id lists.

## The rules

**1. A side-by-side block's ease must not fold the lanes** (`sideBySide`, `blockAlong`). Heathrow 26 (= s22,
e02, s66) at `n:3615` and s65 at `n:3790`: rule 2 of TASK-449 held the slip roads (Southern Perimeter Road,
Airport Way) on the curving gyratory link's line, and their ease onto their own lines bent the lanes 53 and 44
degrees in 2 m (radius 3 to 4 m): the kerb step and the spike. The block's ease may now bend the lanes, on a 2 m
chord, no more than the two lines it blends bend there plus what a 6 m kerb bends (`CURB_RADIUS_M.service`, the
tightest street corner the app draws). If the street's line fails, the block follows the branches' mean line, as
before rule 2; if that fails too, no block. Both places now lie on the mean line (19.7 and 16 degrees). Reason: a
lane is a vehicle path. These are 40 and 50 mph roads; DMRB CD 109's desirable minimum radius at 60 km/h design
speed is 180 m, and a diverge under DMRB CD 122 leaves the main line along a taper, never in a step. A bend
tighter than a junction corner's kerb cannot be part of a running lane. The comparison is with the lines being
blended, so a block on a road that is itself curved is not refused.

**2. A fork follows a two-way street's direction only where that does not draw an S** (`bendForks`, halves
branch). Heathrow x01 at `n:3859`: the halves rule held the one-way branch `r:9510` on Swindon Road's direction
`r:3863`, pulling it up to 5.2 m off its own line before letting it go. The direction's line is now used only if
it holds every branch no more than `OFF_RAY_M` (3.5 m, a lane) farther off its own place than at the node, the
same limit `forkLine` already uses for its own bend. Of all halves forks in the bundled cities only `n:3859`
exceeds it (3.82 m). Reason: a one-way branch leaving a two-way street is its own carriageway from the junction
(DMRB CD 123 priority junction), not a lane of the street; held more than a lane off its own line and released, it
can only swing back in an S.

**3. A block holds only the branches that share the carriageway past the cuts** (`sideBySide`, held subset).
Heathrow s03 (= s63, e03, the corner of w05) at `n:2731`: the block of Chester Road, Camberley Road and Inner Ring
West was refused by TASK-437 rule B because Inner Ring West's ease turned its lanes too far. With no block,
Chester Road and Camberley Road, 8.8 degrees apart, lay over each other on 122 m², which drew Inner Ring West
running through the parapets into Camberley Road as a wide unmarked wedge. The block now holds only the adjacent
branches whose own blocks still overlap 0.5 m past the cuts; Inner Ring West parts from Camberley Road by the cut
(10.5 m), so it is an arm of the junction on its own line, and the other two keep their block (31 m² left where
Chester Road bends in at Camberley Road's start). A block that does not hold the median-side branch lies on its
own branches' mean line; rule 2 applies only when all branches are held. Reason: geometric. Branches that are
apart at the cut do not share a carriageway, so a block for them has nothing to hold together; branches 8.8
degrees apart do share it, side by side, as a merge under DMRB CD 122 runs side by side along its taper.

TASK-449 rule 2, its fork rule and TASK-437 rule B are otherwise unchanged; the Munich and Philadelphia places
they fixed are untouched (their compiled networks are identical to main).

## Results

Only Heathrow's compiled geometry changes. Every other bundled city (Munich, Freiburg, Lübeck, Sindelfingen,
Philadelphia, York, London City, Zurich, Boston) is identical to main in the digest of outlines, cuts, surfaces,
lane lines and stops. All 111 Heathrow places of both `places.json` files were re-shot on the branch: 22 differ.

| Place | Was (12-06) | Now | Note |
| --- | --- | --- | --- |
| 26, s22, e02 | worse | better | kerb step gone; the slip lies on the mean-line block again |
| s65 | new | fixed | step and spike on Airport Way gone |
| s66 | worse | fixed | the right-angled kerb shoulder gone |
| x01 | new | fixed | no S; `r:9510` leaves Swindon Road on its own line |
| s03, s63, e03 | new | fixed | Camberley and Chester Road side by side; Inner Ring West ends at the junction |
| w05 | fixed (with s03's wedge) | fixed | the wedge in its corner is gone |
| w20, s50 | better | better | the kerb step and spike beside the link are gone too |
| w22, s12, s14 | visible | better | the folds and needles of `r:8577`/`r:7607` at `n:1710` gone; both roads on their lines |
| 13, s11, s10 | fixed | fixed | a stray kerb piece beside the slip gone |
| 42, s37, 43, s38 | fixed | fixed | only parked cars or a few anti-aliased pixels |

None new or worse. Heathrow geometry audit (`bench` geometry audit, main to branch): bulge 317.9 to 245.4 m²
(`n:2715`+`n:2731` 78.4 to 3.6), end overlap 1494.7 to 1404.5 m², folds at `r:8577` gone, gap max 0.811 to
0.605 m. Up: lane overlap 4313.5 to 4342.3 m² (`r:2732`/`r:2792` near `n:2790`, the 31 m² above), through-lane
reading 4.196 to 5.156 at `n:3615` (the mean-line block's value of 12-05), lanes more than 2 m outside their
block 69 to 70.

Sindelfingen s06 (= s60, e02) does not trace to these rules' geometry. The pill is the B55 side-by-side kerb
strip (`src/render/side-by-side.ts`) between `r:674` and `r:873`, 2.94 m beside at 13.5 degrees, which appears
since TASK-449's halves rule put `r:674` beside `r:873` at `n:673`. The compiled surfaces part cleanly (no gap for
20 m, then opening steadily); rule 2 above leaves `n:673` alone (0.05 m). Under RASt 06 a separating kerb or
island starts where the carriageways are far enough apart to hold it; a strip where they still touch is the
renderer's to drop. Not changed here: the renderer is outside this task's cause.

Shots: main `520aa1e1` (TASK-495's frames) and the branch, same frame: `heathrow-<place>-before.png` and
`-after.png`; `sindelfingen-s06.png` (unchanged).

## Traffic and airside

Heathrow mornings 07:00-10:00 at 0.15, seeds 1-3 (`npm run day-run`, `--jobs 2 --limit 60`), main `520aa1e1`
against the branch, both on the main archive:

| Seed | Completed | Mean delay (s) | Worst delay (s) | Gridlocked | Drains |
| --- | --- | --- | --- | --- | --- |
| 1 | 4196 / 4195 | 143.5 / 139.8 | 1188 / 784 | 0 / 0 | no / no |
| 2 | 4202 / 4202 | 165.2 / 159.1 | 1615 / 1303 | 0 / 0 | no / no |
| 3 | 4221 / 4221 | 170.4 / 164.6 | 2236 / 2096 | 0 / 0 | no / no |

Mean delay 159.7 to 154.5 s, completed 12,619 to 12,618. Neither drains in the three-hour window, as on main.

Airside (`bench/airside-delay.ts --checks --vehicles`, LCY d1, ZRH d1 `--daily 730`, LHR p1 `--from 6 --to 8`,
BOS d1) against main `984ebfb8`'s references: all four identical, wall-clock fields aside.

## Tests

`tests/city/T498-heathrow-arms.city.test.ts`: T498.1 (the sharpest 2 m-chord bend of `r:3616`, `r:3792` lanes
under 30 degrees; main 52.7 and 43.7), T498.2 (`r:9510`'s lanes within 2 m of its line; main 5.15), T498.3 (the
`r:2732`/`r:2792` overlap under 40 m², main 122; `r:3681`'s lanes on its line). Each fails without its rule.

`npm run check`, `test:traffic:light` and `test:e2e:light` pass. The Heathrow archive is rebuilt on the merged code
(main `533cb198`); every other archive is a fresh build as it stands. The rebuild moves two places' connector
positions (the gateway `p:10636` on `r:3792`, 92.99 to 90.47 m, and `p:10691`) and two Chester Road roadside
parkings' exclusions (`pk:29161`, `pk:29164`), all laid on the compiled lanes. Re-pinned: `T457` Heathrow (rail-only
state 1224201866, stateful 411822702) and `bundled-airport-load` Heathrow (graph, bus stops and startup state; the
flight board is unchanged). The block's width and mean line are summed in the chains' order as before, so a block of
all its branches stays bit for bit (Zurich's graph pin holds).
