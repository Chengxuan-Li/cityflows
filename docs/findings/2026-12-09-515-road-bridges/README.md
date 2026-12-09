# TASK-515: road bridges clear the waterways they cross

Branch `task/515-road-bridge-clearance`, from main `3329350d`. It does for road bridges what TASK-509 (PR 121)
did for rail bridges.

Result: in 3D, a road bridge over an open waterway now clears the waterway's navigation class wherever its
approaches leave room. It ramps up at most 8% (4% on a motorway) and holds a level deck over the water. A bridge
held by a junction, a place entrance, a dead end or a tram on the road is left as it is and reported. It is not
forced up. A bridge is one deck: its other carriageways and its separately mapped footways rise with it, or none of
it rises (attempt 2, below). The change is render only: the network profile the simulation reads is unchanged. No
archive or pin moves, and traffic and airside stay identical. All 788 place frames are pixel-identical.

## Attempt 2: one bridge, one deck

Attempt 1 raised the Rehderbrücke's carriageway and left its separately mapped footways on their old arches, so
the bridge split into two decks (`luebeck-rehderbruecke-attempt1.png`). Attempt 2 treats a bridge as a whole:

- **The bridge's ways.** A road crossing, every other carriageway crossing the same water within 15 degrees and
  10 m of it (edge to edge: a dual road's central reserve, its hard strips and a footway between; the bundled
  dual bridges are 2.7 to 8.3 m apart, the nearest separate bridge 22.9 m), and every footway (a footbridge walk
  link, layer 1 or more) crossing the same water within 15 degrees and within a 2.5 m pavement plus its own width
  of either carriageway's drawn edge. The 2.5 m is the pavement `stairEnds` already uses; the path's width is
  added because OSM may map it on its far edge or past a verge. The bundled footways beside their decks lie 0.5 to 3.8 m off the kerb.
- **Footway grade: 6%,** the most DIN 18040 allows a barrier-free public ramp (DIN 18040-3 asks at most 3% of a
  footway, up to 6% with rest landings). A footway rises along its own walk links. A walk node carries the rise
  on only where it joins exactly two footbridge links; anything else (a junction of walks, a landing on ground
  walks, an end) holds it. A bridge with footways ramps its carriageways at 6% as well, on the approaches too, so
  road and footway stay level abreast.
- **As a whole or not at all.** If any crossing of any of the bridge's ways is out of reach, none of them rises.
- **Footbridges hold the road.** A footbridge crossing over a road (or a footway) at a higher layer is a pin
  (`footbridge`), over its width + 2 m, as an overpass is.

The Rehderbrücke cannot rise as one deck. Its footways are 62 m footbridge links that land on ground walks at
junctions 31 m either side of mid-span. Their own grade profile already climbs 5 m in those 31 m (16%), so no 6%
ramp from the landings reaches the 6.05 m the CEMT IV canal asks. The bridge is held whole, by the footways'
landing junctions, and keeps main's single deck: road and footways on one arch. In the bundled places, no bridge
with mapped footways has room to rise (Lübeck 13 crossings, Heathrow 13, York 6, Freiburg 7, Zurich 2, London
City 2), so here attempt 2 gives the same decks as the fallback "raise a road only when no parallel path sits on
the same bridge". The footway lift itself is exercised by the unit test. Attempt 2 also holds two Heathrow dual
bridges that attempt 1 raised one carriageway of: r:1534/r:1539 (a footway beside r:1539; their second channel
is held by a junction) and r:2163/r:2168 (r:2163 held by its dead end).

## The rule (render, `raiseOverWaterways` in `src/render3d/heights.ts`)

**Clearance.** The underside of the deck must clear every open waterway the road crosses, using
`navigationClearanceM` (TASK-509):

- `maxheight` when tagged;
- otherwise the CEMT class: I-III 4 m, IV-Vb 5.25 m, VIa-VIb 7 m, VIc-VII 9.1 m;
- otherwise 3 m on a river or canal, 2 m when tagged `boat=no`, and 1 m on a stream.

The surface over the water is therefore the clearance plus the 0.8 m road deck, which is the depth `geometry.ts`
draws and `levelClearanceM` assumes. It applies over the waterway's drawn width (`waterwayWidthM`), measured along
the road and divided by the sine of the crossing angle, not just at the centre line. Only roads with layer 1 or
more are considered.

