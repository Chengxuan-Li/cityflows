# Transit mornings again, incidents and higher demand (TASK-458 phases 2 again, 4 and 5)

2026-12-02/03, code `ad25d9a4` (main `5c90de55`), Node 24.21.0, demand 0.15 unless said, mode choice on. Transit on = the bus lines
of the city's plan (`--transit on`); trains on states of their own (`--trains stateful`) in a separate pass, seed 1. Synthetic traffic,
lines, timetable and riders throughout, not observed. Measurement only: nothing is turned on by default, no `src/` or archive change.
Run outputs are in `D:/cityflows-wt/458-runs-1202/` (outside the repository). At most four processes at once on a shared machine.

```
npm run day-run -- <mornings> --seed 1-3 --from 7 --to 10 --transit off,on --jobs 3 --limit 60 --resume
npm run day-run -- <mornings> --city <the ten> --seed 1 --from 7 --to 10 --transit on --trains stateful --jobs 3 --limit 60 --resume
node --experimental-strip-types --import ./bench/register.ts bench/day-gates.ts <this dir> <mornings> --name mornings
node --experimental-strip-types --import ./bench/register.ts bench/day-incidents.ts <incidents> --jobs 1 --mornings <mornings>
node --experimental-strip-types --import ./bench/register.ts bench/train-prototype.ts
npm run day-run -- <demand> --city freiburg,munich,luebeck --scale 0.5 --seed 1 --from 7 --to 10 --transit off,on --jobs 3
```

`bench/day-incidents.ts` is new (phase 4, below); `bench/day-run.ts`'s `runDay` takes an `onStep` look at the engine after each step
for it. Nothing else changed in the bench.

## Phase 2 again: mornings on today's main, 07:00 to 10:00, seeds 1 to 3

60 runs off and on, all finished (Heathrow 245 to 395 s a simulated hour on the loaded machine, under the 60 min limit, so no cut
at 08:00), plus 10 runs with stateful trains. Wall time of all the runs here: 23:40 to 01:58 EST, about 2 h 20 min. `mornings.md` has every rule, run, stand and the trains; `mornings-counts.md` a row a run.

![Cars, off against on](mornings-cars.png)

![Buses and riders](mornings-buses.png)

Each cell: 2026-12-01 → today where it moved, today alone where it did not. Runs, riders and denied are sums over the three seeds,
delays and respawns means.

| City | Bus runs done of due | Cancelled | Longest bus stand (s) | Late: mean, worst (s) | Boarded a bus | Denied, gave up | Car delay off, on (s) | Respawns off, on | State hash against 12-01 | Fit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| freiburg | 90 of 90 | 0 | 183 | 53, 358 | 2 | 0, 0 | 60.3, 62.0 → 60.2, 61.9 | 0, 0.3 | differs (off and on) | fit |
| munich | 90 of 90 | 0 | 173 | 73, 418 | 121 | 0, 0 | 86.7, 89.6 | 4.0, 3.3 | **equal**, all 18 hours | fit |
| sindelfingen | no line | - | - | - | - | - | 17.1, 17.1 | 0, 0 | differs, counts equal | no line; on equals off by hash |
| philadelphia | 200 → **270 of 270** | 58 blocked, 12 open → **0** | 8,842 → 414 | 111, 1,038 → 114, 929 | 197 → 278 | 0, 32 → 0, 0 | 153.4, 176.0 → 151.8, 157.2 | 8.3, 44.7 → 9.0, 7.3 | differs | **unfit → fit** |
| luebeck | 360 of 360 | 0 | 47 | 61, 254 | 380 | 0, 0 | 130.0, 130.9 | 0, 0 | **equal** | fit |
| york | 450 of 450 | 0 | 94 | 57, 257 | 70 | 0, 0 | 82.4, 87.0 | 0.3, 0 | **equal** | fit |
| london-city-airport | 145 of 150 | 5 blocked | 998 → **1,911** | 340, 1,791 → 385, 2,609 | 97 → 94 | 0, 0 → 0, 1 | 265.1, 240.2 → 263.8, 242.7 | 42.0, 37.3 → 45.3, 41.0 | differs | **unfit**, now fails rule 2: n:145 (rank) |
| heathrow | 390 of 390 | 0 | 581 → 172 | 108, 964 → 105, 759 | 813 → 811 | 3,525, 1,007 → 3,535, 1,008 | 135.0, 140.9 → 135.3, 141.8 | 1.0, 4.3 → 2.0, 3.7 | differs | buses fit; **riders unfit**: line 1 full |
| zurich-airport | 330 of 330 | 0 | 287 | 125, 1,222 → 126, 1,230 | 309 → 308 | 38, 2 → 36, 2 | 144.6, 166.0 → 149.6, 162.5 | 1.0, 9.7 → 1.7, 9.3 | differs | fit (line 3 full at times) |
| boston-logan | 461 → 463 of 480 | 19 → 17 blocked | 1,153 → 1,105 | 357, 2,473 → 412, 2,847 | 139 | 0, 3 → 0, 5 | 427.7, 437.7 → 479.6, 490.2 | 134.0, 133.3 → 146.3, 164.7 | differs | **unfit**: four junctions and three more lanes |

