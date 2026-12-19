# TASK-536 — Black blobs on vehicles near the camera in the model city

Status: built 2026-12-13 on `task/536-black-vehicles` from main `91e7e9a1` (Claude subagent for the lead); owner
report of 2026-12-13.

**Goal.** In 3D in the model city, the default look for new visitors, parts of the trains and road vehicles drew as
solid black blobs with soft, irregular edges, worst on the cars nearest the camera (owner's screenshot: Freiburg
Hauptbahnhof, late afternoon). Find the root cause and fix it for every vehicle, without per-object changes.

## Root cause

Two steps, both needed for the blob:

1. **A negative colour channel.** A drawn style's vehicles take a little more saturation by mixing past the colour
   (`style-looks.ts` `sharedBase.vehicle`, `mix(grey, base, 1.15)`), and so do the model city's crowns
   (`mix(vec3(tl), diffuseColor.rgb, 1.45)`). For a vivid colour the weakest channel goes below zero: the S-Bahn red
   to green −0.046 in linear light, the cars' teal (class colour), orange, red and pink to −0.003 to −0.065. The frame
   target is half float, so the negative values stay. The style frame shader's warm grade would clamp them, but the
   model city uses the filmic path, which leaves the clamp to after the tone curve.
2. **A square root in the blur.** With a tone curve on (Balanced and up) the model city draws through TASK-517's
   focal blur as a mild tilt-shift (`frame.tiltShift`), and so does every drawn style with Focal blur on. Its gather
   (`effects.ts` `halfFragment`) averages square roots of the colours: the root of a negative channel is NaN. The
   NaN takes the whole ten-sample sum, reaches every half-resolution pixel whose gather touches it, and the composite
   mixes it in wherever the circle of confusion is over half a pixel. The tone curve's colour matrix makes all three
   channels NaN, which the screen draws black.

Why near and not far: the circle of confusion is about zero at the focus distance (the orbit target) and grows toward
the camera (up to three times the horizon's), so only pixels in front of the target take the blurred colour. The
blobs' soft, irregular edges are the gather's reach at half resolution, so white body and window pixels beside a red
door or band went black too. Shade did not matter in the frames measured: the near cars in the owner's view were also
the shaded ones. Standard, or the model city with the tone curve off, has no blur and showed no blobs; occlusion,
shadows, bloom and outlines were ruled out by turning each off (the blobs stayed).

Measured on Freiburg (frame target read back in the dev build): 8,591 pixels with a negative channel, all on vehicles
(element 10, plus their antialiased edges), none elsewhere; no NaN or infinity in the scene's own draw.

## Fix

- `style-looks.ts` `fragmentTail`: every drawn material writes `max(col, 0.0)`, beside the existing NaN guard, so the
  frame holds no negative light whatever a style's colour code does (vehicles, crowns, and any later one).
- `effects.ts`: the gather and the composite's FXAA luma take the root of `max(…, 0.0)`, the square root's domain.

The drawing changes only where a channel was negative: such a channel is drawn at 0 instead of below it, which every
path to the screen already did. State hashes are unchanged (drawing only).

## Result

- Before and after, same view and frame, in `D:/cityflows-wt/536-shots/`: `before-trains.png` / `after-trains.png`
  (Hauptbahnhof, zoom 12), `before-trains-near.png` / `after-trains-near.png` (zoom 22, the near cab end and gangway),
  `before-v536-near-car.png` / `after-v536-near-car.png` (grid5x5, a teal car 33 m in front of the target: solid black
  before). Pure-black pixels in the Hauptbahnhof frames: 2,477 → 314 and 6,547 → 385; the rest are the catenary's
  wires.
- After the fix the frame and the blurred frame hold no negative, NaN or infinite value in the same views.
- New `tests/e2e/V536-near-vehicles.spec.ts` (full set): a first visit (model city, Balanced), cars coloured by class,
  each of three cars in the tilt-shift's near field; pure-black pixels in a 120 px box round the car under 300 (the
  tyres give about 50; before the fix about 2,000); state hash unchanged.
- Gates: `npm run check` passes (unit 3,064 passed, 5 skipped; build done); `test:city` 500 passed, 8 skipped;
  `test:traffic:light` 5 passed, 1 expected fail; `test:e2e:light` 85 passed, 1 skipped, 1 failed: `gate1-save`, a
  flake on main too (2 of 5 repeats fail with main's two files, 1 of 3 with this branch's; 2D signal editing, which
  this task does not touch). The 3D render specs V510, V511, V512, V513, V524, V525, V341, V400 and the new V536 pass
  (9 passed). State hashes unchanged (V536, V525 and V510 check them).

## Limits

- The saturation boosts themselves are unchanged: a vivid vehicle colour keeps its weakest channel at 0, as it was
  drawn on the screen before.
- The spec's camera relies on grid5x5's first cars standing in the open at about 07:00; if the scenario changes so
  that no car drives within 40 steps of 600, it fails on its own check, not silently.
