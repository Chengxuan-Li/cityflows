# TASK-501 (batch 4, P2): no car waits on a link with no room — parked

2026-12-06, on main `520aa1e1`. Branch `task/501-no-room-links`. Two attempts, both measured; parked under sprint
rule 7. Raw output: `D:/cityflows-wt/501-out`.

## The rule

- **Links.** `populateStops` (`src/network/stops.ts`) marks `CLane.noRoom` on a lane that runs from one signal
  control into another, is not an inner road of a group, and whose stop line leaves less than the design car and its
  gap (`DESIGN_CAR`, 4.5 + 2 = 6.5 m). Ten cities: 71 lanes (the 57 of TASK-496 across two controllers, plus 14
  between two single signal nodes). Munich and Sindelfingen have none.
- **Admission** (`src/sim/intersection.ts`, `linkRefusal`, called from `canGrant`). A car whose movement, or group
  chain, ends on such a link is admitted only when:
  - the movement it plans beyond the link shows green;
  - that movement's exit (a group's chain's) has room for its body (`blockedExit` with the distance to the link);
  - no car ahead stands on the link or just beyond it.

  Once admitted, the car is cleared through the far signal, as through an inner link (`signalAllows`). A car not yet
  past its own line gives the grant back when the far light changes and it can still stop.
- **Reason.** A car standing on such a link has its tail in the junction behind. RiLSA keeps the inner area between
  coordinated signals clear (a cleared vehicle does not stop in it). StVO section 11(1), Highway Code rule 174 and
  MUTCD 4D: do not enter a junction you cannot leave. TASK-131 phase 3 item 2: inner links never hold a queue.

## Why it is parked

The links join two signal controllers that are not coordinated. Holding a car at one controller for the other's
green makes a wait the rule creates. At London City's groups 3 and 10 (r:2312, r:2313) and Boston's groups 3 and
20 (r:2625, r:3470), the links run both ways. The two actuated controllers change in step: each serves its own held
head while the other serves the head held for it. Each head stands until it respawns (174 s).

- **Attempt 1 (hold, `d148193c`).**
  - The links are clear: London City seed 3 stands 325 car-seconds on links, against 6,127 on main. The longest
    stand is 19 s, against 393 s.
  - The rule makes mutual waits: London City seed 2 has 57 respawns and 2 gridlocked, and does not drain (main: 0).
    Boston seed 1 has 7 + 6 `signal` respawns at n:643 and n:641, the heads of r:3469 and r:642 held for r:3470's
    far green.
  - Picture `lcy-s2-attempt1-0820.png`: the links are empty, and the roots are the held heads on r:1105 and r:1970.
- **Explored within attempt 2 (not kept).** The held head was treated as TASK-222 treats a car a rail crossing holds:
  both controllers' greens are needed together (`linkRed` in `src/sim/signals.ts`, with and without TASK-362's
  shared line). London City seed 3 got 80 and 54 respawns, against 18 with the hold alone. Diff in
  `D:/cityflows-wt/501-out/attempt2-signals.diff`.
- **Attempt 2 (kept on the branch, `b2be1804`).**
  - A car already on a no-room link is not held for the next one. A car on r:2313 bound through group 3 onto r:2312
    had stood there 150 s.
  - A head held for the far green for a whole cycle of the far signal goes on its own green, as on main.
  - No gridlock, and every run drains. But the guard lets cars onto the links again (London City seed 3: 1,564
    car-seconds, longest 146 s). London City seed 2 and Boston still have more respawns than main.

**Recommendation.** The rule needs the two controllers coordinated, not one held for the other. Make a controller
of the two signal nodes or groups a no-room link joins: one program, as TASK-131 gives a group. That can be done at
compile (`signalControllers` and the derived program) or by grouping at import (`src/importers/osm/split.ts`, which
rebuilds every archive). Then the link is an inner link, and the box rule already admits a car through it.

## Measures

### Traffic

Mornings 07:00 to 10:00 at 0.15, seeds 1 / 2 / 3. Main is TASK-496's run of `520aa1e1`. Munich's state hashes are
equal to main's in both attempts: it has no marked link.

| City | Main: completed, delay (s), respawns, gridlocked | Attempt 1 | Attempt 2 |
| --- | --- | --- | --- |
| Munich | 2,563 / 2,536 / 2,547; 106.3 / 75.3 / 89.8; 6 / 0 / 4; 0 | identical | identical |
| London City | 1,938 / 1,953 / 1,896; 124.0 / 192.3 / 784.5; 0 / 0 / 120; 0 | 1,937 / 1,942 / 1,904; 195.3 / 538.7 / 377.9; 1 / 57 / 18; 0 / 2 / 0 (seed 2 does not drain) | 1,937 / 1,939 / 1,899; 179.8 / 571.9 / 525.2; 2 / 38 / 30; 0 |
| Boston | 4,337 / 4,289 / 4,300; 497.4 / 410.3 / 533.9; 80 / 47 / 72; 0 | 4,302 / 4,284 / 4,295; 687.1 / 471.0 / 497.8; 148 / 99 / 103; 0 / 0 / 1 (seed 3 does not drain) | 4,318 / 4,304 / 4,302; 614.9 / 437.1 / 486.9; 116 / 76 / 87; 0 |

Traced (`bench/day-jam.ts`, attempt 1):
- **London City seed 2:** 59 respawns.
  - At group 3: n:281 has 11 `signal` respawns, heads of r:1970 held for r:2312's far green; n:1143 has 1.
  - At group 10: n:1106 has 7 `signal` respawns, heads of r:1105 held for r:2313's far green; n:811 has 16 `box`,
    the queue behind them; n:810 has 1.
  - The 2 gridlocked trips are on r:1110 behind them.
