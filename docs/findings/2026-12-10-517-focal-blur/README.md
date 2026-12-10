# TASK-517: a focal blur cheap enough for Balanced

Branch `task/517-focal-blur`, from main `61831261`. Owner rule of 2026-12-09: an effect is on by default from Balanced only
if its GPU frame cost is at most 10% at London City and Munich in 3D at 1920 x 1080. Follow-up asked for on 2026-12-10.

Result: TASK-510's lens (c = 2 px x |1 - s/z|, labels drawn after) now costs the GPU at most +3.1% at either place,
standing or orbiting (about 0% when chosen), against +62% to +76% for TASK-510's blur in the same runs. It passes the
cost bar, but it stays off in every preset (lead decision, 2026-12-10; `focalBlur: false` in the Balanced+ `effects` of
`src/render/lighting.ts`, as on main). A viewer can turn it on in Visual quality > Effects. Low is unchanged.

Why off: the frame the blur reads is drawn without multisampling, so pixels in focus get FXAA instead of the canvas's
4x MSAA. Edges of buildings, roads and roofs look as before, but lines thinner than a pixel (catenary wires, rails)
come out stair-stepped and broken where MSAA draws them smooth (`munich-rail-yard-in-focus.jpg`). The owner's priority
is geometry cleanness, so that is a visible regression at the default. The lead asks the owner.

## Where TASK-510's cost went

Measured at Munich (and at both places where marked), paired turns (below), against Balanced without effects (TASK-510's
base). Each line changes one thing from the line above it or from TASK-510's blur.

