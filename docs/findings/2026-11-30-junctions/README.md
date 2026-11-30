# Acute and lobed junctions (TASK-437, Phase 1)

2026-11-30, on main `80ae55f3`, the ten committed archives. `bench/junction-shapes.ts` makes the counts. Experiments are compiles of a copy
of `src` with one step switched; "on 431" means with `task/431-forks`' `continuity.ts` (`101dd676`). No archive or pin is rebuilt and no
traffic was run.

## Ranking by how visible

| | Class | Places | Cause | Rule | State |
|---|---|---|---|---|---|
| 1 | c: block set side by side with no room to ease (also `n:717`) | 7 nodes, 5 cities | proved | do not lay it | patch |
| 2 | b: lane blocks of a chain not lined up where OSM's lines jog | Freiburg mostly | proved in part | contract question | prototype patch, mixed |
| 3 | c: side-by-side block kept on the trunk's median edge (`r:1016`) | 101 of 136 such nodes have surplus lanes | proved | centre the surplus | tried, not clean |
| 4 | b: two or more lanes fanned over under 20 m | 23 road ends | read, not switched | none yet | - |
| 5 | a: V stop lines, crossings in pieces | 8 and 7 places | proved | one band | candidate commit |

## (a) Acute arms

**Is the owner's report (B21, B26, B31) still reproducible?** In part. The cap holds: no acute approach is cut farther out than 10.0 m. What
is left is the crossing and stop gap on top of it at a signal (13.0 to 14.0 m), and lane blocks that overlap beyond the cut.
`acute-approaches.csv` has every entering road end within 30 degrees (chords over 20 m) of another that is not of its arm, street or
corridor: 485 rows with angle, setback, stop distance from the node and the two road surfaces' overlap. Without service roads and aisles (201):

| City | approaches | at the 10 m cap | stop line painted | of these over 12 m | overlap over 1 m² (largest) |
|---|---:|---:|---:|---:|---:|
| Freiburg | 4 | 2 | 0 | 0 | 1 (6.0) |
| Munich | 8 | 7 | 2 | 2 | 4 (15.7) |
| Sindelfingen | 13 | 2 | 0 | 0 | 4 (19.1) |
| Philadelphia | 7 | 7 | 3 | 3 | 7 (43.8) |
| Lübeck | 4 | 3 | 2 | 2 | 3 (10.6) |
| York | 7 | 0 | 3 | 0 | 0 |
| London City | 5 | 0 | 0 | 0 | 0 |
| Heathrow | 64 | 36 | 2 | 0 | 14 (26.0) |
| Zurich | 23 | 16 | 6 | 5 | 10 (17.3) |
| Boston | 66 | 54 | 5 | 4 | 16 (87.7) |

Longest painted: Boston `n:2533` 21.4 m and `n:1052` 16.6 m (a crossing set back far, setback about 5 m, not the cap), Boston `n:463` and
Zurich `n:3041` 14.0 m, Philadelphia `n:642` 13.6 m, the rest 13.0 to 13.3 m (Munich `n:635`). The largest overlaps are lines that meet under
10 degrees (Boston `n:585`, Philadelphia `n:1166`) without a stop line: one asphalt.

**Cause of the V, proved.** Each crossing is placed square to its own arm (`placeArm`, `crossings.ts`); two entering roads 24 degrees
apart are two arms, and a stop line follows its crossing. Pieces: stripes lying in the gore (the outline over the overlap) are dropped.
V stop lines: Munich `n:635`, Philadelphia `n:629`, `n:662`, `n:814`, York `n:1582`, Heathrow `n:4701`, Zurich `n:2978`, Boston `n:463`.
Crossings in pieces (bands within 3.5 m, over 8 degrees apart): Freiburg `n:899`, Philadelphia `n:642`, `n:814`, Lübeck `n:575`, Heathrow
`n:3627`, `n:3632`, Boston `n:463`; the gaps at `n:635` and `n:629` are wider than that count takes.