### Gates

| Rule | Result |
| --- | --- |
| 1. Off equals main | Today's code is main's; not run against another copy. Against 12-01 (other code): equal at every hour in Munich, Lübeck and York, off and on, 54 of 54 hours; the other seven differ (below) |
| Sindelfingen (no line) on equals off | pass, 3 of 3 |
| 2. No bus respawned or failed | **pass**, 36 runs with buses: every cancellation is `blocked` (Boston 17, London City 5) |
| 2. No bus or train standing over 1,800 s | **fail in one run**, London City seed 3: `ln:10624/1` on `r:181#0` (the turn into `r:843` at n:145) from 08:13 for 1,911 s, on the engine's blocked list. 12-01: 998 s on the same lane, same seed. Every other stand is under 1,105 s; trains at most 40 s |
| 2. No bus past the end of its lane | **pass, counted in all 40 runs with transit** (12-01: the column came after the seven fast cities ran). Philadelphia seed 2 has none |
| 2. No bus waiting over 1,800 s to leave a stop | pass, worst 237 s (Zurich) |
| 2. Every run done, cancelled or open with a reason | pass, every sum closes in 40 runs; no run open late at 10:00 (12-01: Philadelphia seed 2's 12) |
| 3. Boarded = alighted + aboard | **pass**, 36 runs, buses and trains |
| 3. Nobody waits past 30 min uncounted | **pass**; give-ups 1,008 at Heathrow, 5 Boston, 2 Zurich, 1 London City |
| 4. Cars, on against off (reported) | Munich +3.3 % mean delay (proposed bar 3 %), Freiburg +1.7 s (bar 5 s). Respawns as the mean of three seeds worse on: Boston (146.3 to 164.7, seed 1 155 to 201), Zurich (1.7 to 9.3), Heathrow (2.0 to 3.7). No gridlocked trip with buses on |
| 5. Denied, occupancy, step time (reported) | Denied: Heathrow 3,535, Zurich 36, none elsewhere. Step time on over off 0.97 to 1.16 |

### What moved and why

Code since 12-01's `4a96db1b`: TASK-481 (a bus stands at its stop only on its route's last road), TASK-471 phase 2 (stop lines moved where
a waiting car is clear), TASK-454 phase 5 with TASK-449 (train and tram service as generated lines of the plan, rail lines in the ten
archives, a bent fork follows its main branch), TASK-480's fixes (stateful train hash, a live edit keeps a dwelling bus, headway windows of
at least 60 s, walkers look for a covering bus only with buses). Generated cities touch none of the ten.

- **Philadelphia seed 2 now passes rule 2 (TASK-481).** The runaway bus of `ln:10771/0` on `r:1187#2` is gone: 30 of 30 runs, longest stand
  167 s, no bus past a lane's end, no run open; car respawns 120 → 7 and car delay 223.7 → 163.9 s for that seed. The fix is in
  `src/sim/bus.ts`'s stop step, which changes only runs with buses; Philadelphia's off runs moved too, by TASK-471 (below).
- **Munich, Lübeck and York are byte-identical to 12-01**, off and on, at every hour: TASK-471 moved no lane in Munich or Lübeck and one in
  York whose move changes nothing in these mornings; the rail changes of TASK-454 phase 5 do not reach a timetable run's state there.