**Ramp grade.** Where the deck rises, it falls back to the grade profile at no more than these grades:

- **8% on all-purpose roads and 4% on motorways.** These are the "permitted relaxation" values in DMRB CD 109
  (Highway link design, revision 1) Table 5.1; clause 5.1 says they "shall not be exceeded".
- The desirable maximums are 6% and 3%. They are not used because the rise has to fit into ground that is already
  built up, which is the case the relaxation covers.

The ramp crosses continuation nodes onto the approach roads. Once a deck rises, its own crest (the grade profile's
TASK-175 cubic) is re-graded the same way, so a deck over two channels is level between them rather than wavy.

**Pins.** These hold the road at its grade-profile height. Each one bounds the rise around it to the same grade:

| Pin | Where |
|---|---|
| junction | a node with an outline, a control or a group, or with more than two neighbouring nodes; on a footway, a walk node that is not a plain continuation of two footbridge links |
| end | the end of the mapped road or footway |
| stop | a bus or tram stop, over its stopping length |
| entrance | a place's entrance, ±3 m |
| rail | track on the road (not in a tunnel), within its width + 1 m |
| overpass | a road crossing over it, over that road's width + 2 m |
| footbridge | a footbridge crossing over it, over its width + 2 m |
| tunnel | a road or node below grade |

A deck whose clearance lies beyond its pins' cones is left at its grade profile and reported in
`cityHeights(...).clearance` with the pin that holds it. It is not raised part of the way. No surface is ever
lowered.

**Why render only.** This follows the rail precedent (`raiseRailProfiles`). `laneHeightAt` in
`network/heights.ts`, which the simulation reads to tell levels apart, keeps the TASK-175 grade profile.

- A raised stretch only gains height over ground it already clears (an overpass or a footbridge pins it), so the
  levels the simulation tells apart stay the same.
- The archives, the hashes and traffic do not change.
- The drawn surface, labels and 3D picking all read the raised profile (`gradeAt`).

## Short crossings, main → branch

A crossing is short when the surface is below clearance + deck. "Centre line" is TASK-509's count, taken at the
waterway's centre line. "Over the width" takes the lowest point over the waterway's drawn width, which is the
stricter test the rule applies.

| Place | Crossings | Centre line | Over the width | Raised clear | Roads with a lift | Attempt 1, over the width |
|---|---|---|---|---|---|---|
| Lübeck | 22 | 12 → 12 | 18 → 18 | 0 | 0 | 18 → 16 |
| Heathrow | 28 | 15 → 11 | 22 → 18 | 4 | 6 | 22 → 15 |
| Zurich | 16 | 4 → 2 | 8 → 6 | 2 | 6 | 8 → 6 |
| York | 16 | 2 → 0 | 9 → 7 | 2 | 4 | 9 → 7 |
| Freiburg | 11 | 0 → 0 | 4 → 4 | 0 | 0 | 4 → 4 |
| London City | 6 | 0 → 0 | 0 → 0 | 0 | 0 | 0 → 0 |

No footway is lifted in the bundled places (see attempt 2). Munich, Boston, Philadelphia and Sindelfingen have no
road deck over a waterway. Every raised ramp is at most 8.00%, and the rule takes 10 to 70 ms per place.

The raised bridges are Heathrow's Great South West Road (dual carriageway r:1988/r:1993, both channels), Zurich's
r:4320/r:4321 and York's Skeldergate Bridge (r:2702/r:2703). None has a separately mapped footway beside it.

### Decks still short, and what holds them