**Rule (candidate commit).** At a signal, arms that only enter, each crossed, within 30 degrees, take TASK-386's straight band together,
also across the gore. V stop lines 8 to 5, broken crossings 7 to 6 and whole at `n:635` and `n:629`. It applies at four nodes: those,
Philadelphia `n:814`, Heathrow `n:6528`. 16 lanes stop 0.06 to 1.9 m farther back (Munich 4, Philadelphia 9, Heathrow 3); every movement
and outline is identical in the ten cities; one mapped crossing link in Philadelphia moves 0.6 to 1 m and gains a bend and a split. **The
simulations of Munich, Philadelphia and Heathrow change, so traffic has to be run before a merge.** Not taken: `n:662` (32 degrees), `n:463`
(one arm is two-way), York and Zurich (no stripes, crossing off), `n:4701` (a stop sign), `n:899` (34 degrees by its chords, and the
10 m lane of `r:912` has no room). No rule is proposed to shorten the stop distance: TASK-065 measured that lifting the cap loses a quarter
of the morning.

## (b) Lobed groups

**The group surface is not the cause** (measured). It closes the members' outlines and inner roads by 1 m; the largest piece that adds is
1.6 m² in `jg:13287` (`n:651`), 0.9 at `n:717`, 0.1 at `n:744`, 3.8 at `n:1152` (median total of Freiburg's groups 1.2 m²). The lobes are in the
lane blocks and the movement curves under it:

1. **Side by side without room** (`sideBySide`): `n:717` (block from `n:390`, a 2.9 m step eased over 2.9 m, carried through `n:717`), and the
   far end of `r:1171` (`n:403`, 4.3 m over 3.0 m). Proved: with the rule of (c) the worst lane swing at `n:717` falls from 30.5 to
   15.8 degrees and the city's largest join from 1.70 to 0.50 m.
2. **The link at a divide is centred on its mapped diagonal** (`n:652` `r:775`, `n:4` `r:6`). The two-way street ends on its centre line; a link
   mapped `placement=transition` runs from there to the middle of its lanes, so its block starts 7 m off the street's lanes. TASK-089's
   shift needs a side road and an overlap, so none applies. Easing the block along the link (`transition-link.patch`, 9 links at 7 nodes: 6 in
   Freiburg, 1 in Lübeck) cures `n:651`'s neck but pinches the kerb at `n:744`; Freiburg's joins over 5 cm 73 to 77 (new: `n:5`, 0.32 m),
   lane overlap 89.3 to 86.1 m², end overlap 25.3 to 22.0. Tried and worse: TASK-089's own shift there (a 7 m bulge), and a continuation
   node (`r:775` folds).
3. **`placement` dropped by the importer** (`placeRoads`): of 124 one-way roads in Freiburg whose tag moves the block, 34 are placed and 90 left
   centred, up to 3.5 m off, because a placed block must meet its neighbours' and the network eases no offset between roads; one
   refusal runs along the chain. Elsewhere dropped / applied: Philadelphia 5 / 0, Heathrow 6 / 0, Lübeck 1 / 8, Sindelfingen 0 / 3. Set by
   hand, they straighten `n:744`, `n:1152`'s east kerb and `n:717`, but Freiburg gets 14 more joins over 5 cm, 59 m² more overlap and
   11 more sharp corners: the importer's caution is right for today's network. The rule belongs in the network (ease `lateralOffsetM`
   across a seam), a contract change.
4. **Lane gains in a few metres** (`n:651` 2 to 3 to 4 lanes over 2.8 and 4.7 m; `n:1169` 2 to 5; `n:744` 3 to 5 across a node): TASK-080's taper is
   at most half the road. Read from the geometry, not switched. Two or more lanes over under 20 m: Heathrow 8, Freiburg 5, Boston 4,
   Philadelphia 2, Munich, Sindelfingen, Lübeck, Zurich 1 each.

By place: `n:651` 2, 4 and perhaps 3; `n:717` 1 and 3; `n:744` 2, 3, 4; `n:1152`/`n:1169` 1, 3, 4. The shares are judged from drawings, not
measured. Munich `n:27`'s bent lines and `n:647`'s crossing were not traced.

Lane paths straight through that turn 15 degrees or more one way and back within 40 m, one place per 25 m, as all / the mapped lines do it
too / at a group: Freiburg 43 / 9 / 23, Munich 19 / 5 / 13, Sindelfingen 8 / 4 / 0, Philadelphia 36 / 3 / 19, Lübeck 36 / 7 / 14, York 41 / 22 / 11,
London City 27 / 17 / 3, Heathrow 76 / 23 / 22, Zurich 42 / 23 / 11, Boston 27 / 5 / 8. These are candidates, not visible lobes; few were
looked at. `sideBySide` off altogether removes 21 of 354 (on 431), so most come from 2 to 4 or from ordinary junction paths.

## (c) Links bent outward

**TASK-431 does not cure them.** `r:10050` lies 7.1 m and `r:1016` 4.9 m off its line on main and on 431 alike (`r:10048`, `r:2235`, `r:2205` too).
Both are `sideBySide`, proved by switching it off:
- `r:10050` (`n:4874`, 4 + 3 lanes into 4): the block keeps the trunk's median edge, so all 10.5 m of surplus goes to the outer kerb; the
  far end leaves little room, so the hold is cut back and the block is let go 7.9 m from the links' own lines, over 3.2 m.
- `r:1016` (`n:1014`, 2 lanes into 2 + 2): the same edge, on the branches' mean line, 3.9 m over 25.7 m: a gentle S.

Step over taper at all 136 side-by-side nodes (on 431): seven over 1 (Heathrow `n:4874` 2.48, London City `n:1185` 2.29, Philadelphia `n:696`
1.58, Freiburg `n:403` 1.44, Boston `n:3439` 1.35, Heathrow `n:4924` 1.12, Freiburg `n:390` 1.02), the next 0.67. Nodes / with surplus: Freiburg
11 / 5, Munich 8 / 5, Sindelfingen 2 / 2, Philadelphia 8 / 4, Lübeck 2 / 2, York 0, London City 4 / 4, Heathrow 38 / 37, Zurich 24 / 12, Boston 39 / 30.

**Rule (`side-by-side-steep.patch`, applies on main and on 431).** Where a block would ease onto a branch's own line steeper than one in one it
is not laid; the junction keeps its cuts. City totals on 431, all that change but for single counts of width roads, noses and bulge nodes:

| | better | worse |
|---|---|---|
| Heathrow | fold back-steps 7.71 to 0.55 m, cusps 9 to 3, sharp corners 297 to 296 | - |
| London City | lane overlap 204.2 to 184.3 m², fold 0.08 to 0 m, sharp corners 56 to 54 | - |
| Freiburg | largest join 1.70 to 0.50 m, joins 73 to 70, lane overlap 89.3 to 83.7 m², sharp corners 59 to 56 | through lane 1.74 to 5.24 m, through nodes over 10 cm 30 to 32 |
| Philadelphia | marking 0.37 to 0.01 m, through near 1.28 to 1.04 m, sharp corners 19 to 18 | - |
| Boston | bulge 354.5 to 350.0 m², joins 53 to 52 | lane and end overlap +12.2 m² (`n:3439`) |

The other five cities are identical. `r:10050` goes to 2.6 m (its own 2 to 4 lane gain); two of three arrows on `r:4875` go, its lanes being
shorter. At a threshold of 0.5 Heathrow gains 78 m² of bulge; `sideBySide` off costs 2,758 m² of lane and 3,937 m² of end overlap over the ten.
**Centring the surplus** on top brings `r:1016` to 2.8 m and the roads over 2 m off their line from 246 to 212 at Heathrow and 113 to 104 in
Boston, but Freiburg gains a fold crossing, Philadelphia two sharp corners, Heathrow 7.6 m² of lane overlap: no patch.

## Pictures

Before is main. `munich-n635`, `philadelphia-n629`: the candidate. `heathrow-n4874` (`r:10050`), `freiburg-n717`: `side-by-side-steep.patch` on
main. `freiburg-n651` (better) and `freiburg-n744` (worse at the east kerb): `transition-link.patch` on main.

## Not checked

Traffic, capacity, e2e, 3D, the city tier; the patches have no tests; the steep rule's audit was run on its experiment form, the patch only
drawn; aerial imagery, so whether a straight line over both arms is right on the ground; Munich `n:27`/`n:647`.
