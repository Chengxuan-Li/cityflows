# TASK-510: visual effects foundation for the 3D view

Branch `task/510-visual-fx`, from main `3329350d`. Run rules 2026-12-09: "visual effects are visual-panel settings, on by
default only at Balanced and above within 10% frame cost; Low keeps today's look."

Result: four effects in a new Effects group of the Visual quality panel (3D only). Tone mapping, the sky and the
distance haze are on from Balanced up. The focal blur works but costs too much, so it is off in every preset and the
viewer can switch it on. Low draws exactly as main: 787 places, pixel-identical.

## Effects and their rules

All of it is in `src/render3d/effects.ts`. Each effect sits where it costs least.

1. **Tone mapping, default "Highlights only".** This is Khronos PBR Neutral's shoulder without its toe. Every
   value below 0.76 passes unchanged; brighter values roll off toward white without a hue shift.
   - Reason: the map palette is chosen in display colours, so the palette must hold. Sunlit roofs and roads should
     stop clipping.
   - Khronos Neutral in full (also offered as "Neutral") subtracts up to 0.04 from every colour. In the dark map
     palette and at night that takes most of the light: the dark background 0x222327 drew as 0x05080f. This was
     caught in the preview pane, which follows a dark system theme.
   - AgX and ACES filmic are offered too; each changes the palette.
   - three applies the curve in every material's shader (`CustomToneMapping`), so it needs no frame pass.
2. **Sky dome.** It uses the CIE standard general sky (ISO 15469:2004), type 12 (clear, low turbidity). The
   gradation φ(Z) darkens the sky toward the zenith; the indicatrix f(χ) brightens it round the sun.
   - Kasten-Young air mass with a Rayleigh λ⁻⁴ tint: the sky turns blue upward and stays white at the horizon,
     where its light has scattered many times.
   - The horizon colour is the scene's background colour, which already follows the time of day, the palette and
     the exposure, so the sky follows the light. The glow round the sun takes the sun's colour.
   - Below the horizon (past the edge of the map) the sky is the flat background colour.
   - Drawn as one quad at the far plane, after the opaque scene, so the depth test leaves it only the empty pixels.
   - With the sky off but a tone curve on, the quad draws the flat background, so the curve reaches the background
     as it reaches the haze that meets it.
3. **Distance haze.** Koschmieder's law: a contrast C₀ at distance d is seen as C₀·exp(−3.912·d/V), where V is the
   meteorological visibility (a 2% contrast threshold). It is applied exponential-squared over the air beyond the
   orbit target.
   - Reason: the subject stays clear while the far ground and the skyline dissolve.
   - The air takes the sky's horizon colour, so the haze blends into the sky and follows the time of day and the
     light.
   - It is mixed before the tone curve, as light added to the subject's.
   - V = 8 km, `fairWeather`: the WMO "moderate" visibility band (4 to 10 km), so the haze shows across a city's
     few kilometres. At 15 km it was invisible at city scale.
   - It rides on three's linear `Fog` (near = where the haze starts, far = V), which nothing else in the app uses.
     The chunks are patched once: the haze goes in before `tonemapping_fragment`, and the linear branch of
     `fog_fragment` is removed. Exponential fog is unchanged.
4. **Focal blur.** A thin lens focused on the orbit target, with the aperture scaled to the focus distance (the
   tilt-shift look): circle of confusion c = c∞·|1 − s/z|.
   - Subtle by default: c∞ = 2 px on a 1080-pixel frame, at most 3 times that near the ground. "Blur strength"
     (0.25 to 3) multiplies it.
   - A single-pass gather over a golden-angle spiral (Gustafsson 2018). A sample behind a pixel reaches no further
     than twice that pixel's circle, so a sharp subject does not smear onto the background.
   - It needs the whole frame: Standard draws into the style pass's multisampled HalfFloat target with depth, and
     one frame pass blurs and tone maps.
   - Labels are left out of the frame and drawn over it afterwards, so they stay sharp.
   - A drawn style's finished frame takes the blur too.