- **Boston seed 1:** 148 respawns (main 80).
  - New `signal` respawns held by the rule: n:643 7 and n:641 6 (r:3470's far green), and n:2335 2 (its chain ends on
    r:3326).
  - Other new `signal` respawns, not traced: n:463 6, n:3334 3, n:1948 2. Their exits are not marked links.
  - n:2314 `box` has 12 (main 3). The rest are main's clusters (n:4384 13, n:518 11).

### Overlaps

`bench/car-overlaps.ts`, 0.15, seed 1, 07:00 to 10:00 (Heathrow to 08:00), run as TASK-496 ran it, at `b2be1804`.
Pairs are counted at first contact; each cell is main / branch, and a cell that differs is in bold. Main is TASK-496's
run of `520aa1e1`. Munich and Sindelfingen have no marked link, and Munich's state hashes are identical, so they are
unchanged by construction.

| Cause | Boston | Freiburg | Heathrow | London City | Lübeck | Philadelphia | York | Zurich | all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3a | **46 / 51** | **9 / 8** | 1 / 1 | 0 / 0 | 8 / 8 | **1 / 0** | **3 / 2** | **2 / 1** | 70 / 71 |
| 3b | **535 / 496** | **1 / 2** | 6 / 6 | **9 / 6** | 0 / 0 | **0 / 1** | 4 / 4 | **61 / 58** | 616 / 573 |
| 4 | **1 / 2** | 0 / 0 | 0 / 0 | 0 / 0 | 4 / 4 | 0 / 0 | 0 / 0 | 0 / 0 | 5 / 6 |
| 5 | 3 / 3 | 0 / 0 | 0 / 0 | **1 / 0** | 0 / 0 | **1 / 0** | 0 / 0 | **0 / 1** | 5 / 4 |
| 7b | **10 / 23** | 0 / 0 | 6 / 6 | **53 / 51** | 53 / 53 | **6 / 0** | **1 / 0** | **12 / 15** | 141 / 148 |
| 7c | **14 / 22** | **1 / 0** | 3 / 3 | **1 / 2** | 1 / 1 | 2 / 2 | 0 / 0 | **3 / 2** | 25 / 32 |
| 8a | 0 / 0 | 0 / 0 | 0 / 0 | 2 / 2 | 0 / 0 | 6 / 6 | 0 / 0 | 0 / 0 | 8 / 8 |
| 8b | **451 / 439** | 81 / 81 | 299 / 299 | **425 / 426** | 370 / 370 | **439 / 452** | **300 / 296** | **394 / 380** | 2,759 / 2,743 |
| 8c | 12 / 12 | 0 / 0 | 13 / 13 | **8 / 9** | 7 / 7 | **2 / 4** | **4 / 5** | **33 / 30** | 79 / 80 |
| 10 | **439 / 655** | 5 / 5 | 39 / 39 | **193 / 189** | 3 / 3 | **10 / 9** | **5 / 2** | **241 / 242** | 935 / 1,144 |

The gate fails: some causes rise. The largest rises are in Boston:
- 7b, 10 to 23: n:1948 has 7 (group 17, the links r:2531 and r:1949);
- 7c, 14 to 22: n:2628 has 9, a new place;
- 3a at n:1947, 7 to 15;
- 10, 439 to 655: under bridges, a measure of levels.

The other rises are 1 to 3 pairs (Zurich 7b +3, Philadelphia 8b +13 and 8c +2). They follow the traffic, which
differs from main in every city with a marked link.

447 B's lanes improve:
- Philadelphia r:1721 and r:1233: 6 7b to 0, and 2 7c each as before.
- London City r:2562: 44 7b to 45. Its link runs from n:89 into group 26, and the turns off it share their green with
  the opposing stream, so cars wait there for a gap.
- Lübeck r:2331: 44, unchanged. It ends at the signal n:1594 but does not start at one, so it is not marked.

### Airside

`bench/airside-delay.ts --checks --vehicles`, London City d1, Zurich d1 (`--daily 730`), Heathrow p1 (`--from 6 --to
8`), Boston d1, at `b2be1804`. Each is identical to the `984ebfb8` references, `wallS` aside.

### Tests

New `tests/sim/T501-short-link.test.ts`:
- a link between two signals too short for a car is marked, and a longer one is not;
- two signals 5 m apart: no car stands on the link, and the 30 cars drain. On main, cars stand on the link for 5,244
  car-steps.

Tiers at `b2be1804`:
- `npm run check`: 397 files passed, 1 skipped; 2,877 tests passed, 5 skipped.
- `test:traffic:light`: 2 files passed; 5 tests passed, 1 expected fail.
- `test:e2e:light` on its own port: 80 passed, 1 skipped.
- `test:city`: 1 failed, 494 passed, 8 skipped. Freiburg's morning `stateHash` pin moves from 162610491 to
  1348814178, because Freiburg has 19 marked links. It is not re-pinned, since the branch is parked.

`tests/traffic/bundled-airport-load.test.ts` was not run. It pins the compiled hash of the four airport cities, which
the new lane mark changes by construction. Airside identity is shown above. No archive was rebuilt.

## Pictures

- `lcy-s3-main-0820.png`: main, London City seed 3 at 08:20. Cars stand on the 5 m links r:2312 and r:2313, with
  their tails in the other group.
- `lcy-s2-attempt1-0820.png`: attempt 1, London City seed 2 at 08:20. The links are clear, and the heads on r:1105 and
  r:1970 are held, each for the other group's green.