- **Freiburg, Sindelfingen, Philadelphia, London City, Heathrow, Zurich and Boston differ off as well as on.** Those are exactly the cities
  where TASK-471 moved lanes (1, 7, 2, 5, 18, 13 and 14 lanes). Freiburg and Sindelfingen differ in hash only (counts and delays equal to
  the tenth or within 0.7 s). The rest move as 471's own table said: Boston's mean delay off 427.7 → 479.6 s (471 measured 507 → 517 on its
  draw; "more cars stop past a moved line on an exit they expected to clear"), Zurich off 144.6 → 149.6 s.
- **London City seed 3 crosses 1,800 s (998 → 1,911 s)** at the same lane of the same known defect (n:145, the rank: the bus turns right into
  `r:843` from `r:181` while the through street keeps it full). 471 moved five London City lanes (n:94 among them) and the street's queue
  changed; the defect is the same, the stand only longer. Seed 1 also stands there now (346 s).
- **Boston**: the same four junctions (`r:1912#1` at n:541 up to 1,105 s, `r:1815#0` 742 s, `r:521` and `r:517` at n:518 671 and 547 s) and
  three lanes new to the list, each a single stand: `r:3529#0` (into n:616) 581 s, `r:487#0` (Day Square into n:486, the start of
  `r:1912`) 391 s. Blocked runs 19 → 17; worst lateness 2,473 → 2,847 s; respawns with buses 133.3 → 164.7 (seed 1 155 → 201 off to on).
  Its off delay rose with 471 too, so on against off is the reading: +10.6 s, +18.4 respawns.
