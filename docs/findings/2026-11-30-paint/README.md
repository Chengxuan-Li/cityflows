# Paint of overlapping arms and leftover marks (TASK-436)

2026-11-30, on main `ac34651c`, the ten committed archives, each in its own marking theme. `bench/paint-overlap.ts` makes the counts. Drawing
only: nothing under `src/network`, `src/sim` or the importer changes, and no archive or pin.

## What draws each class

Two roads' relation: **fork** (both leave or both enter one node), **chain** (arms of one fork further on, past plain nodes), **acute** (they share
a node otherwise), **street** (one street or corridor), **apart**. A line counts where it runs more than 0.2 m inside the lanes of another road of
its grade, in metres and roads. In no city does an edge line run off its own road's lanes. Before the rules:

| City | edge, fork | edge, chain | edge, acute | edge, apart | centre, fork / acute / apart / street | dashes, fork |
|---|---:|---:|---:|---:|---:|---:|
| Freiburg | - | - | - | - | - / - / 1 / - | 4 |
| Munich | - | - | - | - | 0 / 0 / 11 / 37 | 3 |
| Sindelfingen | - | - | - | - | 20 / 20 / 8 / - | - |
| Philadelphia | 222 (13) | 43 | 2 | 212 (33) | - / - / 47 / 20 | 13 |
| Lübeck | - | - | - | - | - / - / 92 / - | 1 |
| York | 47 (7) | - | 2 | 39 (25) | - / - / 6 / - | 0 |
| London City | 23 (4) | 0 | 9 | 56 (17) | 2 / 0 / 5 / - | - |
| Heathrow | 1,635 (157) | 11 | 71 | 2,197 (151) | - / 3 / 44 / 196 | 45 |
| Zurich | - | - | - | - | 9 / 5 / 81 / 262 | 17 |
| Boston | 1,247 (59) | 183 | 40 | 557 (82) | 6 / 7 / 95 / 36 | 30 |

- **Edge lines** (class 2): `buildRoadMarkings` draws them along the road's own lane edges, clipped only by junction outlines and by the mouths of
  arms more than 30 degrees away, so a fork's arms are never clipped. The German theme draws no edge lines. **Rule 1.**
- **Edge, apart** (3,062 m): a third of it is one private airfield road at Heathrow (`r:5145` with `r:4242` and `r:8996`, 1,015 m); the rest is mostly two ways drawn on
  each other (TASK-439), aisles in a street (TASK-432) and Boston's `r:4212` across other decks (TASK-431). Not a paint question; no rule.
- **Chain and acute**: 237 m and 124 m. A rule needs the fork followed along the road, or lines of opposite directions judged; left.
- **Centre lines**: 37 m at forks, 20 of it at Sindelfingen. A centre line bounds the traffic of both its directions, so none goes.
- **Dashes** of both arms are kept: they bound the arm's own lanes (115 m at forks).
- **Median bars**: `sideBySideEdges` (B55), a 0.5 m strip midway between the OSM lines of two differently named roads, also between one-way arms of a
  fork whose lanes overlap: 73 strips between fork arms, 561 m of their 826 m in lanes. **Rule 2.**
- **Keep-clear boxes**: `keepClearMarkings` laid each border and stripe as one straight quad between lane stations. **Rule 3.**
- **Stop lines, arrows, crossings**: roads with a mark that has over a third of its area on another road's lanes: stop or give-way lines 42
  (Heathrow 11, Freiburg 8, York 6, Philadelphia and Lübeck 4, Boston 3, London City and Zurich 2, Munich and Sindelfingen 1), arrows 6,
  crossings 3, keep-clear 7. Seven stop lines looked at: the half-covered ones lie at the end of their own approach, where the next road begins
  (Freiburg `r:1832`, York `r:3370`); the others belong to a short link inside a junction that is no group (Philadelphia `r:1434`, `n:1230`)
  or to a merge or turn whose arms overlap (Freiburg `r:1054`, London City `r:1220`, Heathrow `r:5645`). Cars do stop at each; none is
  a mark without a lane, so "no lane, no mark" would remove nothing. No rule; the arrows and crossings (9 places) were not looked at one by one.

## Rules

1. **An edge line is not drawn inside the lanes of another arm of its fork or merge** (`forkLanes`, `clearOfArms`): both roads leave or both enter one
   node, on one level, of different streets and corridors. The other arm's lane block is taken in by the line's own inset, so the line of the
   arm whose edge is the outline of both is never inside. Of a line so cut, pieces under 0.5 m go, and a piece along which the other arm's lanes
   adjoin (between the node and the overlap). US and UK themes; the German one has no edge lines.