| Place | Roads | Held by |
|---|---|---|
| Lübeck | r:564/565 (the Rehderbrücke: its footways' landings) | junction |
| Lübeck | r:197/198, r:305, r:574, r:1485/1488, r:579/580, r:560 | junction |
| Lübeck | r:561, r:591 (the 10.52 m `maxheight` crossing), r:382/383, r:299/300 | entrance |
| Lübeck | r:590 | end |
| Heathrow | r:1997/1998 (both crossings), r:1534/1539 (both crossings, one bridge with a footway), r:2118/2119, r:2149/2153, r:2109/2110 | junction |
| Heathrow | r:2124/2125 | entrance |
| Heathrow | r:2163/2168 (one dual bridge) | end |
| Zurich | r:198/199, r:915 | entrance |
| Zurich | r:916 | junction |
| Zurich | r:4314/4315 | end |
| York | r:106, r:1752, r:192, r:207/208, r:3289, r:3506 | junction (all short only over the width; clear at the centre line) |
| Freiburg | r:1025/1026 | entrance |
| Freiburg | r:296, r:431 | rail (tram on the road) |

Most held decks are short city bridges with a junction or a building entrance at the bank. Freeing them would mean
moving the junction off the bank, which is a network change and not part of this task.

## Places

Every place in both `places.json` lists (the 2026-12-06 recheck, screen and new sets, 147 + 590 + 51 = 788
frames) was shot on main and on the branch with `bench/geometry-shots.ts`, for attempt 1 and again for attempt 2.
All 788 are pixel-identical to main both times (threshold 8 levels). The frames are 2D, and the rule only changes
the 3D surface, so nothing else moves or gets worse.

## Close-ups, before (main) and after (branch)

3D, pitch 10. The Heathrow, York and Zurich branch shots are byte-identical between attempts 1 and 2.

| Place | Main | Branch |
|---|---|---|
| Lübeck, Rehderbrücke (CEMT IV, 6.05 m) | `luebeck-rehderbruecke-main.png`: road and footways on one arch | `luebeck-rehderbruecke-branch.png`: held whole, identical to main. Attempt 1, `luebeck-rehderbruecke-attempt1.png`: the road raised above its footways' arches, two decks |
| Heathrow, Great South West Road over two channels (3.8 m) | `heathrow-great-south-west-road-main.png`: two humps | `heathrow-great-south-west-road-branch.png`: one level deck over both |
| York, Skeldergate Bridge (3.8 m) | `york-skeldergate-bridge-main.png` | `york-skeldergate-bridge-branch.png`: raised 2.73 → 3.80 m |
| Zurich, Eberhard, a service road (3.8 m) | `zurich-airport-eberhard-main.png` | `zurich-airport-eberhard-branch.png` |

## Airside and traffic

Nothing compiled changes, so traffic is identical; `tests/traffic/bundled-airport-load.test.ts` passes unchanged.

## Tests

`tests/network/road-grade.test.ts`, "TASK-515 a road bridge over a waterway clears its navigation class, its
ramps at most 8%", fails on main (surface 4.48 m where 6.05 m is due). With room, the deck clears 6.05 m over the
canal's width, its steepest raised step is 8%, and the network grade is unchanged. With dead ends 50 m away, the
deck is reported as held by `end` and left as it is.

"TASK-515 attempt 2: a road bridge and its footways rise as one, at the footway grade, or not at all" adds a
layer-1 footway 1.5 m off each kerb (`sidewalk=separate`). With the footways bridging 120 m out, road and footways
clear 6.05 m together, both ramp at 6% (the road on its approaches too), and abreast of the deck the footway is as
high as the road. With the footways landing at junctions 25 m out, everything is held by `junction` and nothing
rises. A footbridge across the approach 60 m out holds a deck that rises on its own without it (`footbridge`).

## Limits and risks

- Bridges with mapped footways stay short more often: a footway lands on ground walks, so it rarely has the ramp
  length 6% needs. Every bundled one is held. Letting a footway ramp on over ground walks would need those walks
  drawn as raised structures; it is not done.
- The 10 m carriageway gap and the pavement offset are chosen from the bundled bridges (see attempt 2). A dual
  road whose carriageways cross the water as two bridges farther apart is two bridges.
- Walkers are still drawn at their layer's flat 5 m (TASK-111), on raised footways as on main.
- The rail pin takes any track within the road's width + 1 m, so track beside the road can pin it as well. This
  errs to the safe side.
- Movable bridges (York's Skeldergate is a bascule) get the fixed clearance. A movable span would need less.
- The 3D surface now differs from `laneHeightAt` on raised stretches. The simulation's level checks stay correct
  (see "Why render only"), but anything new that reads `laneHeightAt` for drawing should read `gradeAt`.
- Graph distances leave out node lengths, so a ramp across a junction area is slightly gentler than 8% and never
  steeper.
