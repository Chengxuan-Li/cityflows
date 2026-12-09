# TASK-515: road bridges clear the waterways they cross

Branch `task/515-road-bridge-clearance`, from main `3329350d`. It does for road bridges what TASK-509 (PR 121)
did for rail bridges.

Result: in 3D, a road bridge over an open waterway now clears the waterway's navigation class wherever its
approaches leave room. It ramps up at most 8% (4% on a motorway) and holds a level deck over the water. A bridge
held by a junction, a place entrance, a dead end or a tram on the road is left as it is and reported. It is not
forced up. The change is render only: the network profile the simulation reads is unchanged. No archive or pin
moves, and traffic and airside stay identical. All 788 place frames are pixel-identical.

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
| junction | a node with an outline, a control or a group, or with more than two neighbouring nodes |
| end | the end of the mapped road |
| stop | a bus or tram stop, over its stopping length |
| entrance | a place's entrance, ±3 m |
| rail | track on the road (not in a tunnel), within its width + 1 m |
| overpass | a road crossing over it, over that road's width + 2 m |
| tunnel | a road or node below grade |

A deck whose clearance lies beyond its pins' cones is left at its grade profile and reported in
`cityHeights(...).clearance` with the pin that holds it. It is not raised part of the way. No surface is ever
lowered.

**Why render only.** This follows the rail precedent (`raiseRailProfiles`). `laneHeightAt` in
`network/heights.ts`, which the simulation reads to tell levels apart, keeps the TASK-175 grade profile.

- A raised stretch only gains height over ground it already clears. An overpass pins it, so the levels the
  simulation tells apart stay the same.
- The archives, the hashes and traffic do not change.
- The drawn surface, labels and 3D picking all read the raised profile (`gradeAt`).

## Short crossings, main → branch

A crossing is short when the surface is below clearance + deck. "Centre line" is TASK-509's count, taken at the
waterway's centre line. "Over the width" takes the lowest point over the waterway's drawn width, which is the
stricter test the rule applies.

| Place | Crossings | Centre line | Over the width | Raised clear | Roads with a lift |
|---|---|---|---|---|---|
| Lübeck | 22 | 12 → 10 | 18 → 16 | 2 | 12 |
| Heathrow | 28 | 15 → 10 | 22 → 15 | 7 (2 more partly) | 14 |
| Zurich | 16 | 4 → 2 | 8 → 6 | 2 | 6 |
| York | 16 | 2 → 0 | 9 → 7 | 2 | 4 |
| Freiburg | 11 | 0 → 0 | 4 → 4 | 0 | 0 |
| London City | 6 | 0 → 0 | 0 → 0 | 0 | 0 |

Munich, Boston, Philadelphia and Sindelfingen have no road deck over a waterway. Every raised ramp is at most
8.00%, and the rule takes 4 to 40 ms per place.

"Partly" means that, at Heathrow, the Great South West Road deck rises for the channel it clears. The deck's
re-graded crest then lifts a second crossing on the same road by a few centimetres (2.73 → 2.81 m and
2.38 → 2.39 m), which is still short of that crossing's junction.

### Decks still short, and what holds them

| Place | Roads | Held by |
|---|---|---|
| Lübeck | r:197/198, r:305, r:574, r:1485/1488, r:579/580, r:560 | junction |
| Lübeck | r:561, r:591 (the 10.52 m `maxheight` crossing), r:382/383, r:299/300 | entrance |
| Lübeck | r:590 | end |
| Heathrow | r:1997/1998 (both crossings), r:1534 and r:1539 (second crossing), r:2118/2119, r:2149/2153, r:2109/2110 | junction |
| Heathrow | r:2124/2125 | entrance |
| Heathrow | r:2163 | end |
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
frames) was shot on main and on the branch with `bench/geometry-shots.ts`. All 788 are pixel-identical (threshold
8 levels). The frames are 2D, and the rule only changes the 3D surface, so nothing else moves or gets worse.

## Close-ups, before (main) and after (branch)

3D, pitch 10.

| Place | Main | Branch |
|---|---|---|
| Lübeck, Rehderbrücke (CEMT IV, 6.05 m) | `luebeck-rehderbruecke-main.png`: a short, steep hump | `luebeck-rehderbruecke-branch.png`: a long ramp at 8% and a level deck |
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

## Limits and risks

- **Footways beside a bridge are not raised.** At the Rehderbrücke the separately mapped footways (walk links
  with their own layer, `footbridges.ts`) keep their old arch beside the raised carriageway. Raising footbridges
  over waterways by the same rule would be a follow-up to TASK-262.
- Footbridges crossing over an approach are not pins, so a raised approach could reach one.
- The rail pin takes any track within the road's width + 1 m, so track beside the road can pin it as well. This
  errs to the safe side.
- Movable bridges (York's Skeldergate is a bascule) get the fixed clearance. A movable span would need less.
- The 3D surface now differs from `laneHeightAt` on raised stretches. The simulation's level checks stay correct
  (see "Why render only"), but anything new that reads `laneHeightAt` for drawing should read `gradeAt`.
- Graph distances leave out node lengths, so a ramp across a junction area is slightly gentler than 8% and never
  steeper.