2. **No side-by-side strip in the lanes of two one-way arms of a fork or merge**, nor between there and the node. Two-way streets (B55's cases)
   and strips that stand beside the lanes stay. 2D strip and 3D curb are one function.
3. **A keep-clear box follows its lane**: offsets are taken along the lane's mitred normals, with a vertex at each bend inside the box, so its
   sides stay parallel to the lane. A box on a straight lane is drawn as before to within 1 mm.

3D draws the same shapes (`buildMarkings`, `buildStreet`'s curbs), so it follows.

## Before and after

Metres of line drawn, by kind (road and transition shapes; "node" is lines drawn in junctions), m² of hatch (keep-clear and taper hatches).
Only the kinds with an arrow change; centre, lane, stop, node lines, arrows, crossings, bus and channel paint are equal, and the shapes of every
road and node but edge lines and keep-clear boxes are identical, coordinate for coordinate.

| City | theme | edge | centre | lane | stop | node | strip | hatch m² |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Freiburg | de | 0 | 10,944.1 | 4,725.0 | 633.8 | 1,049.6 | 17.1 → 2.7 | 1,980.7 → 1,986.9 |
| Munich | de | 0 | 30,443.6 | 5,475.4 | 250.8 | 879.8 | 0 | 2,313.9 → 2,319.3 |
| Sindelfingen | de | 0 | 40,852.7 | 3,148.2 | 23.8 | 553.2 | 431.7 → 398.0 | 1,046.3 → 1,050.8 |
| Philadelphia | us | 58,175.9 → 57,932.1 | 12,061.2 | 9,859.9 | 1,713.8 | 1,104.1 | 182.8 → 134.5 | 1,264.3 → 1,264.4 |
| Lübeck | de | 0 | 35,586.8 | 1,730.5 | 447.1 | 1,104.7 | 7.4 | 3,829.5 → 3,837.9 |
| York | uk | 20,461.0 → 20,393.6 | 6,958.5 | 1,243.8 | 543.4 | 789.1 | 26.4 → 7.7 | 1,140.3 → 1,140.4 |
| London City | uk | 43,898.5 → 43,876.1 | 8,575.2 | 5,385.7 | 501.2 | 709.6 | 33.0 | 632.2 → 632.4 |
| Heathrow | uk | 304,252.0 → 302,430.5 | 37,466.3 | 15,580.1 | 1,940.6 | 3,980.8 | 693.5 → 399.3 | 1,335.8 → 1,335.9 |
| Zurich | de | 0 | 215,745.5 | 8,592.2 | 346.4 | 2,340.0 | 568.4 → 475.9 | 4,460.5 → 4,482.5 |
| Boston | us | 190,083.2 → 188,606.0 | 86,171.2 | 10,378.2 | 540.6 | 1,457.8 | 211.2 → 149.0 | 1,454.9 → 1,455.0 |

- **Edge lines**: 3,632 m less (0.6% of what is drawn). 244 roads change, each with a fork arm, and no line is added: Heathrow 161, Boston 59,
  Philadelphia 13, York 7, London City 4. At a sample every 0.25 m of the removed lines, another arm's lanes lie under the line or within 0.16 m beyond
  the road's edge, but for 11 samples (2.75 m) at the arms' node ends. Edge lines in another fork arm's lanes: 3,174 m to 2 m.
- **Strips**: 2,172 m to 1,608 m, all of the change between fork arms (63 pairs of roads). In lanes at forks 561 m to 67 m (10 strips left, where one
  of the streets is two-way).
- **Boxes**: roads whose box is drawn over 0.1 m off their lanes 157 to 3, at most 0.17 m (before: Zurich 74, Lübeck 33, Freiburg 21, Munich 17,
  Sindelfingen 11, Heathrow 1; at most 4.4 m). Of 1,785 roads with a box or KEEP CLEAR, 802 are drawn as before and 983 change, 546 of
  them by more than 1 cm. The text of the US and UK themes follows the lane by the same rule.
- `changed-roads.csv` lists every road whose paint changes, with the metres before and after.

## Pictures

`*-before.png`, `*-after.png`, one camera (`npm run geometry-shots -- --list`):
Philadelphia [n:10](philadelphia-n10-after.png), [n:746](philadelphia-n746-after.png), [n:1166](philadelphia-n1166-after.png); Boston
[n:4224](boston-logan-n4224-after.png), [n:4201](boston-logan-n4201-after.png); Munich [r:589](munich-r589-after.png); York
[r:1187/r:221](york-r1187-r221-after.png); Zurich [n:1063](zurich-airport-n1063-after.png), where only a keep-clear box in the corner moves by centimetres (the
two sets of dashes are the arms' own, class 1), and [r:1185/r:2976](zurich-airport-r1185-r2976-after.png), a strip. Controls without overlap, byte-identical:
Philadelphia [n:837](philadelphia-control-n837-after.png), York [n:21](york-control-n21-after.png).

## Left

- The shape of the forks (TASK-431): Boston `n:4201`, `n:4224` and Zurich `n:1063` are still off the map; their railings still cross the deck.
- Keep-clear text and boxes inside an overlap (Philadelphia `n:746`) stay: the zone is real.
- Stop lines in junctions that are no group, dashes of two arms beside each other, two-way Ys: above.
- `docs/architecture.md`'s B55 sentence does not mention rule 2's exception.
