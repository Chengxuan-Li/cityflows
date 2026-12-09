# TASK-509: rail retaining walls by context, and bridge clearance

Branch `task/509-rail-walls-bridges`, from `task/514-terrain` (`99042a3d`, on main `1e6646c4`). Owner item 5 of
the 2026-12-09 run: "refined railway retaining wall (adapt sloped/vertical according to context), bridges (leave
enough height, especially over river)".

Result: cuttings and embankments now pick a grassed 1:1.5 slope or a vertical retaining wall per side and per
stretch, from what stands beside them. In flat 3D a cutting is now visible at all: on main its floor and walls lay
under the ground plane, and only the parapets showed. Rail bridges over waterways now clear the waterway's
navigation class. No bundled rail bridge rises. The ones that cross a waterway already clear it, or are held by a
pin (a tram stop on the bridge) within the ramp grade; those are reported, not forced. Road bridges are not
covered (see below). Airside is identical on all four reference days. The 2D places are pixel-identical.

## Rules and the values used

### 1. Slope or wall (render, `src/render3d/rail.ts`)

Each side of a cutting or an embankment is judged edge by edge (2 m samples). It gets a slope where the slope's
footprint is free, otherwise a vertical wall.

- **Free** means the footprint, out to the slope's reach (1.5 x the depth or height), covers none of these:
  - a building
  - a road or junction surface
  - water (an area, or a waterway's ribbon at its drawn width)
  - track at grade
  - land of another use (a residential, commercial, retail or industrial area the track itself is not in)

  It must also stay inside the `landuse=railway` area the track lies in, where there is one. The property edge is
  read from landuse because the archives carry no cadastre.
- **Slope: 1:1.5, grassed.** DB Ril 836 (Erdbauwerke) gives 1:1.5 as the regular inclination of cutting and
  embankment slopes in ordinary soil, with flatter slopes only where a soil report asks for them. Eurocode 7
  (EN 1997-1) has no fixed inclination: it asks for a stability check. Network Rail NR/L2/CIV/065 (earthworks)
  does the same for new work, and its existing earthworks are mostly 1:1.5 to 1:2. 1:1.5 is the steepest value the
  standards accept without a special case, so it takes the least land. It was already the embankment's slope on
  main (TASK-260), so cuttings and embankments now agree.
- **Wall:** concrete, vertical.
  - A cutting's wall runs from the formation to a 0.9 m parapet, as on main.
  - An embankment's wall is the existing TASK-260 wall.
  - Always a wall: the ends (abutments, wing walls 4 m), the deck end of an embankment, and the side beside a flat
    bed (another track at grade).
- **Smooth runs, no slivers:**
  - A wall run shorter than 10 m grows along the ring into the slopes beside it until it is 10 m long.
  - Then any slope run still shorter than 10 m is walled.
  - Walls only grow, so no slope enters a footprint without room.
  - Where a wall meets a slope, a wing (concrete triangle) closes the gap.
- **Open ground:** on flat ground the cutting's floor and slopes write the stencil that the water uses (TASK-488).
  The ground plane, its cover and the basemap skip those pixels, so the cutting is visible, and no tree is placed
  in it.

Counts per bundled place (2 m edges; main has no cutting sides, every one is a wall):

| Place | Cutting walls | Cutting slopes | Embankment walls, main → branch |
|---|---|---|---|
| Munich | 1,026 | 151 | 923 → 1,723 |
| London City | 1,117 | 46 | 181 → 546 |
| Boston | 444 | 361 | none |
| Zurich | 79 | 0 | 1,525 → 3,219 |
| Heathrow | 255 | 0 | none |
| Freiburg | none | none | 1,207 → 1,952 |

The embankment walls grow because main sloped every embankment side, even where the slope ran under a building,
a road or another track. Those sides are now walls. Most bundled rail is urban and tight, so walls dominate.
Boston's subway cutting by the airport is the one long stretch with room on one side.

Build time of the rail meshes (`buildRail`, median of 5, Node, both trees under the same load): Munich 564 → 638 ms,
London City 1,177 → 1,255 ms, Boston 85 → 128 ms, Zurich 1,024 → 1,025 ms, Heathrow 926 → 955 ms, Freiburg 721 →
714 ms. The obstacle index is built only when the first structure edge asks for it. Polygons are prepared only
when a footprint reaches their box.

### 2. Bridge clearance (network, `src/network/navigation.ts`, `src/network/rail.ts`)

A bridge deck's underside clears every open waterway it crosses. The headroom over the bank comes from these
sources, in order:

1. `maxheight:physical`, else `maxheight`, when tagged.
2. The `CEMT` class's minimum height under bridges (ECMT Resolution 92/2, AGN annex III):
   - classes I to III: 4 m
   - classes IV to Vb: 5.25 m
   - classes VIa and VIb: 7 m
   - classes VIc and VII: 9.1 m

   5.25 m is the value for two layers of containers on IV and Va. 7 m is for three layers; the brief's "Va
   5.25–7.0 m" is that range, and the lower bound is used.
3. Otherwise 3 m on a river or canal (small craft and canoes), 2 m on one tagged `boat=no`, and 1 m on a stream or
   ditch (flood debris).

The water surface already lies 0.3 to 2 m below the bank (TASK-488), so the real air draught is that much
larger.

The importer keeps `cemt`, `maxheightM` and `boat` on waterway lines. This schema addition is described in the
brief. It needs no version bump, and old files still open. `compileRail` records each crossing of bridge track and
waterway (`RailGraph.waterways`), and `railHeights` lifts the bridge's level to `clearance + 1 m deck`.

These clearances are kept from main and now cited:

- **Over roads: 4.7 m.** RAA/RAL give 4.50 m, plus a 0.20 m reserve (EBO/RAA practice).
- **Over track: 6.0 m.** EBO §9 and Ril 997 allow a 5.50 m contact-wire height, plus the catenary system height.

The ramp grade stays as on main: 40‰ for rail and 6% for trams.

- EBO §7 allows 40‰ on S-Bahn and secondary lines, and on new lines.
- BOStrab allows trams far steeper than 6%.

**Where the rise is infeasible:** the existing pin rule holds the deck. Pins are switches, level crossings,
platforms and road surfaces at grade. Each pin bounds the structure within the grade cone, so a waterway
clearance never yields a grade above the mode's limit, and a pinned bridge stays where it is (tested: a bridge
pinned 70 m each side tops out at 70 x 4% − 1 m).

