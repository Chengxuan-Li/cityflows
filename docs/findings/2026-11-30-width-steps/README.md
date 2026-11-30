# Abrupt width steps (TASK-440, phase 1)

2026-11-30, `43736699`; fresh imports equal the committed archives in all ten cities. `bench/width-steps.ts` takes every node of two arms toward two
nodes that turns less than 45 degrees (2,547) and reads both drawn edges (painted road surfaces and the node's own) on rays square to the line. A
**jump** is 0.5 m or more within 0.3 m of road (no taper), a **steep** edge 0.5 m or more within 1 m (a taper of 1 in 2 or worse). Both are in
[steps.csv](steps.csv) (171 places: ways, `width`, `lanes`, `placement`, lane widths, whether the width was read and why not, the step on each side).

| City | plain nodes | tag on one side | lane count | one-way / two-way | same widths | in a junction group |
|---|---:|---:|---:|---:|---:|---:|
| Freiburg | 377 | 1 | 2 + 8 | 0 + 6 | 2 + 4 | 5 + 6 |
| Munich | 119 | | 0 + 2 | 1 + 3 | | 0 + 2 |
| Sindelfingen | 104 | | 0 + 1 | 0 + 5 | | |
| Philadelphia | 133 | | 2 + 2 | 0 + 1 | 0 + 2 | 2 + 7 |
| Lübeck | 248 | 4 | 0 + 5 | 0 + 5 | 0 + 1 | 2 + 3 |
| York | 261 | | 2 + 4 | 4 + 2 | 0 + 1 | 1 + 0 |
| London City | 154 | | 0 + 1 | | 0 + 1 | |
| Heathrow | 568 | | 5 + 6 | 2 + 13 | 1 + 9 | 4 + 7 |
| Zurich | 382 | | 2 + 4 | 2 + 7 | 0 + 2 | 1 + 0 |
| Boston | 201 | | 0 + 1 | 0 + 1 | | 1 + 3 |
| **Sum** (jumps + steep) | **2,547** | **5 + 0** | **13 + 34** | **9 + 43** | **3 + 20** | **16 + 28** |

## The class itself: a `width` read on one side only (5 places)

All are one-way, one-lane roads of one name; the lane runs through (its centre does not move), only the edges step. None has a `placement`. Both roads' markings
are none (German theme, one lane, no edge lines); the generated sidewalk steps too at Nebenhofstraße (the others have mapped or no sidewalks).

| Place | ways | `width` | drawn | step a side | length | how visible |
|---|---|---|---|---|---|---|
| Lübeck `n:2098`, Nebenhofstraße | 965537155 / 965537372 | 6.5, refused (6.5 for one lane, over 4.5) / 4.5, read | 3 / 4.5 | 0.75 m | 47 / 28 m | square shoulders on both kerbs, sidewalk too |
| Lübeck `n:2100` | 965537372 / 1574730330 | 4.5 / 6.5, refused | 4.5 / 3 | 0.75 m | 28 / 19 m | the same |
| Lübeck `n:1382`, Fackenburger Allee | 136957724 / 1347266893 | none / 4.5, read | 3.5 / 4.5 | 0.5 m | 44 / 9 m | square shoulders |
| Lübeck `n:1577` | 151824945 / 1347266893 | 5, refused (over 4.5) / 4.5 | 3.5 / 4.5 | 0.5 m | 15 / 9 m | the same |
| Freiburg `n:1584`, Rotteckring | 442777164 / 536508979 | none / 4, read | 3 / 4 | 0.5 m | 23 / 118 m | square shoulders, between tram grass and walk |

- **Mapped data or not.** Nebenhofstraße's 6.5 m ways have parking lanes on both sides (`parking:left=lane`, `parking:right=half_on_kerb`), drawn as strips beside
  a 3 m lane, and the 4.5 m way `parking:both=no`: OSM maps a real narrowing from 6.5 to 4.5 m, and reading 4.5 m as the lane is right. Fackenburger Allee
  maps 5, 4.5 and no width on three consecutive ways: the 4.5 m piece should be the narrower, but it is drawn the wider, since 5 m is over the lane bound and
  falls to the default 3.5 m. Rotteckring maps 4 m on one of two ways; the other is a guess.
- Below 0.5 m: 6 places more of the same kind, 0.15 to 0.25 m a side (Freiburg `n:105`, `n:684`, `n:1807`, `n:1809`; Lübeck `n:1614`, `n:1615`), faintly visible at most.
- **Where it cannot happen.** A pair of other widths (two-way streets, more lanes) is not a continuation (the lanes do not line up) and gets cuts and a strip:
  7 places (York `n:53`, `n:128`, `n:1773`; Lübeck `n:303`, `n:364`, `n:572`, `n:2367`) step 0.05 to 0.5 m a side over 8 to 13 m and are not visible. Class
  defaults never meet (residential 3 m against tertiary 3.5 m at a two-arm node: none), and no place has a tag read on both sides and a step of 0.5 m.

## The rest: a taper squeezed (not class 7, not changed)

- **Lane gained or lost (13 + 34).** Mapped (`lanes` on both ways); a taper exists (TASK-080, at most half the road) but 41 of the 47 have a road under 20 m
  on one side, so it is 1 to 10 m long: Philadelphia `n:1461` gains 3.5 m in 1.3 m ([image](philadelphia-n1461.png), a hook in the kerb and the edge line),
  Heathrow `n:2162`, Zurich `n:380` (at the city border). TASK-221 carries tapers through plain nodes only for branches; this is its place (`continuity.ts`), or the lane fan of TASK-439. The close-ups looked at (Philadelphia 2, York `n:2130`, Freiburg `n:1477`, Boston
  `n:1338`, Zurich `n:380`, Heathrow `n:9808`) show it plainly in one; a junction mouth hides it in the others.
- **One-way to two-way (9 + 43).** Mapped; the 3 m or so of width goes over the junction's 5 to 8 m strip (slope about 1 in 1 on one side).
  TASK-348's taper needs the road long and straight enough. York `n:1914`, `n:3304` and Munich `n:212` show a lobe or a notch in the kerb.
- **Same widths (3 + 20).** The neighbour's lane taper or a fork's shift reaches the node; not traced.
- **Junction-group members (16 + 28).** The group's outline, not a plain street; Lübeck `n:1571` (3.9 m) is the group's corner.

## Rule and what it moves

At a plain node (no cut, nothing shifting) where two one-way, one-lane roads run on with blocks differing by 0.5 m or more a side, the wider road's surface narrows
to the other's width over 10 times the step, at most half of it (`narrowingEnd`, `lanes.ts`; the wiring is in `compile.ts`). It uses the existing `widenM` of a road end
with a negative value. The widths stay as mapped, so a narrow lane keeps a truthful width away from the node; the painted edges follow (`CLane.narrow`).
The TASK-080 taper (15 m or more) was tried: it made one belly of the 28 m piece and moved a catenary mast, so 1 in 10 was taken.

Alternative considered, not built: read neither width where the other way's was refused (an importer rule). It removes the four Lübeck steps, not Freiburg's, moves Lübeck's archive, and drops a
mapped width that is right at Nebenhofstraße. The bound (4.5 m a lane) that refuses `width=5` on Fackenburger Allee is a separate question.

| Fresh import, ten cities | before | after |
|---|---:|---:|
| Places with a jump | 46 | 41 |
| of these "tag on one side" | 5 | 0 |
| Worst reading over 1 m at those five, m | 0.75 | 0.25 |
| Audit joins over 5 cm, Freiburg / Lübeck | 73 / 31 | 72 / 27 |
| Audit worst join, Lübeck | 0.750 | 0.719 |
| Audit markings | unchanged | unchanged |
| Width measure, roads over 5 cm, Lübeck | 620 | 621 |

- The width measure compares with the nominal width, so it reads the tapers as deviation (`r:2101` 0.74, `r:2327` 0.53, `r:1690` 0.47 m); the width p95 moves from 0.114 to 0.115 and no other audit total changes. The joins measure was made to read `CLane.narrow`
  (`bench/geometry-audit.ts`), since it used the nominal lane width.
- **No archive moves**: all ten fresh imports are byte-identical to the committed files. Without the 0.5 m bound, all 11 places would taper and Freiburg's archive would move (a tram platform at Werthmannstraße grows
  into the freed 0.25 m).
- Compiled: surfaces of `r:1690` (Freiburg), `r:2101`, `r:2327` (Lübeck). Lane count, movements, outlines, diagnostics unchanged everywhere; lane lines of these three get stations
  in the taper, so lane length changes by at most 3.4e-5 m (Lübeck) and 7e-13 m (Freiburg). Lübeck's walk graph has 2 fewer links of 16,795 (the sidewalk follows the taper; its link ids
  shift), Freiburg's is unchanged.
- Pins: no archive hash. The car simulation's Freiburg reference hash reads `r:1690`'s length, changed by 7e-13 m, and Lübeck's walk geometry pins, if any, read its links: neither was run.

Before and after: `luebeck-n1382`, `luebeck-n2098`, `luebeck-n2100`, `freiburg-n1584` (`-before.png`, `-after.png`).

Not checked: traffic, city and e2e tiers; 3D; Heathrow's and most of the 166 other places by eye (class counts come from the reading, not from images);
whether the mapped widths match the ground.
