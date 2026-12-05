# TASK-437 phase 3 and TASK-371: acute and lobed junctions, stub inner roads (2026-12-05)

Sprint package 2a. The TASK-492 re-audit groups 31 visible places as D (acute and lobed junctions) and 2 as H (stub
inner roads). This package shot them on main (`e31cf7b9`) and on the branch at the same frame, found the cause of the
worst one by experiment and fixed that cause with one network rule. Everything else in the group stays as it was, for
the reasons below.

## The rule: a mapped transition runs on from the lanes it continues

Freiburg `n:651` (Schnewlinstraße), the group's worst example. Northbound Schnewlinstraße is a two-way street down to
`n:652`, where it parts into two carriageways. OSM maps the first stretch of the southbound carriageway, `r:775`, as a
`placement=transition` way: its line runs from the street's centre line to the carriageway's own middle, while the
lanes themselves run straight on. The importer (TASK-264) makes such a way one-way with its block centred on its line.
Centred on that diagonal, the four lanes left `n:652` up to a lane width off the street's lanes and swung back: the
kerb lobe west of `n:651` and the dividers in an S.

The rule (`transitionShifts`, `src/network/junctions.ts`, called from `compile.ts` after the continuation layout):
at a junction cut that the continuation layout leaves alone, a mapped transition's block starts where the road it
continues lies, left edges together (TASK-071), and runs on along that road's heading through the cut; between the
cuts a quintic Hermite eases it onto its own line (no curvature at either end, so the lanes meet without a kink). The
node's cuts are worked out again and its roads laid out again. Reason: OSM's `placement=transition` says the way's
line moves between two placements while the lanes do not. Geometric argument: a lane's path through a junction is
continuous in position and heading, so the block leaves the cut where the lanes it continues end (TASK-071's left-edges
convention places it), not where the mapped line happens to cross the cut.

It keeps its line where easing would draw something worse:

- **a lane gain or drop** at the cut (`r:1177` at `n:4`, two lanes into one): lined up, the added or dropped lane
  stood out of the next road's kerb;
- **a transition continuing a transition, or a chain of transition ways** (`r:1423`, `r:1424` at `n:1422`): eased at
  one way's cut only, the lanes bent at the plain joint to the next way (join gap 0.04 to 0.11 m);
- **an ease tighter than 5 m radius** (`TRANSITION_RADIUS_M`), inside the AASHTO design passenger car's turning path
  (minimum inside radius 4.4 m, centreline radius 6.4 m). There the mapped line already turns the lanes. The eases
  Freiburg and Lübeck ask for are either 5.5 m and wider (`r:775` 5.5, `r:818` 5.9, `r:877` 40) or 3.8 m and tighter
  (`r:201` 3.8, `r:810` 3.4, `r:19` 3.0, `r:1708` 2.3, `r:833` 1.7, Lübeck `r:1813` 2.0); without the limit the ramp
  `r:833` bent the island kerb at `n:832` into an S and Lübeck's `r:1813` kinked a kerb at Lindenplatz.

Three roads take the rule, all in Freiburg: `r:775` (`n:652`/`n:651`), `r:818` (`n:413`) and `r:877` (`n:131`, a
0.5 m ease, nothing visible). Every other city's compiled network is identical to main (hash of outlines, cuts,
surfaces, lane lines, stop positions and movement paths), Lübeck included.

Tests: `tests/network/transition-divide.test.ts` (the divide eases onto the street's lanes; a tight one and a chain of
transition ways keep their lines). Each fails without its part of the rule.

## The contract question