**EBO 12.5‰ on main lines: parked after two attempts.**

- Attempt 1: 12.5‰ for `usage=main`.
  - Munich: bridges short of their road or track clearance 5 → 10, total deficit 5.9 → 25.9 m.
  - Freiburg: 31 → 36 short, 82.7 → 141.8 m.
  - London City: 4 → 6.
  - Zurich: deficit 27.1 → 37.0 m.
- Attempt 2: 25‰.
  - Munich: 6 short, 16.0 m.
  - Freiburg: 36 short, 112.5 m.
  - Zurich: 32.5 m.

Both made existing bridges lower than the roads and tracks under them. The model pins switches and platforms at
grade, and in a dense station area the rise of a real main line starts beyond the mapped extract. 40‰ stays, as
the brief allows for S-Bahn.

### Clearance results

Survey of every bundled place after the rebuild. Underside = deck level − 1 m deck, over the bank.

**Rail bridges over waterways:** 16 crossings, all in Freiburg. London City, Zurich, Munich, Boston, Heathrow,
Philadelphia and Sindelfingen have none. Lübeck and York have no rail bridges.

| Freiburg | Waterway (rule) | Needs | Underside | Result |
|---|---|---|---|---|
| Main line and S-Bahn over the Dreisam (10 tracks, -700..-625, 320..346) | river, `boat=no` | 2 m | 2.07 to 4.70 m | clear, not raised |
| Tram, Kronenbrücke (rt:13071, rt:13078) | river, `boat=no` | 2 m | 0.54, 0.57 m | **infeasible, kept**: the tram stop on the bridge pins it |
| Tram, Kaiser-Joseph-Straße bridge (rt:12216, rt:12509) | river, `boat=no` | 2 m | 0.13, 0.14 m | **infeasible, kept**: level junction and stops at both ends |
| Tram, Schwabentorbrücke (rt:11978, rt:11988) | river, `boat=no` | 2 m | 0.00, 0.13 m | **infeasible, kept**: same |

