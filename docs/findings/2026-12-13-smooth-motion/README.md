# Smooth motion on a large place (TASK-523)

2026-12-13, branch `claude/smooth-motion`. Owner report: "when the simulation runs for 2-3 s the
screen lags/freezes a bit and then continues; car and train movements are not smooth under each
speed mode."

## Causes

1. **The worker held every snapshot for up to 1.5 s.** `host/loop.ts` stepped up to 25 steps a
   100 ms tick in one task. On the full Lübeck square a step takes about 60 ms, so at x20 a
   tick ran 1.5 s and the page's snapshot request waited behind it: in 2D at x20 a new snapshot
   came every 1.85 s (median).
2. **Vehicles moved on at the chosen speed, not the speed reached.** `map-view.tsx` advanced the
   snapshot's age by wall time x the chosen speed. At x20 the worker reached x1.5, so the
   dead-reckoned cars ran ahead of the next snapshot (and stopped at the end of their lane piece,
   where `VehiclePoses.at` clamps), then jumped back.
3. **Trains were placed only on the clock's ticks** (3D, at most ten a second) or on each
   snapshot (2D): at x20 a jump of 2 s of travel.
4. **Each snapshot's small correction was drawn as a jump.**
5. Separate, found here and fixed on `claude/sim-speed`: the 1.5 to 2.5 s silences at x1 are
   parking-choice route searches in the engine (a failed search explores the whole graph, 10 to
   40 ms, over 10 to 30 candidates).

## Changes

- `host/loop.ts`: a tick steps one step at a time while its 40 ms work budget lasts, then
  yields; behind, the next tick follows at once (`setTimeout 0`), so the worker answers its
  messages between steps. The steps taken are the same; the page still hears of ticks ten a
  second, with the speed reached over them.
- `ui/map-view.tsx`: the snapshot age advances at the speed the snapshots show (an average over
  arrivals, at most the chosen speed), capped at about a second of the run past the last
  snapshot, and reset after a pause. The page asks for at most one snapshot per 80 ms.
- `render/vehicle-pose.ts`: when a snapshot replaces another, each car's correction (where it
  was drawn against where the new snapshot puts it, under 15 m) is blended in over 150 ms of
  wall time.
- `render/scene.ts`, `render3d/scene.ts`: timetabled trains are placed at the shown moment
  (snapshot time + age) on each frame while playing; signals and clouds keep the clock's time.

## Measured

Full square, test build, headed Chromium (ANGLE D3D11), 1600x1000, playing from 07:00, 15 s at
each speed after 3 s to settle; 3D camera 1.2 km out at pitch 50 over the old town, 15 to 16
cars followed on screen. Base `0d182830`, fix this branch; same machine, run back to back under
the bench lock.

| View, speed | Snapshots in 15 s | Longest gap (ms) | Speed reached | Snap-backs | Jumps > 3x | Stops at lane ends |
| --- | --- | --- | --- | --- | --- | --- |
| 2D x1 | 128 / 113 | 2,017 / 2,400 | 1.04 / 0.90 | | | |
| 2D x5 | 59 / 139 | 2,333 / 1,650 | 2.92 / 2.68 | | | |
| 2D x20 | 9 / 163 | 1,950 / 633 | 1.55 / 1.39 | | | |
| 3D x1 | 151 / 138 | 200 / 267 | 1.00 / 1.00 | 0 / 0 | 0 / 0 | 6 / 8 |
| 3D x5 | 41 / 143 | 2,433 / 1,633 | 2.39 / 2.39 | 120 / 12 | 116 / 0 | 34 / 66 |
| 3D x20 | 10 / 166 | 2,017 / 650 | 1.50 / 1.42 | 82 / 6 | 7 / 0 | 94 / 12 |

(base / fix). Frame rates are unchanged (2D 56 to 59 fps, 3D 58 to 60 fps). The snapshots the
worker now serves between steps cost 8 to 10% of the speed reached in 2D (each costs 7 to 11 ms
at the morning peak; `claude/sim-speed` cuts that). The x1 gaps over a second are the engine's
parking searches (cause 5).

The probe: `smooth2.mjs <worktree> <url> <out.json> <speeds> <seconds> <views>` (lead's
scratch); `bench/motion-smoothness.ts` follows.

## At a high reached speed (follow-up, `claude/motion-hs`)