- **Heathrow**: unchanged in kind (line 1 full: 1,105 to 1,224 denials and 316 to 356 give-ups a morning); its longest bus stand 581 → 172 s.
- **Stateful trains, Freiburg (TASK-454 phase 5): 136 → 62 trains over 5 s late, summed delay 10,045 → 974 s, longest stand 124 → 40 s,
  longest wait outside the map 232 → 3 s.** Route 1 at Hauptbahnhof now has its own track (the 12-01 rail count's "separate track for
  each direction"). Munich unchanged (60 late, 989 s); elsewhere 0 to 16 late, as before.

### Trains on their own states (seed 1, with buses)

See `mornings.md`, "Trains": no train stands over 40 s in the map; crossing closures stateful against timetable within 2; car delay and
respawns equal to the timetable's but in Munich (98.9 → 93.2 s, 5 → 2) and Zurich (159.2 → 155.6 s, 9 → 6).

## Phase 4: incidents

### Bus cities: a cancelled hour and a closed stop

Nine cities with lines (Sindelfingen has none), seed 1, 07:00 to 11:00, demand 0.15, buses on. Each incident is a live edit made at
08:00 through the editor's `setDisruption` and `engine.patch` (TASK-456 phase 3), with no `src/` change:

- **cancel:** the line with the most boardings before 08:00 (ties by calls planned in the hour) has its runs from 08:00 to 09:00
  cancelled (`cancelTrips`);
- **close:** the stop with the most boardings before 08:00 is closed from 08:00 to 09:00 (`closeStop`);
- **control:** the same edit at the same time, cancelling that line from 12:00, after the run's end. A live edit that acts on nothing
  still changes the run from the next hour on (below), so the incident is read against the control, not against the plain morning.

"Calls disturbed" counts calls planned from 08:00 to 11:00 served in one run only, or leaving more than 60 s apart; "service back after"
is from 09:00 to the last disturbed call planned after it ("at once": none; "not by 11:00": one in the last 15 min). "Riders affected"
counts riders (person and trip) on a platform in one run only, or whose longest wait or time off the platform moved by 60 s or more
(sampled every 5 s). Riders, cars and respawns are the incident less the control. Every row: `incidents.md`.

| City | Incident (08:00 to 09:00) | Boarded there before 08:00 | Calls in the hour | Runs cancelled | Calls skipped | Calls disturbed (other lines) | Service back after | Riders affected | Gave up | Bus boardings | Car delay (s) | Rule 2 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- |
| freiburg | line 1 (`ln:13406`) cancelled | 0 | 36 | +10 | 0 | 30 (0) | at once | 0 | 0 | 0 | +0.2 | pass |
| | stop Fahnenbergplatz (`sp:13392`) closed | 0 | 12 | 0 | +12 | 14 | 5 min | 0 | 0 | 0 | +0.1 | pass |
| munich | line 1 (`ln:10900`) cancelled | 13 | 48 | +10 | 0 | 40 (0) | at once | 17 | 0 | -17 | +0.6 | pass |
| | stop Gollierplatz (`sp:10886`) closed | 7 | 6 | 0 | +6 | 6 | at once | 11 | +2 | -8 | -0.7 | pass |
| philadelphia | line 1 (`ln:10768`) cancelled | 25 | 42 | +11 | 0 | 53 (14) | at once | 49 | +2 | -33 | +2.9 | pass |
| | stop N 12th St & Walnut St (`sp:10750`) closed | 14 | 12 | 0 | +12 | 31 | 0 min | 46 | 0 | -21 | +0.4 | pass |
| luebeck | line 3 (`ln:13861`) cancelled | 23 | 60 | +10 | 0 | 50 (0) | at once | 12 | 0 | -6 | 0.0 | pass |
| | stop Kohlmarkt (`sp:13804`) closed | 15 | 18 | 0 | +18 | 19 | at once | 9 | 0 | -1 | +2.7 | pass |
| york | line 1 (`ln:13904`) cancelled | 6 | 60 | +10 | 0 | 51 (1) | at once | 7 | 0 | -4 | -1.3 | pass |
| | stop Clifford Street (`sp:13885`) closed | 3 | 12 | 0 | +12 | 16 | at once | 2 | 0 | -1 | -0.3 | pass |
| london-city-airport | line 1 (`ln:10621`) cancelled | 13 | 120 | +10 | 0 | 104 (4) | at once | 12 | 0 | -10 | +17.1 | pass |
| | stop UEL Docklands Campus (`sp:10600`) closed | 5 | 6 | 0 | +6 | 33 | 0 min | 8 | 0 | -8 | 0.0 | pass |
| heathrow | line 1 (`ln:34990`) cancelled | 89 | 90 | +10 | 0 | 75 (0) | at once | **253** | -115 | -102 | -3.4 | pass |
| | stop Heathrow Terminal 4 (`sp:34867`) closed | 72 | 12 | 0 | +12 | 12 | at once | **257** | -140 | -81 | -2.0 | pass |
| zurich-airport | line 3 (`ln:24647`) cancelled | 29 | 90 | +10 | 0 | 80 (5) | 0 min | 55 | -2 | -50 | -2.2 | pass |
| | stop Bühlhof (`sp:24550`) closed | 14 | 6 | 0 | +6 | 48 | 0 min | 48 | -3 | -7 | -5.6 | pass |
| boston-logan | line 2 (`ln:24925`) cancelled | 6 | 54 | +19 (8 blocked) | 0 | 227 (168) | **95 min** | 35 | +7 | -17 | +14.7 | pass |
| | stop Lexington St @ Putnam St (`sp:24150`) closed | 4 | 18 | +7 (blocked) | +13 | 218 | **95 min** | 32 | +5 | -11 | +40.4 | pass |

**Gate: rule 2 passes in all 29 runs** (controls and the two runs without an edit included): no bus respawned or failed, no stand over
1,800 s, no bus past a lane's end, every run done, cancelled or open with a reason, every sum closes. Rule 3 passes in all 29.

- **The service comes back at once in eight cities.** A cancelled hour takes exactly the runs that had not begun at 08:00 (10, or 11 in
  Philadelphia; the 08:00 departures had left), a closed stop is skipped by every call of the hour (6 to 18), and the runs after 09:00 keep
  their times. Freiburg's closed stop leaves calls disturbed until 09:05, Philadelphia's, London City's and Zurich's within a minute.
- **Boston does not settle for 95 minutes.** Either incident gives other lines' buses blocks the control does not have (8 and 7 runs
  cancelled `blocked`, at n:541 `r:1912#1` up to 1,394 s and `r:1815#0` 990 s), 168 of 227 disturbed calls are on other lines, and the
  tail runs to 10:35. One seed, in the city whose junctions are already on the repair list; the incident tips them, it does not make them.
