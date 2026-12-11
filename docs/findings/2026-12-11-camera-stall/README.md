# The camera stall in the model city

Branch `claude/fix-camera-stall`, from `claude/model-city-style` (be6505f0). Owner: "when you rotate or drag the
movement is smooth until a point the scene freezes and after a few seconds of waiting it goes back to normal again.
i suspect this is related to some close-up scene geometry loading, and feels like one-off for each place, but this is
only a suspicion."

## Cause

The freeze is the model city's ground cover and the drawn style's extras being rebuilt inside a frame.

- `updateGroundCover` (scene.ts) rebuilt the ground cover in the frame every time the orbit target moved 200 m: up to
  24,000 tufts, flowers and shrubs from every green area within 450 m. `groundCover` tested every point of a 1.5 m grid
  in those areas for clearance from the paths (`vegetationClear`, a `nearestOnPolyline` search) before it sorted the
  points by distance and kept the nearest 24,000, so most of the work went on points it then dropped.
- `updateStyleExtras` rebuilt the guessed roofs, roof props, greenery, groves and pitch markings in the frame every
  time the target moved 500 m.
- The old cover and extras were disposed of before the new ones were drawn. Disposing a material releases its program
  when no other material uses it, so the new materials linked the same programs again, and on ANGLE (Direct3D 11) each
  first draw waited for its compile and link.

A pan or a jump moves the target; a rotation or a tilt does not. So the freeze comes during drags and zooms toward
a point, not during rotations, and it is not one-off: it comes back at each new spot and again on the same spot, as
the second pass below shows. Standard draws none of this and never froze.

### Evidence

`bench/camera-stall.ts` opens a place in 3D, sets the style and the quality preset in clear weather, and runs the
same sweep twice: right-drag rotations and tilts, left-drag pans and wheel zooms from the first framing down to street
level, then `setView3D` jumps from far to close over four centers. It records every interval between animation frames,
the long animation frames with their scripts, each program link and the time spent waiting on program status. Chromium
on the GPU (ANGLE, Direct3D 11, RTX 5070 Laptop), 1600 x 1000.

On be6505f0, Model city at Balanced, the worst frame was 767 ms in Freiburg, 1,233 ms in Lübeck and 233 ms in Munich,
with 21 to 35 frames over 100 ms a pass and the same in pass 2 as in pass 1. Every long frame was in a pan, a zoom or
a jump. A CPU profile of the Freiburg sweep: 13.1 s in `updateStyleExtras`, of which 12.2 s in `groundCover` (8.3 s
in the clearance test, 4.9 s of it in `nearestOnPolyline`) and 0.8 s in `getProgramInfoLog` (the status waits).
Lübeck: 12.0 s of 13.3 s in `groundCover`. Each pass linked 100 to 150 programs, most of them programs linked before
and released.

`origin/main` (5e2e4576) has no ground cover, no groves and no guessed roofs. Its Diorama rebuilds its extras (roof
props, greenery) in the frame at 500 m too, but that cost is small: worst frame 83 ms (Freiburg), 100 ms (Lübeck) and
50 ms (Munich) at Balanced, and Standard 17 to 67 ms. The freeze is a `claude/model-city-style` problem.

## Fix

- **A few milliseconds a frame** (`steps.ts`). The builders are generators that yield between pieces of work:
  `groundCoverSteps`, `guessedRoofsSteps`, `rooftopPropsSteps`, `greenerySteps`, `groveTreesSteps`. `advance` runs
  one for up to 4 ms a frame; `finish` runs it to the end, so `groundCover(...)` and the others still build at once for
  their callers and tests. The scene keeps drawing the old cover and extras until the new ones are done, and a build
  overtaken by a newer one is dropped (it has made nothing that needs disposing of: three allocates GPU resources on
  the first draw).
- **Clearance after the cut.** `groundCover` sorts the candidate points by distance first and tests clearance only
  until it has its budget. The cover is the same, point for point (`ground-cover.test.ts`).