Once the engine reached x10 at x20 (the routing fixes), `bench/motion-smoothness.ts` failed in
3D at x20: 673 snap-backs and 548 jumps in 15,611 car-frames (x5: 50 snap-backs, passing
narrowly).

### Causes

Found with a Node replay of the page's schedule (`bench/motion-replay.ts`,
`tests/render/motion-replay.ts`): an engine's snapshots go to `VehiclePoses` as the page pulls
them, and the followed cars' drawn positions are checked frame by frame as the bench checks them.

1. **Braking cars overshot.** Each car was carried on from the newest snapshot at its speed; at
   x10 a snapshot is 0.8 s of the run, and a braking car ran past where the next snapshot put
   it, which drew it back. With perfectly even snapshots this alone gave 0.2% of car-frames
   running back at x10 (none at x1 or x5).
2. **Snapshots come at uneven moments of the run.** The page measured snapshot gaps of 0.87 s
   of the run on average at x20, with a standard deviation of 0.52 s (0.3 to 1.6 s, p10 to p90). Carried on at a
   steady rate, cars ran ahead of a late snapshot and stalled at the end of their lane piece
   (hypothesis 2), or fell behind an early one; each correction was drawn, back, forward, or
   past 15 m as a jump. The replay at that unevenness: 0.6 to 1.7% of car-frames running back.
3. The age cap (15 s of the run at x10) never bound, and the rate's average lagging was not
   the issue: the unevenness is in the snapshots' moments, not in the rate.
4. Found while fixing: a snapshot's arrival restarted the frame's wall time, so the frame after
   an arrival moved the cars on by the few milliseconds since it and the next by a whole frame:
   a jump by the bench's rule at every arrival once cars move several pixels a frame (4.8% of
   car-frames in the replay at x10).

### Fix

- `render/motion-clock.ts` (`MotionClock`, used by `ui/map-view.tsx`): road vehicles and
  trains are shown a little behind the newest snapshot, 1.5 snapshot intervals of the run
  (about 0.2 s at x1, 1.5 s at x10; 150 to 190 ms of wall time at any speed). The shown moment
  moves on by whole frames at the measured rate, a little faster or slower to hold that lag
  (the pace changes gradually), never backwards. Aircraft and airside vehicles keep their own
  age.
- `render/vehicle-pose.ts`: on each snapshot every car glides from where it was last drawn to
  where the snapshot has it at the snapshot's moment, along its lanes and movements (found
  through the lanes' movements, up to eight segments on), as a monotone cubic from the drawn
  speed to the snapshot's speed, so it never runs back. A lane change glides across. Past the
  snapshot's moment a car is carried on as before. A car with no way to follow (a respawn, a
  parking manoeuvre, one drawn ahead of where the snapshot has it) keeps the 150 ms blend.
- 2D: a new snapshot draws the cars at the moment last drawn, and the timetabled trains wait
  for the frame, so neither flickers ahead.

### Measured

Full region, test build, headed Chromium, the bench as above; base `40d389d5` (lead's run), fix
this branch, same machine.

| Row | Base fps | Fix fps | Base reached | Fix reached | Base snap-backs | Fix snap-backs | Base jumps | Fix jumps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2D x1 | 56.5 | 57.1 | 0.92 | 1.04 | | | | |
| 2D x5 | 57.1 | 58.0 | 3.51 | 4.06 | | | | |
| 2D x20 | 56.5 | 56.7 | 10.11 | 13.76 | | | | |
| 3D x1 | 58.2 | 60.0 | 1.00 | 1.00 | 0 / 13,952 | 0 / 13,485 | 0 | 0 |
| 3D x5 | 59.3 | 59.9 | 4.44 | 4.63 | 50 / 12,432 | 1 / 14,605 | 0 | 0 |
| 3D x20 | 59.0 | 59.3 | 9.79 | 11.62 | 673 / 15,611 | 8 / 13,844 | 548 | 1 |

All six rows pass. The speed reached varies between runs with the machine's load (other agents
share it). `tests/render/motion-high-speed.test.ts` replays the fixture town at x10 reached as
unevenly as the page measured.

At x1 the cars are shown about 0.2 s of the run behind the worker (the clock shows tenths). Picking
uses the drawn positions, so a click hits the car as drawn.
