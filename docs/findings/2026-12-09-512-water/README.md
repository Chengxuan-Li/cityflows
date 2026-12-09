# TASK-512: reflective water with waves (2026-12-09)

Owner item 2 of 2026-12-09: reflective, blurry water with waves. Built on TASK-510's branch
(`task/510-visual-fx`, ec0da23a).

**Result.** Reflective water is on from Balanced up. The water reflects TASK-510's sky, near-mirror
when calm, and wind waves (and a river's current) tilt and roughen it. It costs the GPU at most
+1.4% at London City and Munich. The reflected scene (buildings, bridges, banks and trees mirrored
in the water) is a separate switch, off in every preset. It costs about 1% while the camera stands
still, because it is cached, but +12% at London City while the camera moves, after four attempts.
Low draws the flat water as before: all 788 places are pixel-identical to TASK-510's branch.

The owner's reference pictures (canal reflections; a bridge between banks) arrived mid-task. What
they asked for, and what this branch does about each, is in "The owner's references" below.

## Method

Code: `src/render3d/water-shader.ts` (the surface), `src/render3d/reflection.ts` (the reflected
scene), and `src/render3d/water.ts` (the surface mesh, currents, fetch and levels). Each rule and its
reason is also in the header comments.

- **Surface.** TASK-488's water body keeps its banks. Its top is drawn as a second mesh at the same
  level, with a patched `MeshLambertMaterial` (`onBeforeCompile`). This keeps three's lights, shadows,
  haze (`fog: true`) and TASK-510's tone curve, which all still apply to the water. Low and the drawn
  styles draw the body whole, exactly as before.
- **Fresnel.** Schlick's approximation with n = 1.33, so F0 = 0.0201: 2% of the light is reflected
  looking straight down, and all of it at a grazing angle. The water mixes its own lit colour with
  what it reflects by that factor. The light the water sends up from below is 0.55 of the palette's
  water colour lit as land. At the full palette colour, the palette's pale blue water hid every
  reflection.
- **Calm water reads as a mirror.** Seen from the map's usual 30 to 60 degrees, Fresnel's law
  reflects only 2% to 6%, yet calm water looks like a mirror, as in the owner's reference: the eye
  adapts to the water's low contrast. So the reflectance is the larger of Fresnel's and
  0.7 × exp(−σ² / 0.03), where σ² is the waves' slope variance. Calm canals and rivers reflect
  about 70% (slightly darker than what they mirror); a lake under a breeze (σ² about 0.03) about a
  third of that; rough water falls back to Fresnel's law. This is a perceptual choice, not physics,
  and says so in the code.
- **Sky.** The reflected ray samples TASK-510's `skyColour`, so the water follows the sky's time of
  day and the night palette. A ray that waves tilt below the horizon is folded back up.
- **Sun glint.** A GGX highlight with Smith visibility. It sits in the water's own `RE_Direct`, which
  wraps three's Lambert term, so the sun's shadow applies to the glint too.
- **Waves by water type** (the wind and rain are TASK-511's weather's, `Scene3D.weather`, through
  `waterWindOf` and `setWaterWind`):
  - **Wind waves.** The Shore Protection Manual (1984) gives fetch-limited growth: the significant
    height and the peak period for a wind over a fetch. The fetch is taken as twice the water body's
    mean width (2 × area / perimeter), its typical span. Four directional waves at λp, 0.61, 0.37 and
    0.23 λp, spread round the wind, travel at the deep-water speed.
  - **Wind.** The weather's `windMs` and `windFromDeg`. Its speed is at roof height, taken as the
    10 m wind the growth law asks for. The clear day's is 511's fair weather: Beaufort 2, 3 m/s
    from the west-south-west (250°), the prevailing wind over Central Europe and the British Isles.
    Before the merge with 511 the water had its own breeze, 2.5 m/s from 247.5°; at 3 m/s the
    waves are about a fifth taller, which changes the clear-day frames by at most 5 levels of 255
    (York Ouse, reflective and with the reflected scene, against the frames below).
  - **Canals** come out calm, by physics rather than by a constant. A 15 m canal has ripples 7 cm
    long, effectively a mirror. Its current is 0.1 m/s: a canal is still but for locks and ships.
  - **Rivers flow.** Surface boils (about the flow's depth across, a tenth of the width, 1 to 10 m)
    and the waves drift with the current along the OSM waterway's direction. OSM draws waterways
    downstream. Speeds: river 0.8 m/s (lowland rivers run 0.5 to 1 m/s), stream 0.5 m/s. The drift
    uses a two-phase flow map (Vlachos 2010), so the pattern never stretches.
  - **Lakes, harbours and docks** are still, with wind waves only. A lake a kilometre across gets
    waves about a metre long.
  - **Rain** roughens the water twice over: 511's rain blows at 8 m/s (Beaufort 5), so the
    fetch-limited waves grow, and its moderate rain, taken as 5 mm/h (the AMS's moderate band is
    2.5 to 7.6 mm/h), adds 0.01 to the slope variance (0.02 at 10 mm/h, an assumption). Snow
    settles on water without stirring it; only its wind counts.
- **Blur.** Waves shorter than about 4 px would shimmer, so they fade out. Their slope variance
  becomes roughness instead (variance-keeping, as Toksvig's filter). Calm water keeps Cox and Munk's
  wind-free variance 0.003, so no reflection is mirror-sharp.
  - The reflected scene is sampled from a mip chain at the level of the blur cone, 2σ × L, where L is
    how far the reflected point lies from the water (read from the reflection's depth). The blur
    therefore grows with the height above the water and with the roughness: a bridge's foot is sharp
    and its top is soft.
- **Reflected scene: a planar reflection.** The camera is mirrored in the water's plane. The
  reflection layer (buildings, bridges, piers, rail structures, banks, trees, the sky and the sun) is drawn
  into a half-resolution HalfFloat target with a mip chain and a depth texture. An oblique near plane
  (Lengyel 2005) clips what lies below the water. Chosen over the other methods:
  - **Screen-space reflection** needs the frame and its depth in a target: TASK-510's multisampled
    target, whose resolve alone cost +60%. It also cannot show what the screen does not, such as a
    bank's far side, a bridge's underside or anything above the frame's top edge, which a pitched map
    view reflects most.
  - **A reflection probe** puts every reflection at infinity, so a bridge's reflection would slide
    away from the bridge across a river.
  - **The planar reflection** is exact at the water's level. It is redrawn only when the camera, the
    light or the reflected objects change; the waves only move where the water samples it.
  - **One plane per view:** the level of the water body nearest the orbit target. TASK-488's levels
    differ by at most 1.7 m.
  - **Edges.** Where a reflected ray meets only sky, the blur still reaches the object beside it
    (L is taken as the camera's distance), so a reflection's edge is soft instead of stepping in
    the half-resolution target's pixels.
  - **While the camera moves** the reflection is redrawn every second frame (attempt 3), and the
    view draws one more frame when it stops. A single jump after the view stood (a click on the
    map's controls, a set view) draws at once.
- **Animation.** The 3D view draws on demand, so with moving water in view it redraws at up to
  30 fps. The waves hold still for a viewer who prefers reduced motion. In test mode they also hold
  still unless the view draws continuously, so that existing tests that compare consecutive frames
  (T62, V105) still repeat.
- **Panel** (Effects group):
  - **Water:** Flat or Reflective. Standard style only; the drawn styles keep their flat water.
  - **Reflected scene:** a switch, enabled with Reflective, marked "Costs more while moving: off in
    every preset". It is the owner's main wish; it can be turned on by hand at any preset.
  - **Presets:** Low gets Flat; Balanced, High, Ultra and Cinematic get Reflective. Settings stored
    before TASK-512 take their preset's water.

## The owner's references

Two pictures from the owner (not copied here): calm canal water mirroring trees, buildings and a
bridge; and a bridge between stone and grass banks.

- **A near-mirror reflection, darkened, streaked, softly blurred.** The calm-water mirror above
  makes it near-mirror and slightly darker (70%). The streaks are the waves already there: on a
  canal, ripples a few centimetres long that tilt the reflection in thin bands across the view;
  on a river, the current's boils. The blur is the mip chain at the blur cone. Trees are back in
  the reflection (attempt 3). The reflected scene still fails the 10% rule while the camera moves
  at London City, so it stays a switch, off in the presets (the frame cost below).
- **Water below the bank, with an edge chosen by context.** TASK-488 already does this, and this
  branch keeps its rule: the water lies 0.3 to 2 m below the bank (a tenth of the water's width),
  and the bank is a stone quay wall where the water is walled (a canal, harbour, dock, lock or
  basin), within 14 m of a road or building, or at a pier; a sand slope at a beach; and a grassy
  slope otherwise. The reason is TASK-509's: built-up water is held by walls, open water by
  slopes. Only the archive's water polygons and their neighbours decide it, at render time.
  - **New: a wet contact line.** A band 0.1 m tall along every quay wall at the waterline, the
    wall's colour at 0.35, set 2 cm out from the wall. It shows only with reflective water, so
    Low is unchanged.
  - Not changed: the height range (TASK-488's 0.3 to 2 m against the reference's 0.5 to 1.5 m),
    because the archives and the height rules stay as they are.
- **Bridges: deck, fascia, railings, underside and piers.** Bridges already draw a deck slab with
  a 0.8 m fascia, railings, an underside (0x899b99, which the sun does not light, so it reads dark
  in the reflection) and piers from the ground to the deck.
  - **New: pier feet.** Over TASK-488's lowered water the piers stopped at the bank's level and
    hung above the water. A pier standing in water now gets a foot from 0.6 m below the water's
    level up to the pier's base, in the pier's colour, with shadows. It shows only with reflective
    water. The height rules (TASK-515) are untouched.
- **Not done here:** the warm low sun and the autumn trees (other tasks).

## Frame cost (the 10% rule)

`bench/visual-fx.ts --set water`, 3D, canvas 1920 x 1080, the first framing (the whole place),
Chromium on the GPU (ANGLE D3D11, RTX 4070 SUPER), no vsync.

- **Variants:** Balanced with flat water (TASK-510's Balanced, the base), with reflective water, and
  with reflective water and the reflected scene.
- **Rounds:** one warm-up round, then 9 rounds of 600 frames, alternating the variants. The cost is
  the median over the rounds of each round's ratio to its own base. GPU time is TASK-510's timer
  query.
- **Two camera modes:**
  - **Still:** TASK-510's method. The camera stands while every frame is drawn.
  - **Orbit:** new, `--orbit`. The camera turns 0.1° a frame, so anything cached by view is redrawn
    every frame. The reflected scene needs this mode: standing, its cache hides its cost.

Final code (attempt 3, with the calm-water mirror):

| Effect | London City still | Munich still | London City orbit | Munich orbit | Lübeck still / orbit | From Balanced up |
|---|---|---|---|---|---|---|
| Reflective water (sky, waves, glint, mirror) | +1.0% | −2.5% | +1.2% | +0.3% | −1.6% / +1.1% | **on** |
| Reflected scene (on top of reflective water) | +1.2% | +1.3% | **+12.1%** | +1.2% | −2.8% / +0.1% | **off** |

All attempts at the reflected scene, orbiting:

| Attempt | London City | Munich | Lübeck |
|---|---|---|---|
| 1: the whole picture at half resolution, trees in | +20.7% | +37.8% | +34.9% |
| 2: frustum cropped to the water on screen, trees out | +15.0% | +12.1% | +7.2% |
| 3: as 2, redrawn every second frame while moving, trees back in | +12.1% | +1.2% | +0.1% |
| 4: as 3, target at a third of the canvas instead of half | +12.5% | −1.9% | not run |

Base: 0.37 to 0.40 ms of GPU time a frame at London City and Munich (rounds where the GPU's clock
dropped read 0.6 ms for every variant alike), 0.55 to 0.76 ms at Lübeck. Only London City and
Munich gate. Lübeck is the water-heavy place: the Trave, the Elbe-Lübeck canal and the harbours.

Attempt 4 shows that the remaining cost is not the target's pixels but the second draw of the
city's geometry: London City's view takes in the docks' long waterside rows of buildings. Attempt
4 was reverted (half resolution looks better for the same cost).

Sources: `frames-still.json` and `frames-orbit.json` (attempt 3, the final code; measured before
the soft-edge change, which adds one texture read where the reflection is sky);
`frames-attempt4-orbit.json`; `frames-attempt2-*.json`; `frames-attempt1-*.json` (7 rounds).

- **Cropped frustum (attempt 2 on):** the mirrored frustum is cropped to the water's areas on
  screen, with a margin, so what cannot reflect into visible water is culled; off-picture samples
  fall back to the sky.
- **Half-rate redraw (attempt 3 on):** while the view moves, the reflection is redrawn every second
  frame; between, the water samples the last one, a frame behind.
- **Reflective water** passed at its first attempt in both modes (attempt 2: +3.6% / −0.4% still,
  +1.4% / +0.7% orbiting, before the mirror). The first run's still mode
  (attempt 1, 7 rounds) read +21.9% at London City. Its base rounds were split between 0.37 and
  0.55 ms, the GPU's clock changing state, as its rounds show. The 9-round runs (the table) do not
  split. A Munich +18% in attempt 1's orbit is the same effect: rounds 6 to 8 of attempt 2's orbit
  jump for all three variants together. Attempt 4's first London City run read −14.8% for the same
  reason (its base rounds spread from 0.51 to 0.73 ms); the 11-round rerun did not split.
- **Frame interval** (T62's sampler, in the JSON) is bound by the CPU at about 1,000 frames a second,
  as in TASK-510, and moves by −1.7% to +4.8%.

## Places

Both lists were shot in 3D, deduplicated to 788 places, on TASK-510's commit (ec0da23a, in a scratch
worktree) and on this branch:

- `docs/findings/2026-12-05-geometry-audit/places.json`
- `docs/findings/2026-12-06-geometry-audit/places.json`

Method: TASK-510's, `bench/geometry-shots.ts --list` with `CITYFLOWS_SHOTS_3D=1` (pitch 50, bearing 30)
and `CITYFLOWS_SHOTS_QUALITY=low` or `balanced`, with the trees off. That made four runs of 788 frames.
(TASK-510 counted 787; this deduplication keeps one more entry.)

- **Low: all 788 pixel-identical.** One frame differed in the first batch: London City `w04`, the
  same fade caught mid-way that TASK-510 met. Re-shot on both trees, it is identical. After the
  owner's additions (contact line, pier feet, mirror, trees in the reflection) Low was shot again:
  all 788 identical, none differing.
- **Balanced (branch against TASK-510's Balanced), shot again with the final code:**
  - 676 frames are identical; 112 differ.
  - 111 frames show water, and only the water changed: in each, 84% to 99% of the changed pixels
    are water-blue on TASK-510's frame; the rest are the water's anti-aliased edges and shaded
    water. With the calm-water mirror, calm water now turns lighter toward the sky as well as
    darker (by at most 109 levels; the first batch, before the mirror, only darkened, by at most
    51).
  - One frame (Lübeck `s40`) shows no water: 25 pixels along a bridge's fascia moved by at most
    39 levels. The new pier feet cast shadows, which shifts the shadow map's texels slightly.
  - Masks of the changed pixels follow the water's outline (checked by eye in the first batch for
    Zurich airport `s52`, Heathrow `s66` and Lübeck `s01`).
  - No reflection leaks through land: no changed pixel lies inland of a bank.
  - No z-fighting: the surface replaces the body's top instead of lying on it (the body draws only
    its banks), the contact line stands 2 cm off the wall, and no frame has speckled differences.
  - No black water: no frame has more near-black pixels than TASK-510's. At night the water is dark
    blue (the night picture below).
- **After the merge with TASK-511 (and main's TASK-515):** every twelfth place of the list (66,
  across all ten places) shot at Low on 511's branch tip (62a7cf26) and on the merge: all 66
  pixel-identical.
- **Visual only:** no file under `src/sim`, `src/network`, `src/routing`, `src/importers` or
  `src/schema` changed. The test tiers (`test:city`, `test:traffic:light`) check the hashes.

## Pictures

From `bench/_water-try.ts`, a scratch capture script (not committed), 1600 x 1000 scaled to
1280 x 800, Balanced, light palette, shadows on, trees on, the map's labels hidden. "before" is
TASK-510's Balanced (flat water), "after" is the new Balanced (reflective water), and "after-scene"
adds the reflected scene. Moving waves do not show in a still; V512's e2e spec checks that they
move.

- **A river with a bridge between quay walls, framed like the owner's reference:** York, the Ouse
  at a road bridge in the centre, pitch 14. `york-ouse-bridge-before.jpg`, `-after.jpg`, `-after-scene.jpg`,
  and `york-ouse-bridge-detail.jpg` (before | after-scene, cropped to the bridge).
  - **After:** the water mirrors the sky, bright toward the far reach; the quay walls stand above
    it, with a thin dark wet line at their foot.
  - **After-scene:** the bridge's deck, railings, underside and piers (with their new feet) are
    mirrored under it, sharp at the waterline and softer higher up; the quay buildings mirror in
    the far reach.
- **A bridge between grassy banks:** Lübeck, the Trave at the Puppenbrücke, pitch 16.
  `luebeck-trave-bridge-*.jpg`. A park reach, so the banks are slopes, not walls. After-scene: the
  arch and its pier mirrored, broken by the river's boils.
- **A canal:** Lübeck, the Elbe-Lübeck canal toward the old town, pitch 14.
  `luebeck-canal-before.jpg`, `-after-scene.jpg`. Calm, so the far bank's trees and the quay mirror
  almost sharp. By TASK-488's rule the far bank is a quay wall and the near one a grassy slope.
- **A small river with footbridges:** York, the Foss, pitch 16. `york-foss-before.jpg`,
  `-after-scene.jpg`.
- **A large still water at a grazing angle:** London City, the Royal Docks either side of the
  runway, pitch 6, looking west. `london-city-dock-grazing-*.jpg`.
  - **Substitute:** no bundled place has Zurich's lake. Zurich isn't bundled, and Zurich airport's
    extract has only ponds and basins. The Royal Albert and King George V docks are the largest
    still water in a gating place.
  - **After:** the docks turn to sky toward the horizon; their kilometre of fetch gives wind waves,
    so they are rougher than a canal.
  - **After-scene:** the dockside buildings mirror, blurred by those waves.
- **Night:** the Ouse at night. `york-ouse-night-*.jpg`.
  - **After:** the water reflects the night sky. It is dark blue, not black: RGB about (17, 27, 51)
    against the flat water's (31, 46, 81).
  - **Limitation:** street lamps and lit windows are not reflected (they are not in the
    reflection layer's lights).

## Weather (after the merge with TASK-511)

York Ouse, Balanced, reflective water, 511's weather presets with their rain or snow (the cloud
layer off, as in every preset): `york-ouse-rain-before.jpg` (flat water), `-rain-after.jpg`,
`-rain-after-scene.jpg`, `york-ouse-snow-after.jpg`, `york-ouse-overcast-after.jpg`.

- **Rain:** the water mirrors the grey nimbostratus sky, rougher and darker than on the clear day;
  the reflected bridge is more blurred, by the 8 m/s wind's waves.
- **Overcast:** a grey, even reflection with the reach brighter toward the horizon.
- **Snow:** the haze (1.5 km visibility) lightens the water, and its 3 m/s ripples show against
  the brighter sky.
- **Clear:** as before the merge, within 5 levels (the wind above).

## Open risks

- **Idle redraw.** While moving water is in view, the view redraws at up to 30 fps instead of
  standing idle. The GPU cost per frame is the table's.
- **One mirror plane per view.** Water at another level reflects off by up to twice the difference
  (at most 3.4 m).
- **Water body colour.** The water body is darker at Balanced (0.55 of the palette colour lit), so
  the water looks deeper than TASK-488's.
- **Rain's rate is assumed.** 511's presets name rain and snow but not a rate; the water takes
  moderate rain as 5 mm/h.
- **Generated rivers.** A generated city's river is an area with no waterway line, so it has wind
  waves and no current.
- **No lamp reflections.** The night water reflects the sky, not the street lamps.
- **The reflected scene lags while moving.** Redrawn every second frame, it trails the camera by a
  frame while the view moves, and catches up when it stops.
- **The calm-water mirror is a perceptual choice.** Calm water reflects about 70%, far above
  Fresnel's law at the map's angles, because that is how calm water looks.
- **Quay walls in shade read dark.** TASK-488's wall colour is a light stone, but a wall facing
  away from the sun is shaded to a brown-grey, darker than the reference's sunlit quay. Not
  changed here (TASK-488's palette).
- **The reflected scene's cost at London City while moving** (+12%) keeps it out of the presets;
  the owner may prefer it on at High or above, a one-line preset change.
- **Test mode.** In tests the wave clock holds still unless the view draws continuously. A test that
  draws continuously over water sees frames differ.