By class: CEMT none crossed, `maxheight` none, small craft (3 m) none, `boat=no` (2 m) 16 (10 clear, 6
infeasible), stream (1 m) none. Raised: **0**. The Freiburg tram bridges sit at street level on mapped junctions;
the Dreisam lies about 2 m below its banks there, so the water still passes under them in the picture (see the
Kronenbrücke pair).

**Road bridges: not covered.**

- Road heights are grade-based (`network/heights.ts`, 5 m per grade, 60 m ramps), and the simulation reads them.
- The compiled city carries no context, so a waterway rule there would be a network change for another feature.

Survey of road bridges (grade ≥ 1) over waterways, underside = surface − 0.8 m:

| Place | Crossings | Short | Where |
|---|---|---|---|
| Lübeck | 22 | 12 | canal, CEMT IV (5.25 m): r:197/198, r:560/561, r:564/565 at 4.2 m; rivers tagged `maxheight` (6 m, 9.72 m): r:305, r:574, r:590/591 at 4.0 to 4.2 m; r:1485/1488 at 2.1 m over a 3 m river |
| Heathrow | 28 | 15 | rivers (3 m): 0.15 to 2.96 m |
| Zurich | 16 | 4 | river (3 m): r:4314/4315 at 1.42 m, r:4320/4321 at 2.47 m |
| York | 16 | 2 | river (3 m): r:2702/2703 at 1.93 m |
| Freiburg | 11 | 0 | |
| London City | 6 | 0 | |

Lübeck's swing bridge and London City's bascule (Woolwich Manor Way) are movable; a fixed clearance does not
apply to them. This is a follow-up for a road-heights task.

## Places

Both places lists were shot on main (`1e6646c4`, scratch worktree) and on the branch, all cities, with
`bench/geometry-shots.ts` against scratch Vite servers (5809, 5810), trees off as in the audits:

- 12-05: `docs/findings/2026-12-05-geometry-audit/places.json`
- 12-06: `docs/findings/2026-12-06-geometry-audit/places.json`

788 frames in all: 147 re-check, 590 screen, 37 new and 14 extra. **All 788 are pixel-identical** (no pixel differs by more than 8 levels).

These frames are 2D, and the change is 3D and context data only (the waterway tags render nothing in 2D).
**None new, none worse.**

## Close-ups, before (main) and after (branch)

3D, flat ground, `--mode test`, the same camera on both servers.

| What | Main | Branch |
|---|---|---|
| Sloped cutting: Boston subway by the airport. Main: hidden under the ground, parapets only. Branch: open; a grass slope to the south where the land is free, a wall to the north beside the road. | ![](boston-sloped-cutting-main.png) | ![](boston-sloped-cutting-branch.png) |
| Walled cutting: Munich Hauptbahnhof approach, between tracks at grade. | ![](munich-walled-cutting-main.png) | ![](munich-walled-cutting-branch.png) |
| Walled cutting: London City DLR by Hartmann Road, beside housing. | ![](lcy-walled-cutting-main.png) | ![](lcy-walled-cutting-branch.png) |
| Embankment beside buildings: Munich, Landsberger Straße. Main sloped under the houses; branch walls. | ![](munich-walled-embankment-main.png) | ![](munich-walled-embankment-branch.png) |
| Embankment with room: Munich, approach to a road bridge, grass where the yard is free. | ![](munich-grassed-embankment-main.png) | ![](munich-grassed-embankment-branch.png) |
| River bridge: Freiburg main line over the Dreisam, already clear of its 2 m (unchanged deck); the abutment banks turn to grass. | ![](freiburg-dreisam-rail-bridge-main.png) | ![](freiburg-dreisam-rail-bridge-branch.png) |
| River bridge, infeasible: Freiburg Kronenbrücke tram, held by its stop, kept and reported. | ![](freiburg-kronenbruecke-tram-bridge-main.png) | ![](freiburg-kronenbruecke-tram-bridge-branch.png) |

## Airside

The reference days were run as in `330-pilot/R/roads1204m/run.sh`, with `--checks --vehicles`, on main and on the
branch:

- London City d1
- Zurich d1, `--daily 730`
- Heathrow p1, 6–8
- Boston d1

Each result is identical in every field but wall time:

| Day | Completed | Mean delay | Peak stuck 5 min | End stuck | Overlaps |
|---|---|---|---|---|---|
| LCY d1 | 150 | 13.2 s | 0 | 0 | 0 |
| ZRH d1 | 726 | 373.8 s | 1 | 0 | 0 |
| LHR p1 | 160 | 1,662.2 s | 10 | 0 | 0 |
| BOS d1 | 993 | 555.9 s | 5 | 0 | 0 |

Zurich's archive was rebuilt (five waterway lines gain `boat`), and the day is still identical.

## Traffic

The change reads nothing the simulation reads: rail heights and render only, and context tags. Traffic is unchanged: `test:traffic:light` (Munich morning, T53 pedestrians) passes on its unchanged state pins, and Freiburg's gate keeps its state hash and bars on the rebuilt archive. Traffic delta: none.

## Archives and pins

Rebuilt once with `bench/bundled-cities.ts`. Four archives move, each only by waterway tags in the context; the
compiled networks, demand and transit are unchanged.

| Archive | Before | After | What moves |
|---|---|---|---|
| Freiburg | 5,886,874 | 5,887,407 | 41 waterway lines gain `boat` |
| Lübeck | 9,378,014 | 9,378,333 | 16 lines gain `boat`, `cemt`, `maxheightM` |
| York | 7,117,115 | 7,117,187 | 6 lines gain `boat` |
| Zurich | 14,475,708 | 14,475,773 | 5 lines gain `boat` |

The others are byte-identical: Boston 12,657,957, Heathrow 17,346,255, London City 5,195,942, Munich 5,265,190,
Philadelphia 6,615,273, Sindelfingen 1,951,708, town 712,955, grid5x5 51,281.

Pins moved, each by the rebuild's waterway tags only:

- the Zurich archive byte pin in `tests/city/bundled-cities.city.test.ts`
- Freiburg's `city.json` hash in its gate (`tests/city/freiburg.city.test.ts`); the gate's state hash and bars hold

Each carries a TASK-509 comment.

Not moved:

- Lübeck and York (no byte pin; the staleness test rebuilds them and passes)
- the compiled-graph, transit, state and flight-board pins in `tests/traffic/bundled-airport-load.test.ts` (4 passed)
- the unit, city and traffic tiers' state hashes

## Tests

- `src/render3d/rail.test.ts`, "TASK-509 a cutting slopes where it has room and stands on a retaining wall beside a
  building". The cutting is 2+ m deep, with a building on its north side:
  - south: a 1:1.5 slope (its midpoint at half depth)
  - north: a wall, with nothing beyond it
  - the floor and slope are open ground

  It fails without the room rule (every side a wall: `expected -Infinity to be close to -1.6`).
- `tests/network/T72-rail-heights.test.ts`, "TASK-509 a bridge over a waterway clears its navigation class, within
  the ramp grade". It checks:
  - VIb 7 m, IV 5.25 m, `maxheight` 9.72 m
  - a river and a stream under the 4 m layer default
  - a pinned bridge held at 70 x 4% − 1 m
  - grade ≤ 4% throughout

  It fails without the clearance line (`expected 4 to be close to 7`).

Tiers on the branch:

- `npm run check`: 399 files passed, 1 skipped; 2,893 tests passed, 5 skipped; build ok.
- `test:city`: 105 files, 500 passed, 8 skipped.
- `test:traffic:light`: 5 passed, 1 expected fail.
- `test:e2e:light`: 80 passed, 1 skipped.
- `tests/traffic/bundled-airport-load.test.ts`: 4 passed.

Touched specs: T488 water, T74 overhead lines, V105 terrain, V98 view3d, T62 (two cases), T64 (two cases) and T73
tram stops pass. Two local-only frame gates (skipped on CI) sit at their 10% edge on this machine (software GL,
about 230 ms frames) on the base as well:

| Gate | Base `99042a3d` | Branch |
|---|---|---|
| T62 3D rail on/off | 228.6 / 208.2 = 1.098 (pass) | 231.8 / 209.9 = 1.104 (fail) |
| T64 moving trains on/off | 242.7 > 239.8 (fail) | 242.3 > 240.0 (fail) |

The branch adds about 0.6 points to T62's 3D ratio (the open cuttings' floors and slopes, and the stencil
footprint).