| Variant | GPU cost |
|---|---|
| TASK-510's blur: 4x multisampled HalfFloat frame target, colour and depth resolve, full-resolution gather | +68% |
| The same target and resolves, the gather reduced to a copy | +44% |
| Multisampled target without its depth resolve, half-resolution gather (this task's) | +31% |
| Multisampled target in 8-bit colour instead of HalfFloat, half-resolution gather | +33% |
| Multisampled target in 8-bit colour without its depth resolve, half-resolution gather | +15% |
| Multisampled target and resolves, half-resolution gather | +49% to +50%; +49% at London City |
| Target without multisampling, half-resolution gather, no antialiasing | -11% to -13%; -3% at London City |
| Target without multisampling, half-resolution gather, FXAA on pixels in focus (attempt 1; the shipped form below) | -9%; -0.4% at London City |

- The multisampled target was the largest term: its depth resolve about 19 points, the HalfFloat colour and its resolve
  about 18, the extra full-screen pass and the bandwidth the rest. The full-resolution gather was about 24 points.
- Even 8-bit colour without a depth resolve (+15%, and it would have needed the depth some other way) stays above 10%,
  so no variant with a multisampled target could pass. The blur therefore draws into a target without multisampling.
- A target without multisampling is cheaper than the canvas it replaces: the scene rasterises one sample per pixel
  instead of four. That is why the shipped blur reads below zero at Munich. The canvas still resolves its own
  multisampling when the page is shown, outside the timer, with or without the blur.

Sources: `frames.json`, `diagnosis-msaa-split` and `diagnosis-fxaa`.

## Choices and reasons

All of it is in `src/render3d/effects.ts` (`FrameEffects`) and `src/render3d/style-pass.ts` (`fitLens`).

1. **Standard draws into a target without multisampling when the blur is on** (HalfFloat colour, depth texture
   attached). Reason: the measured split above; the depth texture then needs no resolve. The brief's first candidate
   ("render to a non-MSAA target with the depth texture attached"). The drawn styles keep their multisampled frame and
   take the new gather as before.
2. **The gather runs at half resolution** (a quarter of the pixels), in the manner of Jimenez 2014 ("Next-generation
   post-processing in Call of Duty: Advanced Warfare", SIGGRAPH Advances): the circle of confusion is computed per
   sample from full-resolution depth, the blur is gathered at half resolution, and a full-resolution composite blends
   it in. Reason: TASK-510's gather alone was about 24 points.
   - Each half-resolution pixel takes one full-resolution pixel's colour and depth, unmixed, as its centre, so the depth
     stored with it is its own.
   - Ten samples on a golden-angle (Vogel) disc out to the pixel's own circle, or the horizon's (c∞) where that is
     smaller, so near objects spread at least that far over what lies behind them. Each sample is a bilinear fetch of four
     pixels. Ten fixed samples instead of TASK-510's spiral to the largest circle: the cost no longer grows with the
     circle, and the disc is evenly filled to the circle's radius (see "Look").
   - Gustafsson's rule (2018) is kept: a sample counts where its own circle reaches the pixel, and one behind the pixel
     reaches no further than twice the pixel's circle, so a sharp subject does not smear onto the background.
   - The samples are averaged in a perceptual space (square roots of linear light), as the canvas's multisampling
     averages encoded colours, so thin dark lines keep their weight in the blur.
3. **Depth-aware upsample and composite.** A pixel with a circle under 0.5 px keeps its own colour. Above that, the half
   resolution blur is blended in by smoothstep(0.5, 1.5, c). Where the four half-resolution pixels round it lie within
   2% of its depth (almost everywhere), one bilinear fetch; elsewhere each of the four weighs by its bilinear share over
   its depth difference (a bilateral upsample), so a sharp edge does not leave a halo on the sky or the ground behind it.
4. **Pixels in focus are antialiased in the composite** with Lottes' FXAA (NVIDIA 2009, the "PC low" form: four corner
   taps find the edge and its direction, two or four taps along it blend it), only where c < 1.5 px; elsewhere the blur
   itself smooths the edges.
   - Thresholds 1/16 relative and 1/64 absolute (FXAA's "high quality" end), because the map palette's edges are low
     contrast: roof against wall is 33 levels, under FXAA's default 1/8.
   - A pixel darker or lighter than all four corners is a line thinner than a pixel and is left alone. Attempt 1
     blended those too (and added FXAA 3.11's sub-pixel term): the catenary wires washed out to a pale grey and a rail
     yard lost 20 levels of its darkness. Attempt 2 (shipped) keeps them.
5. **Early exit.** Pixels in focus skip the upsample (c < 0.5) and the FXAA taps where the local contrast is low. A
   tile classification pass was not needed: the shipped blur already costs less than the frame it replaces.

## Frame cost (the 10% rule)

`bench/visual-fx.ts`, London City and Munich, 3D, canvas 1920 x 1080, first framing (the whole city), Chromium on the
GPU (ANGLE D3D11, RTX 4070 SUPER), no vsync, no frame cap, GPU time by timer query (`data-gpu-time`), as TASK-510.
"Base" is Balanced with no effect (TASK-510's base); "Balanced" is Balanced as on main (tone mapping, sky, haze,
reflective water, rain and snow, seasonal trees and snow cover).

### The machine, and why the costs are read in paired turns

Other users' Python processes held the CPU at 100% throughout (28 threads), so a frame came every 2.4 to 4 ms instead of
TASK-510's 1.0 ms. The GPU then sits in a lower clock state (P3, 0.9 to 1.6 GHz, memory at half clock) and its time per
frame wanders: in TASK-510's protocol (7 rounds of 600 frames per variant in turn) Munich's base read 0.50 to 0.80 ms
within one run, so a ratio moved by tens of points from round to round and the base, timed first in each round after the GPU
idled through the settings change, came out high. TASK-510's blur read +29% and +25% there, against +69% and +76% in
TASK-510's README.

So `bench/visual-fx.ts` gained `--paired N`: the variants take turns of 60 frames (after 8 to settle), N times, and each
variant's cost is the median over the cycles of its time over the base's in the same cycle, when the clocks were the
same. In paired turns TASK-510's blur reads +75% and +76% standing, as in TASK-510's README (+69%, +76%), so the paired
reading is the one judged. TASK-510's protocol is reported too.

### Results

Paired turns, 30 cycles. "Before" is TASK-510's blur (main), timed in the same runs as "after"; "final" is a second run
on the committed code.

| GPU cost of the blur | London City standing | Munich standing | London City orbiting | Munich orbiting |
|---|---|---|---|---|
| Before (TASK-510), against base | +74.7% | +76.0% | +72.6% | +61.9% |
| After, against base, same runs | +3.1% | -3.2% | 0.0% | -14.3% |
| After, against base, final | -0.9% | -11.5% | -5.3% | -16.1% |
| After, on top of Balanced, final | 0.0% | -10.0% | -3.6% | -14.5% |

Base GPU time: 0.60 to 0.88 ms standing, 0.70 to 1.37 ms orbiting. Orbiting turns the camera 0.1 degree a frame
(`--orbit`), as TASK-512.

TASK-510's protocol (7 rounds of 600 frames, same machine), for the record:

| GPU cost of the blur | London City standing | Munich standing | London City orbiting | Munich orbiting |
|---|---|---|---|---|
| Before (TASK-510) | +29.0% | +25.2% | +20.6% | +15.5% |
| After | -25.1% | -29.8% | -21.3% | -22.6% |

Frame interval (T62's sampler) in those runs: -1% to +6% for either blur; the frame is bound by the loaded CPU.

All runs: `frames.json` (`paired-*`, `rounds-*`, `diagnosis-*`).

Verdict: at most +3.1% at both places, standing and orbiting, at Balanced's settings: within the 10% bar. The blur
stays off by default all the same, for the in-focus aliasing on thin lines (above); the lead asks the owner.

## Look

Pictures from `bench/visual-fx.ts --shots-only`, 1920 x 1080, the "close" view of each place (Munich: pitch 30 over
the Hauptbahnhof's approach; London City: five times the first framing's zoom, pitch 30). "No blur" is Balanced as on
main; "TASK-510" is main's blur (shot from main's `effects.ts` and `style-pass.ts`); "TASK-517" is this branch's.

| Place | No blur | TASK-510 | TASK-517 |
|---|---|---|---|
| London City | ![](london-city-airport-close-none.jpg) | ![](london-city-airport-close-blur510.jpg) | ![](london-city-airport-close-blur517.jpg) |
| Munich | ![](munich-close-none.jpg) | ![](munich-close-blur510.jpg) | ![](munich-close-blur517.jpg) |

Close-ups, each stacked top to bottom as no blur, TASK-510, TASK-517:

- `munich-edge-against-sky.jpg`: the Hochhaus tower against the sky from a low camera (the bench's "low" view, 250 m
  out at pitch 10), three times enlarged. The tower stands in front of the focus, so it is blurred; its edge softens
  into the sky with no dark or light ring, and the sky beside it keeps its colour (within 1 level of no blur 3 px out).
- `munich-edges-in-focus.jpg`: roof and wall edges at the orbit target, four times enlarged. In focus and sharp in all
  three; FXAA smooths the steps as the multisampling did.
- `munich-rail-yard-in-focus.jpg`: catenary wires and rails near the focus, three times enlarged. The trade-off: drawn
  without multisampling the wires (one-pixel GL lines) come out one pixel wide where the canvas's MSAA draws them about
  two, and the yard is lighter: mean 166 levels in this crop, against 153 without the blur and 159 with TASK-510's.

Checks against the brief:

- **The orbit target is sharp.** Pixels with a circle under 0.5 px are the drawn frame (with FXAA on their edges).
- **The blur grows with distance from the focus plane.** Same circle of confusion as TASK-510. The new blur fills its
  disc evenly to the circle's radius, so at the same strength it is a little stronger than TASK-510's, whose spiral
  weighted its centre: edge energy against no blur, near ground 64% to 68% (TASK-510: 85% to 87%), far ground 78% to
  99% (TASK-510: 80% to 102%; the far rail yard keeps its single-pixel lines' energy).
- **No halos round buildings against the sky** (`munich-edge-against-sky.jpg`): the depth-aware upsample and the
  unmixed half-resolution centres.
- **Labels stay sharp**: drawn over the finished frame as before; V510's e2e spec checks it.
- **No bleeding of in-focus foreground onto the background**: Gustafsson's rule as before, and the bilateral upsample.

## Low stays pixel-identical

`noEffects` is unchanged, and Low never draws the blur's target. Checked as TASK-510 did: `bench/geometry-shots.ts --list`
with `CITYFLOWS_SHOTS_3D=1` and `CITYFLOWS_SHOTS_QUALITY=low` over both place lists
(`docs/findings/2026-12-05-geometry-audit/places.json` recheck and screen, `docs/findings/2026-12-06-geometry-audit/places.json`
recheck, screen and new), deduplicated to 788 places as TASK-512 had them, on this branch and with main's four changed
source files checked out in the same worktree.

Result: all 788 pictures are pixel-identical (RGBA difference empty in every one; 0 of 788 differ).

## Bench additions

`bench/visual-fx.ts`: `--paired N` (and `--window`, 60 frames a turn), `--only a,b` (keep the named variants), and
`--no-shots`.

## Open questions

- **On by default? (for the owner)** With the blur on, the pixels in focus get FXAA instead of 4x MSAA: edges look the
  same, but lines thinner than a pixel step and break (`munich-rail-yard-in-focus.jpg`), and they may shimmer more
  while the camera moves. Every multisampled variant measured stayed above 10% (best +15%: 8-bit colour, no depth
  resolve, which would need the depth some other way). Turning it on from Balanced is the one line `focalBlur: true` in
  `effects` and in `defaultVisual`, with the V510 settings test. A cleaner in-focus picture would need the multisampled
  frame back for pixels in focus at a cost not yet found under 10%, or thin lines drawn as meshes rather than GL lines.
- **Strength.** The new blur is a little stronger at the same `blurStrength` (above). The default stays 1.
