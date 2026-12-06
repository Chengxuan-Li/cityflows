# TASK-504 — Signals joined by a link with no room run as one controller (package P2b): findings

Branch `task/504-link-signals` from main `533cb198`. Status: **PARKED after two attempts.** The rule works in the
simulation (its test fails on main, London City's seed-3 deadlock at groups 3/10 is gone, airside identical), but two
gates fail: pictures (Freiburg loses a signalised crosswalk on a joined link; group surfaces eat narrow islands in London
City, Lübeck and Heathrow) and overlaps ("none may rise" fails in several causes, traced to traffic moving, as for
TASK-501). No archive is committed: the rule shows only in rebuilt archives (scratch, `D:/cityflows-wt/504-out`).

## Rule

**Two signalised nodes joined by a road whose lane, past the stop line, cannot hold one waiting car
(`stopM < DESIGN_CAR.lengthM + DESIGN_CAR.gapM`, 6.5 m, TASK-501's `markNoRoom` criterion) become one junction group
with one program.** The link becomes an inner road: no stop line, no own crossing, its movements free in every phase,
and TASK-131's box rule admits a car only when it can leave the far node. Groups chain: a group, a signal node, or a
second group joined by such a link merge into one (union-find over `controller` ids). `joinLinkedSignals` in
`src/importers/osm/controls.ts`; no id lists.

Left out: a **signalised crossing between junctions** (TASK-348's `isSignalCrossing`, a two-neighbour signal node). In a
group its crosswalk would lie on an inner road, which carries none, and lose its walk green (attempt 1 did this at
Freiburg `n:545`, the Leo-Wohleb-Straße slip road; attempt 2 leaves them out). Their links (Freiburg `r:951`,
Heathrow `r:3923`/`r:3924`) stay as on main.

**Reason.** A link too short to store a car is not a place to wait: a car held there stands in the next junction's
conflict area or blocks the one behind. Each guidance treats such signals as one junction, not two:

- RiLSA 2015 (Germany): closely spaced signals are one *Knotenpunkt* with one signal program (*Steuerung als ein
  Knoten*), the space between them cleared, not used as storage; intergreens are computed across the whole.
- DMRB CD 123 / TSRGD 2016 (UK): linked junctions with a short link run on one controller (or linked streams) so no
  queue stands between the stop lines; the link's stop line is omitted or treated as an internal one.
- MUTCD 2009 section 4D (US): signals within about 100 ft are operated as one (4D.13 interconnection, 4D.15 for closely
  spaced intersections), with one controller and no stop on the inner link.

(Section numbers cited from memory; none was re-read for this task.)

**Where: import time, not compile time.** A group is a City-model object (`City.junctionGroups`, TASK-131): the editor
shows and edits its one program, the archive stores it, compile and the simulation already run groups. Doing it at
import keeps `src/network` and `src/sim` untouched and needs no second, hidden controller notion. The import already
compiles once with placeholder programs, so the stop lines the rule measures are the final ones. Cost: the bundled
archives must be rebuilt for the rule to show in them (only scratch archives were built here; none committed, as
instructed).

**Ids.** A group absorbed into another still takes its final id (the id is burnt), so no other id moves; a group made
of single nodes takes its id after every other id but the bus stops' (TASK-451 keeps those last). In Heathrow, Lübeck, York and Zurich only the post-import transit
plan ids (`ln`, `sp`, `vt`) shift by the number of created groups; airport and rail ids are identical.

**TASK-501's hold** (keep a car out of a no-room link while its far signal is red) is **not needed** inside a group: the
box rule already does it, and the test shows no car standing on the link. Links whose ends are not both signals (e.g.
LCY `r:2411`, 3 m, uncontrolled into `n:2252`) are not this rule's.

## Where it acts (scratch archives, both attempts)

49 no-room links between signals in 8 cities (Munich and Sindelfingen have none). Merged spans are at most 55 m,
centrelines at most 30 m. London City: groups 3 and 10 (`jg:10049`, `jg:10056`) become one; `jg:10072` takes `n:89`.
Boston: `jg:21560` absorbs `jg:21577`; `n:830` joins `jg:21585`, `n:826` joins `jg:21587`. Freiburg: three groups
absorbed, several nodes joined (`n:18` into `jg:13265`, …). Heathrow: three new groups. York: `jg:13668` absorbs
`jg:13669` with `n:1749`, `n:3282`; two new groups. Zurich: one absorbed, two new. Philadelphia: two node joins.
Lübeck: one new group (`n:598`, `n:602`; the 12 m `r:604` becomes inner).

Lane polylines are unchanged (attempt 1 changed them at `n:545`/`n:2147`; attempt 2 does not). Outlines and group/inner
flags change at member nodes.

## Tests

`tests/sim/T504-linked-signals.test.ts`:

1. Two fixed-time signals 5 m apart (TASK-501's fixture): on the plain city cars stand on the link (main's behaviour,
   the check fails there); after `joinLinkedSignals` and the group program, **no car-step stands on the link** and all
   30 trips complete.
2. 40 m apart: nothing joined.
3. `importOsm` of a synthetic street with signals 14 m apart: one group, two nodes, two inner roads, a program with
   more than one phase, provenance `linkedSignals`, member signals null, the group's id the last one allocated.

LONDON CITY seed 3 morning: main deadlocked at groups 3/10 (120 gridlocked, 784.5 s mean delay); on the branch the
merged group runs four phases of 26 s and the morning drains with none gridlocked (table below).

Tiers (scratch archives in place; none committed):

- `npm run check`: 397 files passed, 1 skipped; 2,878 tests passed, 5 skipped; build ok.
- `npm run test:traffic:light`: 2 files passed; 5 passed, 1 expected fail.
- `npm run test:e2e:light` (ports 5543/5643): 80 passed, 1 skipped.
- `npm run test:city`: 97 files passed, 6 failed; 14 tests failed, all pins of the rebuilt archives: Freiburg's gate
  hash, walk-height and rail-geometry pins; V217's M2 (more short inner roads) and TASK-257's crossing dashes (1,961 to
  1,951: the crosswalk lost on `r:950`, above); TASK-421's counts for Lübeck (one more bus stop unused for
  `junction_group`); the airport archives' reference bytes (London City, Zurich, Boston, Heathrow); and T451's "an
  archive differs only in transit and nextId" in Lübeck, York, Heathrow and Zurich, because attempt 2 first gave the
  new groups their ids after the bus stops'. They now take them just before (`index.ts`); with the four archives rebuilt, T451's test passes in all ten
  cities.
- On the committed state (main's archives, new importer) `bundled-cities` would find the eight changed cities' archives
  out of date: the rule needs the rebuild.

## Overlaps (TASK-447 bench as TASK-496/501 ran it, seed 1, 0.15, 07-10), main / branch

| Cause | Boston | Freiburg | Heathrow | London City | Lübeck | Philadelphia | York | Zurich |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3a lanes beside | 46 / 39 | 9 / 8 | 1 / 0 | 0 / 0 | 8 / 8 | 1 / 0 | 3 / 3 | 2 / 3 |
| 3b roads alongside | 535 / 397 | 1 / 3 | 6 / 7 | 9 / 8 | 0 / 0 | 0 / 3 | 4 / 5 | 61 / 55 |
| 3c merge | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 2 | 0 / 0 | 0 / 0 |
| 4 leaving a place | 1 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 4 / 4 | 0 / 0 | 0 / 0 | 0 / 0 |
| 5 lane change | 3 / 4 | 0 / 0 | 0 / 0 | 1 / 0 | 0 / 0 | 1 / 3 | 0 / 0 | 0 / 1 |
| 7a crossing, pair | 0 / 1 | 0 / 0 | 0 / 0 | 0 / 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| 7b crossing, one node | 10 / 15 | 0 / 4 | 6 / 4 | 53 / 19 | 53 / 53 | 6 / 1 | 1 / 0 | 12 / 11 |
| 7c crossing, two nodes | 14 / 21 | 1 / 2 | 3 / 2 | 1 / 6 | 1 / 1 | 2 / 0 | 0 / 0 | 3 / 3 |
| 8a parked beside | 0 / 0 | 0 / 0 | 0 / 0 | 2 / 2 | 0 / 0 | 6 / 6 | 0 / 0 | 0 / 0 |
| 8b past a parked car | 451 / 437 | 81 / 81 | 299 / 294 | 425 / 408 | 370 / 370 | 439 / 445 | 300 / 296 | 394 / 338 |
| 8c manoeuvre | 12 / 13 | 0 / 0 | 13 / 16 | 8 / 10 | 7 / 7 | 2 / 2 | 4 / 6 | 33 / 37 |
| 10 two levels/apart | 439 / 518 | 5 / 7 | 39 / 44 | 193 / 193 | 3 / 3 | 10 / 10 | 5 / 4 | 241 / 266 |

Munich and Sindelfingen have no such link: their archives and state hashes are identical to main. Freiburg and
Heathrow are attempt 2; the others did not change between attempts.

**Fixed by the rule** (TASK-447 cause B, a car standing on a link between two signals): London City 7b `n:2558` 44 → 0,
Philadelphia 7b `n:1230` 6 → 0 and 7c `n:1232` 2 → 0.

**Rises, traced** (none is two bodies drawn through each other by new geometry; each is traffic arriving elsewhere):

- Boston 7b/7c (also in seed 2: main 11/5, branch 16/18): at `n:563`/`n:2628`, two signal nodes 11 m apart whose
  crosswise lanes `r:3495`/`r:2629` were already there and are not touched; more cars pass there. 7a `n:1903` (seed 1)
  and `n:1848` (seed 2) at untouched places. 10 (two levels) follows the traffic.
- London City 7a `n:2252`: the 3 m uncontrolled link `r:2411` from `n:258`, two cars 2.87 m deep for 20 s (the
  non-signal no-room class, not this rule's; the merged group sends more queue there). 7b `n:258` 1 → 12, same place.
- Philadelphia 3c `n:1740`: a U-turn `r:1750 > r:1749` at `n:1748` into a queue tail on `r:1749`, 0.29 m.
- Freiburg 7b (0 → 4): `n:17` and `n:771` on 5 m inner roads of groups (`r:1429`, `r:1057` in `jg:13265`, which `n:18`
  joined; `r:770`, `r:1574` in `jg:13281`), cars now driven through without stopping, 0.5-1.8 m for 3-6 steps;
  `n:1053` beside-in-junction 0.44 m for 2 steps; `n:444` untouched. 3a at `n:364`/`n:746`: traffic only.
- Heathrow 8c/10, Zurich 8c/10, York 8c: car parks and two-level places away from any changed node.

The literal gate ("none may rise") fails in Boston (5, 7a, 7b, 7c, 8c, 10), Freiburg (3b, 7b, 7c, 10), Heathrow (3b,
8c, 10), London City (7a, 7c, 8c), Philadelphia (3b, 3c, 5, 8b), York (3b, 8c) and Zurich (3a, 5, 8c, 10), as it did for
TASK-501.

## Traffic (mornings 07-10, 0.15, `day-run`, main / branch)

| City | Seed | Completed | Mean delay (s) | Respawns | Gridlocked | Drains |
| --- | --- | --- | --- | --- | --- | --- |
| London City | 1 | 1938 / 1936 | 124.0 / 227.9 | 0 / 1 | 0 / 0 | yes / yes |
| London City | 2 | 1953 / 1952 | 192.3 / 254.5 | 0 / 1 | 0 / 0 | yes / yes |
| London City | 3 | 1896 / 1906 | 784.5 / 210.0 | 0 / 0 | 120 / 0 | yes / yes |
| Boston | 1 | 4337 / 4328 | 497.4 / 553.3 | 80 / 82 | 0 / 0 | yes / yes |
| Boston | 2 | 4289 / 4270 | 410.3 / 544.1 | 47 / 84 | 0 / 0 | yes / yes |
| Boston | 3 | 4300 / 4316 | 533.9 / 423.4 | 72 / 43 | 0 / 0 | yes / yes |
| Munich | 1-3 | identical (state hashes 4230047914, 2462364428, 4205394293) | | | | |

London City respawns, traced (`day-jam`): seed 1 one `box` respawn at `n:149` (exit `r:151` full, a queue spilling about
270 m west); seed 2 one `box` at `n:268` (exit `r:2253` full); a two-car ring at the yield node `n:258` cleared on its
own. The merged group 3+10 runs four phases of 26 s where main ran two programs of three phases of 30 s; one program
serving both nodes gives each approach less green, so the mean delay rises in seeds 1 and 2 (reported, not gated).

Boston seed 2 respawns, traced (`day-jam`, main 47 / branch 84): no ring, none gridlocked on either. They fall at the
places main already respawns at: the merge `n:4384` (7 / 10), full exits `n:3703` (3 / 6), `n:1077` (0 / 5), `n:1028`
(5 / 4), `n:808` (1 / 3), the signal `n:1947` (6 / 7), a movement on `r:1866` (1 / 4). One place is in a changed group:
`n:2314` (joined with `n:829`/`n:830` in `jg:21585`), exit full, 2 / 4. Each is a full exit or a merge in the morning
queue (peak 293 cars standing at 08:30 on the branch), not a deadlock the geometry makes. Seed 3 has fewer respawns on
the branch (72 / 43).

## Airside

`bench/airside-delay.ts --checks --vehicles` on the branch's scratch archives (LCY d1, ZRH d1 `--daily 730`, LHR p1
`--from 6 --to 8`, BOS d1): **identical** to the main 984ebfb8 references in `D:/cityflows-wt/330-pilot/R/roads1204m`
on all four, wall-clock fields ignored. No airside file touched.

## Pictures

Every place of both lists (12-05 on main, 12-06) in the eight changed cities whose frame holds a changed drawn element
(51 frames with six extra close-ups `x-*`), shot on main and on the branch at the same frame (TASK-492's scratch Vite
setup). Freiburg and Heathrow are re-shot on attempt 2. 15 frames are pixel-identical; most others differ only in the
signal heads' phase colours. Pairs here (left main, right branch):

| Place | Result | What |
| --- | --- | --- |
| London City `x-lcy-g3-g10` (groups 3/10) | better, but | the stop lines and heads inside the merged group are gone; the median between `r:2312`/`r:2313` shrinks to a small rotated diamond (**worse**) |
| London City `x-lcy-n89` | better | inner stop line and heads at `n:89` gone |
| London City s12 (Gallions Roundabout) | changed | the stop line on the circulating link is gone, heads at the entries only |
| Boston `x-bos-g3-g20` | better | inner stop lines and heads between the two groups gone |
| Lübeck `x-hl-n598` | worse | the island at `n:598`/`n:602` is smaller (group surface) |
| Philadelphia P17, s28, s46 | better | inner stop lines at `n:1230`/`n:1232` and the 1740 pair gone |
| York s06, s39 | better | inner stop lines and stacked heads gone |
| Freiburg n18 | better | the angled stop lines across the tracks at `n:18` (audit "still visible") are gone |
| Freiburg n1713, s49, s18 | better | stop lines and heads on the short links at Kronenbrücke and Bismarckallee gone |
| Freiburg `x-fr-n545`, s52 | **worse** | the crosswalk across the slip road `r:950` is gone, its walk heads dark, its approach stop line gone |
| Heathrow `x-lhr-n2147`, 54, s07 | better, but | the stacked heads inside the junction are gone; the island between the slip road and the eastern carriageway is eaten by the group surface (**worse**) |

**Why it is worse, and why attempt 2 did not fix it.** Attempt 1 joined the signalised crossing `n:545` into the group;
attempt 2 leaves such crossings out, but the frame is still worse: groups `jg:13290` and `jg:13294` are joined over the
slip road `r:950`, and the crosswalk across `r:950` at the group's edge lies, once joined, on an inner road, which
TASK-131's groups give no crossing. A third attempt would leave out links that carry a crossing (or let inner roads
keep one). The islands are TASK-131's group surface (`buildGroupSurface` in `src/render/layers/nodes.ts`, union plus
closing by `GROUP_CLOSE_M`), which fills narrow medians between inner links; not this package's file.