The drawn styles (Diorama, Linework, Low poly, Cartoon) keep their own sky, haze and grade. Tone mapping, Sky and
Distance haze are disabled there, with a note in the panel. The debug views draw as before the effects (no tone
curve, sky or haze).

## Frame cost (the 10% rule)

`bench/visual-fx.ts`, London City and Munich, 3D, canvas 1920 x 1080, first framing (the whole city), Chromium on
the GPU (ANGLE D3D11, RTX 4070 SUPER), no vsync, no frame cap. Each variant is Balanced with one effect on, against
Balanced with none. Each run: one warm-up round, then 7 rounds of 600 frames, alternating the variants. The cost is
the median over the rounds of each round's ratio against its own base round.

Two measures:

- **GPU time**: a timer query (`EXT_disjoint_timer_query_webgl2`) around the frame's draw, test mode only
  (`data-gpu-time`).
- **Frame interval**: T62's sampler.

The rule is judged on GPU time. At about 1,400 frames a second the frame interval is bound by the CPU and the
compositor, and hides any GPU cost; the effects add GPU work only.

Base: Balanced without effects, 0.33 ms GPU and about 1.0 ms a frame at both places.

| Effect | London City GPU | Munich GPU | London City frame | Munich frame | From Balanced up |
|---|---|---|---|---|---|
| Tone mapping, Highlights only | +5.5% | +2.8% | −5.6% | −1.2% | on |
| Sky | +2.4% | +2.0% | −8.0% | −1.2% | on |
| Distance haze | +0.8% | +1.4% | −8.4% | +1.1% | on |
| Focal blur | +69% | +76% | −3.3% | −3.0% | **off** |
| All four | +82% | +85% | −7.2% | +11.9% | - |
| The new Balanced (tone, sky, haze) | +8.7% | +5.1% | +6.4% | +1.8% | - |

Sources: `frames-per-effect.json` (the rows above the last) and `frames-with-balanced.json` (the last row, a second
run with the Balanced variant added).

- In the second run the single effects read +21% to +47%, and their rounds scatter. Each of them recompiles every
  program when it is set, and another agent's tests loaded the machine's CPU then, so the compiles ran into the
  timed frames. The new Balanced follows the blur in each round and needs no recompile; its rounds agree within
  0.01 ms.
- A frame interval below zero is noise: the base frame varies by more than the effects cost.

Attempts:

- Sky and haze, attempt 1: drawn in the blur's frame pass, which meant drawing the scene into the multisampled target.
  Munich GPU +114% each (2 rounds). Failed. Attempt 2 (above) moved them into the scene's own draw: at most +2.3%.
- Focal blur, attempt 1: Gustafsson's ring spacing 0.75/r. Munich GPU +102%; frame interval +8.6% at London City and
  +6.5% at Munich. Attempt 2 (above): rings 1.5/r, half the samples (about 12 at 6 px), which look the same at these
  sizes. +86% at both places in one run, +69% and +76% in the final run (the table). Failed.
  - Most of the cost is the multisampled target and its resolve: with a 0.5 px circle the blur still costs +60%.
  - Without multisampling it costs +7%, but in-focus edges lose their antialiasing. That is a visible loss at
    Balanced, so it was not shipped.
  - **Off by default in every preset.** The panel marks it "High: off in every preset".

## Places

Both lists were re-shot in 3D, deduplicated to 787 places:

- `docs/findings/2026-12-05-geometry-audit/places.json` (recheck, screen)
- `docs/findings/2026-12-06-geometry-audit/places.json` (recheck, screen, new)