- **Riders are told, not stranded.** A rider whose run is cancelled or whose stop closes is asked to re-plan (TASK-455's `onFail`) instead
  of waiting out the 30 minutes, so give-ups fall where the line was full: Heathrow line 1 cancelled, 253 riders affected, 115 fewer give
  up and 102 fewer board; Terminal 4 closed, 257 affected, 140 fewer give up. Elsewhere 0 to 55 riders are affected and give-ups move by 0 to
  +7 (Boston). Set down: at most 2.
- **Cars barely notice** (reported, not a gate): -5.6 to +2.9 s mean delay but for London City's cancelled line (+17.1 s, one seed; London
  City's seeds spread by 100 s) and Boston (+14.7 s, +40.4 s).
- **A live edit that changes nothing changes the run.** The control's 08:00 edit (a window after the run's end) gives another state hash
  from 09:00 on in every city, against the morning run without an edit, and the two runs without an edit (Freiburg, Lübeck) have exactly the
  morning's hashes, so the watching does not. `engine.patch` rebuilds the junctions, merges, signal control and the rerouter's state for any
  edit (`src/sim/engine.ts` `patch`); which of them moves the state was not traced (repair list).

### Rail cities: not injected in a day run (missing hooks)

Neither rail incident reaches the engine of a day run without a `src/` change, so neither was made there:

- **300 s closed track.** The plan has `{ kind: 'blockTrack', track, fromS, toS }` (schema, `setDisruption`, kept in
  `compiled.transit.disruptions` by `src/network/transit.ts`), but no mover reads it. `createStatefulMover`
  (`src/sim/trains/stateful.ts`) calls `createTrains(rail, table, { fromS, warningsS })` with no `disruptions`, and keeps the same
  `trains` across `engine.patch`; the timetable mover cannot hold a train at all. Missing hook: the compiled `blockTrack`
  disruptions, as `closeTrack` on the rail graph's track index, passed to `createTrains` at load and to the kept trains on a patch
  (for example `createRailCrossings(..., disruptions)` and a `trains.disrupt(list)`).
- **120 s extra dwell.** The plan's `Disruption` has no dwell kind (`cancelTrips`, `closeStop`, `blockTrack`, `speedLimit`); the train
  engine's `TrainDisruption` `{ kind: 'dwell', departure, cycle, stop, extraS }` exists only as an option of `createTrains`. Missing
  hook: a dwell disruption in the plan (or an engine method) that reaches the stateful mover.