- **Programs before the swap.** A finished build is compiled in the background (`StylePass.prepare`:
  `compileAsync` of the style's variants into the frame target, as the frame draws them) and swapped in only once its
  programs are ready. The old cover and extras are disposed of after the frame draws (`retired`), so programs the new
  ones share are never released in between.

The extras now show a little later after choosing the style or moving 500 m, as they are built over several frames:
see "Load time".

## Numbers

Worst frame in ms, pass 1 / pass 2, and the frames over 100 ms in each; clear weather. Before is be6505f0, after is
this branch.

| Place    | Style    | Preset   | Before             | After           |
| -------- | -------- | -------- | ------------------ | --------------- |
| Freiburg | Standard | Balanced | 33 / 17 (0 / 0)    | 67 / 17 (0 / 0) |
| Freiburg | Model    | Balanced | 767 / 750 (32 / 34) | 150 / 17 (1 / 0) |
| Freiburg | Standard | High     | 17 / 17 (0 / 0)    | 17 / 50 (0 / 0) |
| Freiburg | Model    | High     | 667 / 700 (32 / 33) | 117 / 17 (1 / 0) |
| Lübeck   | Standard | Balanced | 17 / 17 (0 / 0)    | 33 / 17 (0 / 0) |
| Lübeck   | Model    | Balanced | 1167 / 1233 (35 / 35) | 33 / 33 (0 / 0) |
| Lübeck   | Standard | High     | 33 / 33 (0 / 0)    | 17 / 17 (0 / 0) |
| Lübeck   | Model    | High     | 1167 / 883 (35 / 35) | 50 / 50 (0 / 0) |
| Munich   | Standard | Balanced | 33 / 33 (0 / 0)    | 50 / 17 (0 / 0) |
| Munich   | Model    | Balanced | 233 / 183 (21 / 5) | 83 / 83 (0 / 0) |
| Munich   | Standard | High     | 17 / 17 (0 / 0)    | 33 / 17 (0 / 0) |
| Munich   | Model    | High     | 200 / 183 (8 / 3)  | 33 / 17 (0 / 0) |

Links a pass in the model city fell from 100 to 150 to 14 to 34.

**What is left.** In Freiburg, pass 1 had one frame of 117 to 150 ms in the model city, at a different moment each
run (a jump to 8 times the first zoom, or a tilt) and none in pass 2; a second run of Freiburg at High had none. The
profile puts it on the first draw of close-up content built as the camera nears it (the track detail and other
level-of-detail parts): its style variants link on that draw (161 ms of `getProgramInfoLog` in one such frame), once a
session. It is a first-use cost of a drawn style, not the rebuilds above; main's Diorama shows the same (its 100 ms
frames in Lübeck). Compiling those parts' variants ahead (as `prepare` does for the cover and extras) would remove it.

### Load time

Opening the place and the 3D view do not run the changed code. The time from choosing Model city until its extras
and ground cover show (`extrasS` in the bench, Balanced, same server and machine):

| Place    | Before | After |
| -------- | ------ | ----- |
| Freiburg | 3.8 s  | 4.9 s |
| Lübeck   | 2.0 s  | 2.4 s |
| Munich   | 1.2 s  | 1.1 s |

The style itself switches as before (the scene draws in it after 3.5, 1.0 and 1.1 s); the extras follow over the
next second or so.

### Pictures

`bench/camera-stall.ts --shots` shoots the canvas in the first framing and after a jump 400 m east, 400 frames after
each. Freiburg, Lübeck and Munich, Standard and Model city, Low and Balanced, clear: 23 of the 24 pictures are
identical to be6505f0's; in the other (Munich, Standard, Balanced, first framing) 15 pixels of a label differ by 1 in
255, in a frame whose code did not change. Two runs of the same build give identical pictures.

## Applying it

- `claude/model-city-style`: merge `claude/fix-camera-stall`, or cherry-pick its three commits.
- Branches from `origin/main` (such as `claude/luebeck-region`): main has no ground cover and its Diorama does not
  freeze, so nothing is needed. The bench commit applies on its own; the fix commit does not, as it changes code main
  lacks, and comes with `claude/model-city-style` when that is merged.

## Running the bench

```sh
node --experimental-strip-types --import ./bench/register.ts bench/camera-stall.ts <out-dir> \
  --places freiburg,luebeck,munich --styles standard,model --presets balanced,high
```

It starts Vite on port 5196 (or uses `CITYFLOWS_URL`) and writes `stall.json`; `--profile` writes a CPU profile of
pass 1, `--trace` a performance trace, `--shots` pictures instead of sweeps.
