# Snow banks and puddles that mirror the street in the tiled view (TASK-716, 2026-12-29)

Round 6b, wave 2, of the Frankfurt A2 tiled view. Decisions taken alone (owner away; the safer,
reversible option, recorded). Builds on TASK-595 (`docs/decisions/2026-12-27-after-weather.md`),
whose "Not done" named both gaps. Everything is drawn by the page from data it already has: no
baked layer, format or contract changes, no rebuild.

## Decisions

- B1. **Banks along the kerbs, from the street layer's kerb strips** (tiled/snow-banks.ts). The
  city mode's banks (render3d/snow-banks.ts) are sampled against the whole place's walks,
  carriageway and free ground, which the tiled page never holds together. Each street tile does
  carry its kerbs (`curbs`: `buildStreet`'s 20 cm strips, sampled every metre, broken at crossings
  and entrances, on both edges of every road at ground level, motorways included), and a kerb is
  where the plough's snow from the carriageway and the shovel's from the walk meet. A strip's top
  faces (normal up) give its sides as their second-longest edge (the longest is the quad's
  diagonal); vertical faces and caps give none.
- B2. **Mounds, centred on the kerb.** Every 1.1 m along those lines, jittered by a hash of the
  place (the same every load), 1.0 to 1.6 m along, 0.45 to 0.65 m across, 0.24 to 0.46 m high, so
  neighbours run into one lumpy bank over the gutter and the walk's edge; a mound within 0.6 m of
  one placed (the strip's other side) is not placed again. The kerb mesh does not say which side
  is the road, so the bank straddles it (the city mode's sit on the free ground beyond the paving;
  B1's data cannot tell free ground). Drawn as instances of one 33-vertex dome per tile (x, y, z and
  angle; radii and height: 28 bytes a mound), placed, turned and scaled in the vertex shader; no
  shadows cast, shadows taken; role `other`, the snow's albedo, so the drawn style's cover snows
  its top as the ground's.
- B3. **When and how much.** One uniform, `cfxBank` (0 to 1): 1.2 times the snow lying, at most 1;
  under After snow times `thinBanks(day clock)`: as left at dawn until 07:00, easing to 0.45 of that
  by 17:00 and so until midnight (the morning after a fall; the clock wrapping past midnight starts
  the day again). Off with Look > Quality's "Wet and snowy surfaces". Height and normals scale with
  it, the footprint a little (70 % at none).
- B4. **Built near the target only, in steps.** A tile's mounds are sampled once the snow lies and
  its kerbs reach within 400 m of the camera's target, nearest first, 600 kerb triangles between
  looks at the clock, 2 ms a frame; shown within that range, hidden beyond. Each street tile's
  bank mesh is made with the tile, empty and hidden, under its own root (the host shows and hides
  roots), so view3d.ts's background compile of the tile's hidden parts compiles the banks' program
  in clear weather: a weather switch still compiles nothing. A tile's mounds go with its geometry.
- B5. **None on rail, water or roofs**: they have no kerbs. Roofs keep TASK-524/581's snow.
- B6. **Cleared roads after snow** (`cfxSlush`): TASK-595's ploughed carriageway drew grey slush
  over a third of it by a 1.7 m noise, a camouflage at every pose. Under After snow only 0.15 of
  that shows (the road wet black asphalt); while snow falls, as before.
- B7. **Puddles and wet paving mirror the street: screen space, a frame late**
  (tiled/street-reflections.ts). A planar reflection (the water's, reflection.ts) draws the scene
  again, once per plane: the streets are not one plane in Frankfurt's terrain, and a second scene
  draw is far over the budget. The drawn style already leaves the frame's colour and depth in its
  frame target (style-pass.ts, new getter `lastFrame`); before the next frame draws over it, it is
  copied at half resolution (RGBA half float, mipmapped: about 3.6 MB at 1600 x 900; the colour,
  and in alpha the distance along the view), with the camera it was drawn from. A wet pixel's
  mirror ray is marched in the world (22 steps from 0.15 m over the surface, each 1.35 times the
  last, about 700 m; sure to 500 m), each step projected into that frame through its camera; where
  the ray passes into what the frame drew (behind it by less than the step), six halvings find the
  crossing, and a crossing that is only behind a thin thing (more than 0.25 m plus 3 % off) marches
  on. A hit takes that frame's colour: sharp in a puddle; on wet asphalt (roughness 0.05 rad) at the
  mip the roughness spreads to and in four taps along the ray's course on the screen, a streak
  toward the viewer. Its weight falls off at the frame's edge and toward 500 m. A miss keeps
  TASK-595's mirror (the sky, the clouds' layer, the facades' fake), so leaving the frame shows no
  edge. A frame late through the camera that drew it, so a turning camera's reflections stay put;
  a moving vehicle's lag a frame. It sits in `cfxMirror`, so every wet element's code takes it
  (roads, walks, markings, decks, flat roofs) and only those.
- B8. **At night what shines shines on.** The hit's colour over 0.5 (lit windows, lamp heads and
  their halos, vehicle lights), times the night, is added on top (`cfxStreetGlow`; 1.5 times the
  wet asphalt's sheen, 0.5 times a puddle's), so lit windows and lights draw streaks on wet
  asphalt as the lamps' map draws theirs. TASK-595's lamp map stays as it was.
- B9. **The switch is Look > Quality's "Reflected scene"** (with "Wet and snowy surfaces"): it
  already says whether reflective water shows the scene; on from Balanced, off in Low. A new
  setting would have changed the city mode's Look panel (a switch that does nothing there) and
  `VisualSettings`; this changes neither. The street draws only while something is wet.
- B10. **Standard draws no street in the wet.** It renders straight to the canvas (no frame target
  to read): its wet surfaces compile the same code with the history off and keep TASK-595's
  mirror. The banks draw in Standard too (look.ts patches their material as it tags them).
- B11. **Clear weather**: no bank is built or drawn (their meshes stay hidden and empty), no copy
  is made, and the wet code's branch is not taken; the only standing cost is the three
  uniforms each wet-capable material carries and a 1 KB dome per street tile.

## Not done

- Banks straddle the kerb rather than lying on the free side (B2); where a kerb runs along a
  parking band they lie between the bays and the walk. Junction corners without kerbs (dropped
  for crossings) have none, which matches a cleared crossing.
- No banks along road edges without kerb strips (roads on decks, graded roads); the motorways at
  ground level have kerbs and take them.
- The street's reflections are screen space: what the frame does not show (behind the camera,
  above the frame's top, hidden behind something) cannot be mirrored and falls back to the sky's
  mirror; at half resolution a mirrored edge steps a little; under rain the puddles' rings scatter
  the mirror ray, breaking the reflection up (as rain does, but in half-resolution pieces).
- Standard has no street reflections (B10).

## Results

1600 x 900, RTX A5000 shared with other agents (another page on the GPU at 38 %), ANGLE D3D11,
the Model style, Balanced. Frame times rAF to rAF with the frame cap off, three windows of up to
240 frames a pose after the loads settled, the base (a6855f16) and this branch alternated page
by page three times: the median of the nine windows' medians and of their 95th percentiles; GPU
time a frame (timer queries round each rAF callback) the same way. Poses: `kais` Kaiserstrasse
looking up the street (10 px/m, pitch 10), `hw` Hauptwache (1 px/m, pitch 55).

| weather, clock | pose | base median / p95 | new median / p95 | GPU base / new |
| --- | --- | --- | --- | --- |
| clear 12:00 | kais | 57.8 / 75.1 | 54.7 / 66.5 | 22.6 / 21.9 |
| clear 12:00 | hw | 37.8 / 49.0 | 34.8 / 49.1 | 14.9 / 15.2 |
| rain 12:00 | kais | 49.9 / 65.0 | 50.0 / 65.3 | 21.4 / 21.1 |
| rain 12:00 | hw | 33.4 / 48.7 | 33.3 / 49.1 | 14.0 / 14.5 |
| after rain 22:00 | kais | 51.6 / 65.5 | 52.9 / 65.6 | 21.1 / 21.6 |
| after rain 22:00 | hw | 36.4 / 49.1 | 37.1 / 48.7 | 17.3 / 16.2 |
| after snow 08:30 | kais | 55.6 / 67.0 | 55.0 / 66.3 | 20.6 / 21.3 |
| after snow 08:30 | hw | 36.1 / 49.0 | 35.6 / 49.1 | 14.5 / 15.6 |

The page is bound by the main thread at these poses (frames 35 to 58 ms against 14 to 23 ms of
GPU), and the shared machine's load moved whole runs by several ms (clear came out 3 ms faster,
which nothing in this change can do). The largest step is after rain at night in the street,
+1.3 ms median and +0.1 ms p95 (GPU +0.6 ms); every other pair is within +0.7 ms median and
+0.4 ms p95. GPU memory added: the copy, 3.6 MB at this size; the banks, 28 bytes a mound
(83,000 to 152,000 mounds built round the probes' poses: 2.3 to 4.3 MB) and a 1 KB dome a street
tile. The banks' building took 170 to 430 ms of main thread a session, spread over frames; the
longest single frame's share measured 5 to 11 ms (the budget, 2 ms, is checked between
600-triangle chunks, and a tile's arrays are made in a frame of their own; what makes the longest
step longer was not found). Pictures: `a2/r2/716/shots/before/` against `a2/r2/716/shots/after/`.
