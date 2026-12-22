# Rebuild and first-draw stalls in the drawn styles

Branch `claude/fix-first-draw-compile`, from `origin/main` (5e2e4576). A follow-up to the model city's camera stall
(`docs/findings/2026-12-11-camera-stall/` on `claude/fix-camera-stall`), for main and the branches cut from it: once
a place has loaded, no frame of the camera sweep should take over 100 ms in Standard or Diorama.

## Cause

Measured with `bench/camera-stall.ts` (the same rotate, tilt, pan, zoom and jump sweep, run twice; Chromium on the GPU,
ANGLE on Direct3D 11, 1600 x 1000, clear weather), each program link logged with the sweep's phase. Two causes, both
in the drawn styles only; Standard never went over 67 ms.

- **The diorama's extras, rebuilt in a frame.** Each time the orbit target moved 500 m, `updateStyleExtras` rebuilt
  the roof props and greenery within 1.5 km inside the frame and disposed of the old ones first, which released their
  programs, so the new ones linked them again. Lübeck at High: frames of 200, 183 and 167 ms, in the first pass and
  the second alike, all at a pan or a jump; 8 to 10 programs relinked a pass.
- **Variants compiled only for what was visible, and to the wrong target.** When a drawn style was chosen or the scene
  rebuilt, `StylePass` compiled its variants for the visible meshes only (`traverseVisible`), and with the screen as
  the target, while the style draws into its frame target, whose color space and tone mapping are part of a program.
  Meshes that a zoom shows later (the trees' close-up details, the catenary's wires and supports) linked their variant
  programs on the first frame that drew them: 4 or 5 first links a place in the first pass, at zooms of 2 to 16 times
  the first framing, and none in the second.

## Fix

- The extras are built a few milliseconds a frame (`steps.ts`: `rooftopPropsSteps` and `greenerySteps` yield a
  building or a green area at a time; `advance` runs them for up to 4 ms a frame) while the old ones keep drawing. A
  finished build's programs compile in the background (`StylePass.prepare`) before it is swapped in, and the old one
  is disposed of after the frame draws, so programs they share are never released in between.
- `StylePass` compiles a style's variants into the frame target, with hidden meshes included, when the style is chosen
  (in the background, as before), when the scene is rebuilt and before extras are swapped in.

## Numbers

Worst frame in ms, pass 1 / pass 2 (frames over 100 ms in each); programs linked during each pass; and the time to
switch to the style. Before is 5e2e4576 with the bench, after is this branch.

| Place    | Style    | Preset   | Before              | After           | Links before | Links after | Switch before | Switch after |
| -------- | -------- | -------- | ------------------- | --------------- | ------------ | ----------- | ------------- | ------------ |
| Freiburg | Standard | Balanced | 17 / 17 (0 / 0)     | 17 / 17 (0 / 0) | 0 / 0        | 0 / 0       | 0.5 s         | 0.5 s        |
| Freiburg | Diorama  | Balanced | 100 / 67 (0 / 0)    | 17 / 17 (0 / 0) | 15 / 10      | 2 / 2       | 1.6 s         | 1.0 s        |
| Freiburg | Standard | High     | 17 / 17 (0 / 0)     | 17 / 17 (0 / 0) | 2 / 0        | 2 / 0       | 0.6 s         | 0.6 s        |
| Freiburg | Diorama  | High     | 83 / 67 (0 / 0)     | 17 / 17 (0 / 0) | 15 / 8       | 2 / 2       | 0.9 s         | 0.8 s        |
| Lübeck   | Standard | Balanced | 17 / 17 (0 / 0)     | 17 / 17 (0 / 0) | 0 / 0        | 0 / 0       | 0.5 s         | 0.5 s        |
| Lübeck   | Diorama  | Balanced | 117 / 133 (2 / 1)   | 17 / 17 (0 / 0) | 14 / 10      | 2 / 2       | 0.9 s         | 0.7 s        |
| Lübeck   | Standard | High     | 50 / 33 (0 / 0)     | 17 / 33 (0 / 0) | 2 / 0        | 2 / 0       | 0.5 s         | 0.5 s        |
| Lübeck   | Diorama  | High     | 200 / 167 (3 / 3)   | 33 / 17 (0 / 0) | 14 / 10      | 2 / 2       | 1.1 s         | 0.7 s        |
| Munich   | Standard | Balanced | 67 / 17 (0 / 0)     | 17 / 17 (0 / 0) | 0 / 0        | 0 / 0       | 0.5 s         | 0.5 s        |
| Munich   | Diorama  | Balanced | 67 / 50 (0 / 0)     | 17 / 17 (0 / 0) | 15 / 10      | 2 / 2       | 0.9 s         | 0.8 s        |
| Munich   | Standard | High     | 17 / 67 (0 / 0)     | 17 / 17 (0 / 0) | 2 / 0        | 2 / 0       | 0.5 s         | 0.5 s        |
| Munich   | Diorama  | High     | 67 / 67 (0 / 0)     | 17 / 17 (0 / 0) | 13 / 10      | 2 / 2       | 2.4 s         | 0.7 s        |

The extras show with the style, built over the frames it takes to switch (Freiburg 1.1 s, Munich 0.7 s after
choosing Diorama). Opening the place and the 3D view do not run the changed code (4 to 10 s and 2 to 4 s, the same before and after
within the machine's noise). The two links left in each Diorama pass are two instanced programs (one with the signs'
map), linked again once a pass when a rebuild is swapped in; their status waits total 1 to 6 ms.

**Pictures.** `bench/camera-stall.ts --shots` (the first framing and a jump 400 m east, 400 frames after each), the three
places, Standard and Diorama, Low and Balanced, clear: every Diorama picture is identical to 5e2e4576's; three Standard
pictures, whose code did not change, have 2 to 16 pixels of label text differing by 1 in 255.

## On `claude/fix-camera-stall`

The model city has the same compile gap, and one more: the track detail (`track-detail.ts`) builds its chunks as the
camera comes near, so they are not in the scene when the style compiles. There, `bf689fac` makes the same `StylePass`
change and adds a chunk's two meshes, empty and hidden, beside the detail's group; its extras were already built a
piece a frame. See that branch's findings for its numbers.
