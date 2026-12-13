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