Both are in `src/sim/` (the other lead's) and `src/schema`, out of this task. Riders affected by a train incident are therefore not
measured. What the trains alone do is TASK-423's bench, `bench/train-prototype.ts`, run again on today's code (two hours, the incident
at 1,800 s, against the same run without it, no roads and no riders):

| City | Incident | Trains hit | Sum of delays | Worst | Standing at once (without) | Recovered after | 2026-11-30 (TASK-423) |
| --- | --- | ---: | ---: | ---: | --- | ---: | --- |
| boston-logan | dwell +120 s | 2 | 149 s | 120 s | 1 (0) | 200 s | same |
| | `rt:21439` closed 300 s | 1 | 197 s | 197 s | 1 (0) | 52 s | same |
| freiburg | dwell +120 s | 1 | 120 s | 120 s | 1 (1) | **40 s** | 28 hit, 3,228 s, not in two hours |
| | `rt:12534` closed 300 s | 3 | 400 s | 199 s | 3 (1) | 222 s | `rt:12592` (tram trunk) was the busiest: 5 hit, 386 s |
| heathrow | dwell +120 s | 2 | 266 s | 139 s | 1 (0) | 492 s | same |
| | `rt:29770` closed 300 s | 2 | 161 s | 87 s | 1 (0) | 905 s | same |
| london-city-airport | dwell +120 s | 2 | 127 s | 120 s | 1 (0) | 409 s | same |
| | `rt:9904` closed 300 s | 1 | 112 s | 112 s | 1 (0) | 119 s | same |
| luebeck | dwell: no route with stops | - | - | - | - | - | same |
| | `rt:13457` closed 300 s | 1 | 51 s | 51 s | 1 (0) | 46 s | same |
| munich | dwell +120 s | 1 | 120 s | 120 s | 1 (1) | 42 s | same |
| | `rt:10377` closed 300 s | 2 | 301 s | 260 s | 2 (1) | 100 s | same |
| philadelphia | dwell +120 s | 1 | 120 s | 120 s | 0 (0) | 91 s | same |
| | `rt:10434` closed 300 s | 6 | 594 s | 268 s | 3 (0) | 517 s | same |
| sindelfingen | dwell +120 s | 1 | 120 s | 120 s | 0 (0) | 42 s | same |
| | `rt:2553` closed 300 s | 1 | 61 s | 61 s | 1 (0) | 102 s | same |
| york | dwell: no route with stops | - | - | - | - | - | same |
| | `rt:13552` closed 300 s | 2 | 216 s | 204 s | 1 (0) | 86 s | same |
| zurich-airport | dwell +120 s | 1 | 120 s | 120 s | 0 (0) | 584 s | same |
| | `rt:20567` closed 300 s | 2 | 367 s | 234 s | 2 (0) | 185 s | same |

No margin; the 5 % margin rows (in the bench's output) differ by a few seconds. Every incident recovers within the two hours, no body
overlaps and no block is shared. Freiburg's Hauptbahnhof dwell, the one that "has not recovered in two hours" in TASK-458's finding, now
recovers in 40 s: route 1 has its own platform track since TASK-454 phase 5. As a rail gate, rule 2 cannot be read here (no day run).

## Phase 5: demand 0.5, Freiburg, Munich and Lübeck, 07:00 to 10:00, seed 1

Reported, no bar. Six runs, all finished; the whole table (cars, buses, trains, riders) is `D:/cityflows-wt/458-runs-1202/demand/table.md`.

| City | Transit | Cars completed | Open at 10:00 | Respawns | Gridlocked | Mean delay (s) | Bus runs done of due | Cancelled (blocked) | Not started or late | Longest bus stand (s) | Bus riders boarded, gave up | Step wall (s a simulated hour) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| freiburg | off | 3,493 | 1,326 | 1,176 | 34 | 1,242.3 | - | - | - | - | - | 71.6 |
| freiburg | on | 3,457 | 1,348 | 1,245 | 34 | 1,332.9 | 11 of 30 | 10 | 9 | **5,263** (`r:1381#0`) | 1, 3 | 76.8 |
| munich | off | 6,580 | 524 | 985 | 7 | 1,487.2 | - | - | - | - | - | 74.1 |
| munich | on | **5,214** | **1,780** | 1,598 | 23 | 1,302.1 | 9 of 30 | 21 | 0 | 1,435 (`r:663#0`) | 50, 179 | 135.2 |
| luebeck | off | 4,825 | 2,423 | 2,613 | 85 | 1,303.8 | - | - | - | - | - | 139.0 |
| luebeck | on | 4,866 | 2,351 | 2,548 | 92 | 1,094.3 | 42 of 120 | 40 | 38 | **5,130** (`r:2237#0`) | 181, 361 | 140.8 |

At 0.5 the roads of all three are past saturation without a bus (1,326 to 2,423 car trips open at 10:00, mean delay over 1,200 s,
respawns in the thousands; TASK-441 had 1,259 to 10,464 open), and the buses stand in the same queues. Every bus stand of 300 s or
more is on the engine's blocked list and every sum closes, but four stands pass 1,800 s (Freiburg `ln:13406/1` on `r:1381#0` 5,263 s;
Lübeck `ln:13864/1` on `r:2237#0` 5,130 s, `ln:13864/0` on `r:1420#0` 4,486 s, `ln:13855/1` on `r:178#0` 2,848 s): rule 2 as written
would fail at this demand. TASK-452's 900 s rule cancels the block's runs, but the bus itself stays in the queue until the queue moves.
Munich is the one where the buses change the cars: 1,366 fewer car trips completed, 1,256 more open, 16 more gridlocked, and stepping
1.82 times as long, while its mean delay over completed trips falls (the slow trips are not completed). Line 1's two buses stand
400 to 1,435 s on `r:654#0`, `r:663#0` and `r:144#0`; not traced further. Riders: 179 give-ups in Munich and 361 in Lübeck against 0 at
0.15, from buses that do not come.

## Repair list

One line a defect; "traced" means the chain was followed to the rule that makes it, "not traced" that only the place is known.

| # | City | Where | What | Cause | Package |
| ---: | --- | --- | --- | --- | --- |
| 1 | london-city-airport | n:145, `r:181#0` → `r:843` (`ln:10624`) | bus stands 1,911 s (seed 3, fails rule 2; 998 s on 12-01), 5 runs blocked, worst lateness 2,609 s | traced (12-01, TASK-470): the right turn waits for a gap the through street never leaves; the rank of n:145 is not touched | TASK-445's option at n:145 (the turn's rank or a give-way for the bus), with a London City seed-3 morning as its gate |
| 2 | boston-logan | n:541, `r:1912#1` | stands up to 1,105 s (1,394 s after an incident); most blocked runs | traced (12-01): the right of way to the right holds the bus | a Boston junction package: n:541's priority |
| 3 | boston-logan | `r:1815#0` (Massachusetts Turnpike) | stands up to 742 s (990 s after an incident) | traced (12-01): a lane change beside a full lane | same package: the bus's lane change (bus-cities point 4) |
| 4 | boston-logan | n:518, `r:517#0`, `r:521#0`, `r:523#0` (Putnam St) | stands up to 671 s | traced (12-01): the stop sign | same package: n:518 |
| 5 | boston-logan | `r:3529#0` into n:616 (Lexington St), `r:487#0` into n:486 (Day Square) | single stands of 581 s and 391 s, new since 12-01 | not traced; with TASK-471's 14 moved Boston lanes the queues moved | trace in the same package before fixing |
| 6 | heathrow | line 1 (`Bus 1 to Wheatsheaf`) | full: 3,535 denials and 1,008 give-ups over three mornings | traced (12-01): a generated line's frequency and size against airport staff demand, not a code defect | left by the owner; carried |
| 7 | zurich-airport | line 3 | full at times: 36 denials, 2 give-ups | as 6 | carried with 6 (line sizing of generated lines) |
| 8 | all rail cities | `src/sim/trains/stateful.ts`, `src/sim/rail-crossings.ts` | a closed track cannot be injected into a day run: the plan's `blockTrack` reaches no mover | traced: `createTrains` gets no `disruptions` from the engine, and the kept trains get none on a patch | the sim lead (454's side): pass compiled `blockTrack` as `closeTrack` at load and on patch |
| 9 | all rail cities | `src/schema/transit.ts` `Disruption`, the stateful mover | an extra dwell cannot be injected: the plan has no dwell disruption | traced: `TrainDisruption` `dwell` exists only as a `createTrains` option | with 8: a dwell disruption in the plan (or an engine call) that reaches the mover |
| 10 | all | `engine.patch` (`src/sim/engine.ts`) | an edit that changes no road (here a disruption after the run's end) changes the state from the next hour | not traced: `patch` rebuilds junctions, merges, signal control and rerouter state for any edit | the sim lead: a plan-only patch that leaves the road state as it is, or a note that any live edit perturbs |
| 11 | freiburg, luebeck at 0.5 | `r:1381#0`; `r:2237#0`, `r:1420#0`, `r:178#0` | buses stand 2,848 to 5,263 s in saturated queues (rule 2 as written fails at 0.5) | traced to the queue: the cars ahead are gridlocked (34 and 92 gridlocked trips); the 900 s rule cancels runs, the bus stays | an owner decision, not a fix: whether rule 2's 1,800 s applies past saturation |
| 12 | munich at 0.5 | line 1 on `r:654#0`, `r:663#0`, `r:144#0` | with buses on, 1,366 fewer car trips completed, 16 more gridlocked, step time 1.82 times | not traced | a 0.5 trace with `bench/day-jam.ts` before any fix |

## Not done

- Rail incidents in a day run (repair list 8 and 9); riders affected by a train incident are not measured.
- Incidents on one seed only; Boston's 95 minutes and London City's +17.1 s want seeds 2 and 3 before anything is decided on them.
- Rule 1 against a separate copy of main (today's code is main's); phase 3 (days) not repeated.
- Nothing switched on by default; no full tier, no CI change.