May the network ease a road's `lateralOffsetM` onto the next road's, so that `placement` need not be dropped (90 roads
in Freiburg)? **Yes, as a network rule, and this package does it for the case it can reach.** The importer's half (keep
`placement` instead of dropping it) is in `src/importers/` and needs an archive rebuild, both package 2b's. The network
half is what `transitionShifts` does: the lane block follows the placed road at the cut and eases onto the next line
inside the network, with no schema change (`startShift` is TASK-089's existing field). If the importer keeps more
placements, the same rule serves them; the radius limit and the gain or drop condition then say where it stops.

## Places

Shots of the 37 group entries of `places.json` (the 33 D and H places, some of them with a second frame) on main and
on the branch, same frame. Then every place of `places.json` in
Freiburg and Lübeck (150; 91 and 59): pixel-compared, 5 differ visibly, all in Freiburg, 2 more by under 30 pixels
of anti-aliasing (`s41`, `s54`); Lübeck is identical.

| Place | Result | Why |
| --- | --- | --- |
| Freiburg `n:651` (Schnewlinstraße) | **better** | the west kerb no longer swings out at `n:652`; dividers run straight into the carriageway. The lobe on the west kerb north of `n:651` stays (the street's own width step, class G) |
| Freiburg `n:413` | **better** | the blob east of `n:413` is gone; a small bump stays at `n:412` (a lane gain, class G) |
| Freiburg `n:799`, `n:2168` | unchanged | continuation pairs: the layout of `continuity.ts` (2b) places them, the rule does not run there |
| Freiburg `n:744` (`r:1177`/`r:1078`) | unchanged | lane drop at the cut (kept, see above) |
| Freiburg `n:828`, `n:18` (at `n:39`), `n:1152`, `n:430`, `n:1234`, `n:1713`, `n:403`, `n:900`, `n:1784` | unchanged | no transition there, or one the rule keeps (radius, chain) |
| Munich `n:27`, `n:124`, `n:212`; Sindelfingen `n:87`, `n:453`, `n:198`, `n:241`; York 33; London City 13 | unchanged | no mapped transitions in these cities; the networks are identical to main |
| Heathrow w20, w21, w22, 13, 26, w07 | unchanged | gyratory links and side-by-side roads: `sideBySide` in `continuity.ts` (phase 1's `side-by-side-steep.patch`), package 2b's file |
| Zurich Z25, Z09, Z07; Boston B51 | unchanged | carriageways mapped crossing in an X near the divide (Z25 `n:976`, Z09 `n:50`): an importer or continuity matter |
| Philadelphia P15 | unchanged | identical network |
| Lübeck L13 | unchanged | identical network |
| Freiburg `n:776` (H) | unchanged | see TASK-371 below |
| Philadelphia P17 (H) | unchanged | see TASK-371 below |

Counts: 2 better, 35 unchanged, 0 worse; no new or worse place in Freiburg's or Lübeck's 150.

Pictures (`*-before.png` main, `*-after.png` branch): `freiburg-n651`, `freiburg-s60` and `freiburg-s23` (the
Schnewlinstraße divide from three frames), `freiburg-n413`, `freiburg-s09` (`n:413` from the south).

## TASK-371: the two stub places

- **Freiburg `n:776`**: the kerb spur on the west side is where `r:831`'s five lanes meet `r:777`'s two at a group
  node: a lane drop inside the group surface. The surface takes in the wider block; a straight kerb needs the group's
  outline to taper the dropped lanes (class G, lane gain or drop), which is drawn by the group surface in
  `src/render/layers/nodes.ts` (package 2c) or laid out by `continuity.ts` (2b). No small rule in this package's files.
- **Philadelphia P17** (Benjamin Franklin Parkway at Cherry Street): the stop line, signal heads and turn arcs in the
  middle of the parkway belong to an inner road of the junction group whose inner node is signalised. Removing them
  changes that signal's control and so traffic in Philadelphia; TASK-371's owner decision (2026-11-27) keeps the lane
  graph as it is (TASK-375 changed the measure instead). Not a geometry rule; left for the lead.

## Audit, traffic, airside

Geometry audit (`npm run geometry-audit -- --bundled freiburg,luebeck`), main to branch: Freiburg roads with a width
step over 5 cm 371 to 369, line length outside the surface 14,198 to 14,199 m, marking outside 14,707 to 14,708 m,
J2 width p95 2.865 to 2.878 m; every other figure identical, joins over 5 cm 72 to 72 (`n:286`, the far end of
`r:775`, 0.004 to 0.047 m). Lübeck identical.

Mornings 07:00 to 10:00 at 0.15, Freiburg (Lübeck's network is identical to main), main / branch:

| Seed | Completed | Mean delay (s) | Worst delay (s) | Gridlocked | Drains |
| --- | --- | --- | --- | --- | --- |
| 1 | 1,527 / 1,528 | 60.3 / 59.8 | 305 / 284 | 0 / 0 | yes / yes |
| 2 | 1,508 / 1,508 | 59.0 / 57.8 | 253 / 258 | 0 / 0 | yes / yes |
| 3 | 1,522 / 1,522 | 61.3 / 61.2 | 294 / 253 | 0 / 0 | yes / yes |

No failed, unfinished or respawned trip in any run. Pin moved: Freiburg's morning state hash (`freiburg.city.test.ts`,
4133998151 to 1547576930, the seed-1 run above) and Freiburg's 3D walk mesh (`walk-height.city.test.ts`; the
sidewalks follow the kerbs at `n:651`/`n:652` and `n:413`).

Airside (`bench/airside-delay.ts --checks --vehicles`, London City d1, Zurich d1 `--daily 730`, Heathrow p1 06:00 to
08:00, Boston d1): every figure identical to main's `984ebfb8` references except wall-clock (London City 150 completed,
13.2 s mean delay; Zurich 726, 373.8 s; Heathrow 160, 1,662.2 s; Boston 993, 555.9 s). The airports' compiled networks
are identical to main.
