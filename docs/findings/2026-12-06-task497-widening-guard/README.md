# TASK-497: widenings use only the room the road has (geometry sprint, group W)

Branch `task/497-widening-guard`, from main `520aa1e1`, merged up to `533cb198`. This fixes the three regressions that TASK-440 phase 2
(PR 103, `gainWidenings`) put on main. The 12-06 re-audit lists them under group W:

- Sindelfingen `n453` (= `s21`)
- Freiburg `x01`
- Philadelphia P35 (= `s40`, `s57`)

Every 440 phase 2 fix is kept:

- Sindelfingen `n:364` keeps its taper.
- Width steps stay at 139 on both main and branch, with the same nodes.
- The Freiburg `n:1367` and Philadelphia `n:1119` guards still hold.

The pairs here show main on the left and the branch on the right, at the same frame. The branch side uses scratch
archives rebuilt with this importer (see "Archives" below).

## Where the building knowledge lives

Buildings exist only as `city.context`, which compile ignores (`docs/architecture.md`, T44). So the OSM importer,
which knows the buildings, records the room on the road itself:

- `Road.sideRoomM` (optional, no schema-version bump, the same pattern as TASK-101's `access`):
  `{ left?, right? }`, per side of travel, `[station, metres]` breakpoints read linearly.
  - Station: metres along the centerline from `from`.
  - Metres: how far across from the centerline the ground is free of buildings, at most `SIDE_ROOM_CAP_M` (15 m).
  - Sampled every half metre from end to end, so it holds right up to the node; simplified to 0.1 m.
  - A side with no building within 15 m is left out; a road with neither side has no field.
- `src/importers/osm/side-room.ts` records it as the last import step (no road is split after it).
- The schema validates it (finite, not negative) and save/open keeps it.
- Compile reads only this field (`sideRoomAt` in `lanes.ts`). A road without it, as in every project built before
  TASK-497, compiles as main does. A profile whose length differs from the road's by more than 1 m is ignored.



## Why the three slipped past 440's guards (`src/network/lanes.ts`)

1. **Buildings and the pavement band were never checked.**
   - `clear()` checked other roads' surfaces and mapped footways within 1.5 m. Buildings were not known to compile.
   - The pavement that `walk.ts` lays along a kerb (2 m) was not reserved either.
   - Freiburg `r:2156` is a trunk with no pavement. Its kerb widened by 3.5 m to 0.26 m from a building outline.
2. **The checks never sampled the stretch next to the node.**
   - The checks sampled the first layout's stations, and the first layout is cut back from a continuation node.
   - At that node, the second layout runs the surface to the node uncut.
   - So the checks never saw the widening where it is widest:
     - the last 2.5 m of Sindelfingen `r:595`
     - the first 7 m of `r:1058`, whose own four-lane block opened 0.9 m into the corner of the building at `n:594`
   - The first layout also has stations only at the line's vertices, 20 m apart on `r:1058`.
3. **P35 is a paint defect, not a room defect.**
   - South Penn Square (`r:1469`, three lanes) widens to `r:1194`'s five.
   - Its lanes move 3.5 m left while its right kerb widens 3.5 m.
   - The footway is 4.4 m away and the buildings are at least 6 m away, so the room rule does not apply.
   - The defect: the edge line stayed on the lanes, left a 7 m unmarked wedge outside it, and jumped at the node.

## The rules

RASt 06 6.1.1 keeps the side space (Seitenraum) for pedestrians. So a widening or taper may use only the room
inside the corridor that is free of buildings and of the pavement band beside the kerb. Both rules below read the
room from `sideRoomM`.

**1. The road before the gain (Freiburg `x01`).**
- Its widened kerb must keep the side space off every building:
  - 2 m of pavement, as `walk.ts` lays it;
  - 0.5 m of safety room where no pavement is laid (`sidewalk=no`, or untagged motorway, trunk, ramp or service).
- The widening is shortened to what fits.
- Where it fits at no length longer than the gaining road's taper, the gain parts on the gaining road, as before
  440. Freiburg `r:2156` goes back to its 12-05 look.

**2. The gaining road (Sindelfingen `n453`).**
- Its own block opens at the node only if its kerb stays out of every building over the stretch that opens.
- Where it does not, the outermost added lane on that side opens later along the road, from the lane beside it,
  at the first hold (half-metre steps) at which its kerb keeps the 0.5 m safety room. This applies only if another
  added lane opens at the node. Otherwise the gain parts on the gaining road.
- On Sindelfingen `r:1058`:
  - lanes 1 and 2 open at `n:594`, and lane 3 opens from 2.5 m over 9.8 m;
  - the kerb now keeps at least 0.6 m off the building's corner, where main had it 0.9 m inside;
  - the road before still takes the taper of the lanes that open at the node, so `n:364` keeps its taper.
- The paint follows the same rule:
  - the late lane parts from its neighbour where the surface opens to it (`opensAt`, `taperHoldM`);
  - the transition road does not take that lane on;
  - the late lane gets no arrow on the transition road, where its arrow would lie on its neighbour's.

**Sampling.** Both checks now sample every half metre, from the layout on to the node, along the reference line.

**3. Edge lines on a widened road (Philadelphia P35).**
- On a road that carries the widening of a gain or drop on the next road (`transitionKerbs`), the edge line
  follows the kerb wherever the kerb runs outside the lanes, as an edge line follows a lane-addition taper
  (MUTCD 3B.09).
- Before, it ended at the node and started again on the wider road's kerb.
- The German theme draws no edge lines, so this changes paint only in the non-German cities.

## Results

### Cities whose compiled geometry changed

With the scratch archives:

| City | Change | Pins |
| --- | --- | --- |
| Freiburg | `r:2156`, `r:1692` | walk unchanged |
| Sindelfingen | `r:595`, `r:1058` | walk re-laid |
| Others | identical (per-road surface and lane hashes) | |

### Cities whose paint changed

Per road, by a hash of `roadMarkingGeometry`:

| City | Roads |
| --- | --- |
| Philadelphia | 5 |
| Heathrow | 6 |
| Boston | 2 |
| Freiburg | 2 |
| Sindelfingen | 3 |
| Munich, Lübeck, York, London City, Zurich | none |

### Places

Every place in both lists was shot for the five changed cities:

- 12-05 `places.json`: the 495 recheck and screen lists;
- 12-06 `places.json`: the 495 new and extra lists.

That is 442 places. Main's images are 495's `520aa1e1` shots, which are pixel-identical to a main re-shoot here.
The first attempt shot all 442. Its paint rule is unchanged here, and per-road paint and geometry hashes match it
in every city but Freiburg and Sindelfingen, so this attempt re-shot those two cities' places and every place that
changed (192). 418 places are pixel-identical to main. 24 changed:

| Place | Result |
| --- | --- |
| Freiburg `x01` | fixed: no widening, the 12-05 look |
| Sindelfingen `n453` (= `s21`) | fixed: the kerb clears the building's corner by at least 0.6 m |
| Philadelphia P35 (`s40`, `s57`) | fixed: the edge line follows the kerb to the node, no wedge, no jump |
| Sindelfingen `n364`, `s20`, `s35` | better: same as `n453`; `n:364` keeps its taper |
| Philadelphia `s02`, `s10`, `s22`, `s25`, P23 | better: the edge line runs on the widened kerb instead of in the road |
| Boston `s10`, `s40`, `s37`, `s59` | better: the edge line runs on the widened kerb instead of in the road |
| Heathrow `n06` | better: the yellow edge line no longer jumps |
| Heathrow `s21`, `45`, `s40` | better: the edge lines lie on the kerbs; at `s21` a 0.4 m tick follows the kerb's own kink at the island nose |
| Heathrow `s56`, Philadelphia `s55` | unchanged (a few pixels) |

None is new or worse.

### Airside

`bench/airside-delay.ts --checks --vehicles` was run for LCY d1, ZRH d1 (`--daily 730`), LHR p1 (06 to 08) and
BOS d1. All four, on the scratch archives, are identical to the main `984ebfb8` references, with the wall-clock field
ignored.

### Traffic

`day-run`, seeds 1 to 3, 07 to 10, main against the branch on the scratch archives:

| City | Completed | Mean delay | Gridlocked | Drains |
| --- | --- | --- | --- | --- |
| Freiburg | 1529, 1507, 1521 on both | 60.7, 59.1, 63.2 s on main; 60.7, 59.1, 63.1 s on the branch | 0 | yes |
| Sindelfingen | state hashes identical | | | |

## Tests

- `tests/network/gain-tapers.test.ts` gains two tests, each importing a small OSM map with one building:
  - a building beside the road before keeps its 2 m pavement;
  - a building at the gaining road's start makes its outer lane open late, with the kerb 0.5 m off.
- `tests/render/T497-widening.city.test.ts`, on cities built fresh from their extracts:
  - the kerbs of Freiburg `r:2156` and `r:1692` and Sindelfingen `r:595` and `r:1058` stay out of the buildings
    and more than 0.35 m from them;
  - the P35 edge lines lie within 0.3 m of `r:1469`'s kerb.
- `tests/project/T14-round-trip.test.ts`: `sideRoomM` survives save and open, an old project omits it, and the
  schema rejects a negative, infinite or missing value.
- The first four fail on `520aa1e1`, and the two gain-taper tests fail with the importer's side room switched off:
  - kerb at 7 m, not ≤ 4 m;
  - kerb at 7 m, not ≤ 5.01 m;
  - Freiburg 0.26 m from the building;
  - P35 edge line up to 7.15 m off the kerb.

## Pins moved

Pins of imported cities move, because imported roads gain `sideRoomM`, and, for Sindelfingen, because of its
geometry at Tor 5:

| Test | Pin |
| --- | --- |
| T44 | Sindelfingen city and compile; Munich city (its compile is unchanged). The assertions are unchanged: context still leaves the network and compile as they are |
| T49, T75 | Munich city (its compile is unchanged); Sindelfingen city and compile |
| T55 | Sindelfingen compile |
| T465 | the generated city's hash (its XML is unchanged) |
| T61, T50, T62, V106, V107 | Sindelfingen |
| V108 | Sindelfingen compile and arrows (the late lane has no arrow on the transition road) |
| V114 | German paint |
| V117 | compile, curbs, German paint, US paint (US paint also has the edge-line rule) |

The rebuilt archives move these pins:

| Test | Pin |
| --- | --- |
| `freiburg.city` | curated build sha; gate state hash `162610491` to `481549040` (1,529 completed, 60.7 s) |
| `walk-height` | Sindelfingen |
| `bundled-cities` | the four airports' archive bytes |

T451, T457 and `bundled-airport-load` (graphs, startup states, boards, transit) are unchanged.

## Contract

- Context stays display-only: compile does not read `city.context`. The context sentence in `docs/architecture.md`
  is unchanged. T44's assertions are unchanged and pass; only its pinned hash values move (see above), because the
  imported network gains the field.
- `docs/architecture.md` gains one sentence beside the TASK-101 paragraph, describing `Road.sideRoomM` and that
  compile uses it.

## Archives

All ten real-place archives are rebuilt with `bench/bundled-cities.ts` on main `c265c16d` (TASK-498) merged in.
Each differs from main's only by `sideRoomM` and its manifest's city hash:

| Archive | Main | Rebuilt | Change |
| --- | --- | --- | --- |
| Freiburg | 5,794,983 | 5,886,874 | +91,891 (+1.6%) |
| Munich | 5,161,657 | 5,265,190 | +103,533 (+2.0%) |
| Sindelfingen | 1,881,559 | 1,951,708 | +70,149 (+3.7%) |
| Philadelphia | 6,495,276 | 6,615,273 | +119,997 (+1.8%) |
| Lübeck | 9,215,310 | 9,378,014 | +162,704 (+1.8%) |
| York | 6,800,464 | 7,117,115 | +316,651 (+4.7%) |
| London City | 5,045,801 | 5,195,942 | +150,141 (+3.0%) |
| Heathrow | 16,994,216 | 17,346,258 | +352,042 (+2.1%) |
| Zurich | 14,124,712 | 14,475,708 | +350,996 (+2.5%) |
| Boston | 12,431,272 | 12,657,957 | +226,685 (+1.8%) |

Airside on the rebuilt archives (LCY d1, ZRH d1, LHR p1, BOS d1) is identical to the `984ebfb8` references, with
`wallS` ignored. The shots, traffic runs and the T497 city test used scratch archives built the same way before
the rebuild.
