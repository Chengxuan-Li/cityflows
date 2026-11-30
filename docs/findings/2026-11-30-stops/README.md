# Stop signs, and the car that halts past its line (TASK-433, Phase 1)

2026-11-30, branch `task/433-stops` on `origin/task/401-402-land` (`dc52024e`). Two candidate commits, nothing re-pinned, no parameter
changed. Traces: seed 1, 190 s of G1s@0 and S1. Flows: `npm run capacity-check`, seeds 1 to 5.

## 1. Where the 8.1 s a car goes

![Stop entry](stop-entry.svg)

Between one grant and the next (G1s@0, every car the same within 0.1 s):

| Part | Before | After candidate 1 |
|---|---:|---:|
| Car ahead starts until its rear passes the line (6.5 m at 1.5 m/s²); the next follows it | 2.9 s | 2.9 s |
| Next car from there to standing, 2 m short of the line (the last 4.4 m, 4.1 m after) | 4.1 s | 2.4 s |
| Standing: the 1 s rule, and 0.1 s for the step it stops in | 1.1 s | 1.1 s |
| **Total** | **8.1 s** | **6.4 s** |

- The **creep** is IDM's approach to a standing leader: it keeps a 1.2 s headway to the line, so from 1 m/s the last 0.8 m take 1.9 s.
  It is the largest part, 1.7 s above a 2 m/s² stop.
- The **1 s** is once a car, at the line. `stopped` (`engine.ts`, `commit`) counts only within 2.1 m of the line, at 0 speed, so standing
  behind another car does not count and does not restart anything; in the trace a follower never quite stops (0.14 m/s at 8.5 m).
- **Law.** None of the three gives a time, only a full stop: StVO Anlage 2 (Zeichen 206 and 294), TSRGD 2016 Schedule 9 Part 7 and
  Highway Code rule 171, MUTCD 2009 2B.05 (a "full stop"), UVC 11-403(b). The 1 s is ours (architecture section 8). In Germany and the
  UK the car that cannot see past the line stops again where it can; the engine does not model this.

**Candidate 1** (`f735c6a1`): at a stop sign the head brakes at `bMps2` to the stand it waits at, following only the car ahead past the line
(`stopAcceleration`, `idm.ts`). Test: T05 "a stop-sign queue moves up and stops without creeping" (8.1 s against under 7 s).

| Flow | G1s before | after | G2s before | after | G3s before | after |
|---:|---|---|---|---|---|---|
| 0 | 445 (0.41) | 563 (0.52) | 445 (0.43) | 563 (0.55) | 445 (0.49) | 563 (0.63) |
| 200 | 392 (0.47) | 476 (0.57) | 396 (0.52) | 490 (0.64) | 397 (0.57) | 490 (0.70) |
| 400 | 332 (0.52) | 395 (0.62) | 351 (0.63) | 417 (0.75) | 352 (0.66) | 417 (0.78) |
| 600 | 285 (0.58) | 331 (0.67)* | 305 (0.76)* | 349 (0.87)* | 304 (0.75) | 349 (0.86)* |
| 800 | 230 (0.60) | 256 (0.67) | 257 (0.88) | 294 (1.00) | 259 (0.84) | 295 (0.95)* |
| 1,000 | 170 (0.59)* | 182 (0.63) | 218 (0.98) | 244 (1.10) | 217 (0.89)* | 242 (0.99)* |

Cars an hour (ratio to the published value). * doubling the feed moved it 2% or more, so invalid: 3 rows before, 5 after.

It does not reach 0.9. Dwell alone, with a one-step full stop: about 504 (candidate off) and 666 (on); 0.5 s: 486 and 612 (seed 1, 200 s
windows, 18 cars an hour a car). Kinematics bound it: 6.5 m at 1.5 and 2 m/s² takes 3.9 s with no reaction time, so about
923 with no stand and 735 with 1 s. The published 900 to 1,091 (4.0 to 3.3 s a car) is not reachable with the 1 s and these parameters.

## 2. The car halting past its line

![Signal](signal-amber.svg)

Both traced hard stops (9.6 to 0 m/s, cars 548 and 53) go the same way:

1. Amber starts with the car 24.7 to 27.0 m from the line at 8.4 m/s: 17.8 m would stop it. It speeds up: `prepareTravel` (`engine.ts`) brakes for
   the **nearer** of leader and line, and its leader's rear is still short of the line.
2. At 8.8 to 8.9 m/s it can no longer stop at 2 m/s², and `signalAllows` (`intersection.ts`) grants it on amber, so it runs on.
3. At red it is 0.35 to 2.66 m past the line but 2.65 to 0.34 m short of the lane end. `signals()` (`intersection.ts`) releases the grant
   (`signal && !signalAllows`), and `commit` clamps to `max(previousPosition, stopM - minGapM)`, its own position. Speed 0.

**Cost.** No zone stop and no body overlap in S1, and the car stands on its lane before the lane end, so conflict zones and T21/T22 hold.
The stop-line clamp does not (it is the documented exception of TASK-094). It costs no saturation flow (1,635). 19 of 30 greens begin with a car
past its usual stop; it stands on the crossing, and its follower brakes at up to 9.7 m/s². Within 80 m of the line, seed 1:

| S1 variant, 1,800 s saturated | Cars an hour | Sat. flow | Steps over 5 m/s² | One-step stops | Entered on red | Greens with a car past |
|---|---:|---:|---:|---:|---:|---:|
| before | 742 | 1,635 | 111 | 19 | 0 | 19 of 30 |
| keep the grant past the line | 766 | 1,641 | 98 | 7 | 23 (up to 0.4 s) | 6 of 30 |
| keep it while it cannot stop | 804 | 1,641 | 88 | 0 | 42 (up to 2.5 s) | 0 |
| **candidate 2** | 720 | 1,643 | 0 | 0 | 0 | 0 |

With Poisson arrivals at 600 an hour: 41 steps over 5 m/s² and 8 one-step stops before, 0 and 0 after (worst 3.2 m/s²); at 300: 4 and 1, then 0 and 0.

**Candidate 2** (`517be548`): an ungranted car whose signal does not let it enter (`signalAllows`) also brakes for the line behind its leader.
Test: T26 "a queue that meets amber brakes for its stop line behind its leader". `capacity-check` S1: saturation 1,635 to 1,642, 19.2 greens to 0,
**12.35 to 12.00 cars a cycle, 741 to 720 an hour (-2.8%)**: cars that could stop no longer run the amber. S2 after: the same rows.
Both candidates are independent commits.

## Pins and checks

`npm test` after each: 2,336 and 2,337 passed, 2 skipped, none moved, the T46 hashes included. Not run: city and traffic tiers, so every Munich,
Freiburg or airport hash and baseline (`tests/city/freiburg.city.test.ts`, `bench/traffic-baseline.json`, the traffic tier) must be expected to move:
candidate 1 wherever a stop sign is on a trip, candidate 2 nearly everywhere. Contract sentences to change if they land: architecture
section 8 (`Acceleration from IDM`; `standing obstacle at the lane end`; TASK-094's exception) is not edited here.