Method: `bench/geometry-shots.ts --list` with the new `CITYFLOWS_SHOTS_3D=1` (pitch 50, bearing 30, the place's size
across the canvas's shorter side) and `CITYFLOWS_SHOTS_QUALITY=<preset>`, trees off as in the audits. Main was shot in a
scratch worktree.

Four runs of 787 frames each: main Low, branch Low, main Balanced, branch Balanced.

- **Low: all 787 pixel-identical.** One frame differed in the batch: London City `w04`, a fade caught mid-way on
  the branch. Re-shot on both trees, it is identical.
- **Balanced (branch against main Balanced):**
  - 12 frames are identical, and 594 differ by at most 8 levels. The largest difference anywhere is 34 levels.
  - In every frame, at most 0.2% of the pixels differ by more than 8 levels (London City `s02`); the median frame
    has none. The mean brightness falls by 0 to 2.6 levels: the highlight curve rolls off the bright paint and the
    roofs.
  - The close-ups are 50 to 100 m across at pitch 50, so they show no sky and almost no haze. The sky and the haze
    are in the pictures below.
  - No black frames: no frame has more near-black pixels than main.
  - No z-fighting: it would show as speckled differences, and none differ beyond the highlight roll-off.
  - No lost labels: each 3D frame's label counts (`data-labels`, in `shots.json`) are the same as main's in all
    787.
  - Picking: the sky quad's raycast is a no-op. The haze and the tone curve are shader-only, so picking, which
    uses CPU raycasts, is unchanged.
- V510's e2e spec checks that the labels draw over the blurred frame (hiding them changes the picture).

## Pictures

From `bench/visual-fx.ts --shots-only`, 1920 x 1080, light palette unless noted. "Before" is Balanced as on main (the
effects off); "after" is the new Balanced.

| View | Before | After |
|---|---|---|
| Munich, the first 3D framing: the sky above the far edge, a little haze on the far blocks, the highlights rolled off | ![](munich-timed-before.png) | ![](munich-timed-balanced.png) |
| London City, the first 3D framing | ![](london-city-airport-timed-before.png) | ![](london-city-airport-timed-balanced.png) |
| Munich, far view toward the horizon (pitch 12): the sky's gradient, the skyline hazed toward the horizon colour | ![](munich-far-before.png) | ![](munich-far-balanced.png) |
| London City, far view: the far bank and the Docklands hazed | ![](london-city-airport-far-before.png) | ![](london-city-airport-far-balanced.png) |
| Munich, far view in the dark palette: the darks hold (Highlights only); the sky darkens slightly toward the zenith | ![](munich-far-dark-before.png) | ![](munich-far-dark-balanced.png) |
| Munich, close view (pitch 30), Hauptbahnhof | ![](munich-close-before.png) | ![](munich-close-balanced.png) |
| Munich, close view with the focal blur on (off by default, strength 1): the orbit target in the centre stays sharp; the near street and the far blocks soften slightly | ![](munich-close-balanced.png) | ![](munich-close-blur.png) |

## Hooks for the next tasks

- **TASK-511 weather:**
  - `Weather` in `effects.ts` carries the sky's CIE type and the visibility; `Scene3D.weather` is `fairWeather` now.
  - A preset sets another CIE type (types 1 to 5 overcast, 6 to 10 partly cloudy) and a visibility (fog under 1 km,
    rain 2 to 4 km).
  - `setSky(light, weather)` and `hazeFog(fog, start, weather)` take it.
  - Clouds that fade near the camera can draw in the sky quad, or as a mesh with the same haze.
- **TASK-512 water:** `skyUniforms` and `skyGlsl` (`skyColour(dir)`) are shared by any material. A water shader
  reflects `skyColour(reflect(view, normal))` and takes the haze through `fog: true`. The focal blur frame and its
  depth texture are in `StylePass` for blurred reflections.
- **TASK-513 season:** the sky's horizon colour comes from the light's background, so a season's palette carries into
  the sky and the haze.

## Open risks

- Changing the tone mapping or turning the haze on or off recompiles every program once (three keys programs on
  both). The scene requests them in parallel (`compilePending`), as for a rebuilt scene.
- The haze uses the view depth, not the distance, so the screen's edges are slightly clearer than its centre.
- Custom shader materials without fog or a tone curve (airfield lights, some aircraft and lamp shaders, labels) take
  neither. Labels should not; the lights are emitters. A far aircraft is not hazed.
- The cached rail paint (SwiftShader only) is off while the tone curve, the haze or the blur is on, since it is
  drawn past them.
- The focal blur hides the labels from the frame and draws them after it, in drawn styles too.
