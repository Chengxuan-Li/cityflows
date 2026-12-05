# Munich at 0.5, buses on: 1,366 fewer car trips (TASK-491, repair list 12)

2026-12-03, main `036b43b1`, Node 24, Munich, demand 0.5, 07:00 to 10:00, mode choice on. Diagnosis only: no `src/` change. Run outputs are in
`D:/cityflows-wt/491-runs/` (outside the repository). Synthetic traffic, lines and timetable, not observed.

Question (`docs/findings/2026-12-02-transit-incidents/README.md`, phase 5 and repair item 12): with buses on, 1,366 fewer car trips completed,
16 more gridlocked, 1.82 times the step time; line 1 stands 400 to 1,435 s on `r:654#0`, `r:663#0`, `r:144#0`. Not traced.

## Answer

**Not a bus rule. Munich at 0.5 is saturated, and where its jam ends up depends on tiny differences. The same loss comes from changing one
parameter by 0.008 % with no bus at all.** The buses stand in the jam (they are two squares among 860 standing cars); they do not make it.
What the buses do add is small, and the step time follows the jam.

| Run (seed 1 unless said) | Completed | Open at 10:00 | Gridlocked | Respawns | Step wall (s, 3 h) |
| --- | ---: | ---: | ---: | ---: | ---: |
| buses off (the 12-02 run, reproduced: hash `3053931961`) | 6,580 | 524 | 7 | 985 | 247 |
| buses on (reproduced: hash `3033917669`) | 5,214 | 1,780 | 23 | 1,598 | 380 |
| **off, `idm.headwayS` 1.2001 instead of 1.2** | **5,237** | 1,836 | 15 | 1,625 | 341 |
| off, `idm.headwayS` 1.1999 | 6,070 | 1,000 | 8 | 1,338 | 280 |
| on, bus 4.5 m long instead of 12 m | 4,706 | 2,270 | 26 | 1,973 | 357 |
| seed 2, off, on | 6,423, 6,284 | 664, 753 | 7, 9 | 976, 1,059 | 217, 290 |
| seed 3, off, on | 6,344, 6,314 | 903, 900 | 7, 11 | 1,246, 1,236 | 293, 325 |

- The reproduction is exact (both state hashes equal the 12-02 table's), so the numbers of item 12 are right; what they mean is the question.
- A change of 0.008 % in one car-following constant moves "buses off" from 6,580 to 5,237 completed (hour by hour 2,238 / 4,110 / 5,237 against the
  buses-on run's 2,245 / 4,078 / 5,214: the same curve), and the opposite 0.008 % gives 6,070. The spread of "off" in seed 1 alone, 5,237 to
  6,580, contains the "on" result. The 6,580 of the 12-02 off run is the good end of it.
- A shorter bus (4.5 m, which would remove any "a bus needs more room than a car" starvation) is not better: 4,706. So the length of the bus is not what costs.
- The effect of buses over seeds 2 and 3, where "off" is in the middle of its spread: 139 (2.2 %) and 30 (0.5 %) fewer completed, 2 and 4 more
  gridlocked, 1.34 and 1.11 times the step time. That is the size of what a bus can be said to do here, the seed-1 pair over-reads it
  by a factor of ten to forty-five.
- Mean delay over completed trips fell with buses on (1,487 to 1,302 s) for the reason already given in the findings: the slow trips are not completed. It is noise too.

## The chain, as far as it goes

`bench/day-jam.ts` now takes `--buses on` and writes every bus each minute (lane, position, standing time, place in the lane's queue);
`bench/day-jam-map.ts` draws them. Traces: `jam-off.jsonl`, `jam-on.jsonl` in the runs directory.

1. **Both runs jam the same way.** Standing cars (30 s or more) are 160 / 215 at 07:30 (off / on), 313 / 485 at 08:00, 747 / 800 at 08:20, 846 / 915 at 08:40, 645 / 1,024 at 09:00; they are spread over the whole network, and the roads with most of them change from minute to minute
   (`r:964`, `r:89` and `r:1358` lead in both runs; the buses' roads do not).
2. **The runs part in the middle hour, without a place.** At 07:30 the off and on runs are 2 % apart in completed trips (1,027 / 1,006); at 08:00 7.5 % (2,427 / 2,245); the part of the network that
   respawns its heads of jam (180 s rule) differs: by 08:40 on has 1.25 times the respawns (547 / 437) and by 10:00 1.6 times (1,598 / 985). Which queue spills back into which junction is
   a matter of order; nothing in the trace points to one place. A bus is, from the first minute, one of ~100 slow cars: 12 m long, 0.6 of a car's acceleration, 20 to 60 s stops in the lane.
3. **Buses stand 400 to 1,435 s because they stand in the jam.** The 11 long stands of 43722 and 43723 (`stands` of the run's transit table) start with a bus at the head of a lane (or of a short one-lane
   road, `r:144#0`, 5 m long, bus stop `Donnersbergerstraße`, exit `r:141#0` at `n:139`), refused for `exit-full` or `box` (the signal group `n:649` with exit `r:651#0`, `r:660#0`, `r:663#0`; `n:139`).
   The cars that get through take the room one 4.5 m car at a time while the bus needs 14 m (12 + minimum gap); a car of the same movement would also have waited, but a car
   there is respawned after 180 s and a bus is spared (`buses.spare`, TASK-452), so the bus stands on and what is behind it stands too. In the trace 5 to 73 cars at a time wait, directly or through others, on a bus (walking the jam's `by` links from each bus; 1 to 6 % of the standing cars
   in a minute). With a 4.5 m bus it happens too (longest stand 549 s), so it is the spare and the jam, not the length.
4. **Step time follows the jam.** Wall seconds per 1,000 vehicle-minutes on the road are 1.2 to 1.4 off and 1.3 to 1.8 on (day-jam's own looks included in both); the off run empties from
   09:00 (323 driving at 10:00) while on keeps 1,321 on the road to the end, so the third hour costs 1.9 times as much (73 against 135 s a simulated hour). The 1.82 of the findings is 1.54 on this machine's load now (380 / 247 s); the bad-mode "off" run
   takes 341 s against the on run's 380 (1.11 times). Per vehicle, the extra cost is the stood queue (the box and exit-full checks of every head each step, `behindBus` for each standing head while a bus dwells); no profile was needed to find a single hot spot because there is none.

![Buses on, 08:25](on-0825.png)

Every standing car of the buses-on run at 08:25 (2,065 driving, 864 standing; the red circles are the heads of lanes that wait for no standing car). The two buses (blue squares,
`Arnulfstraße` at the top, 43723 stood 3 minutes) are two of 864. The jam is the whole network's, the Donnersbergerbrücke trunk, Landsberger Straße and the streets in the
south-east. The same minute with buses off:

![Buses off, 08:25](off-0825.png)

## Realistic effect or defect

- The saturation itself is not a bus matter: at 0.5 the roads of Munich (like Freiburg's and Lübeck's, phase 5) are past capacity and the outcome is chaotic (see the table). It
  was already so without buses, and it is why single-seed gates are noisy at this demand.
- A bus waiting in a queue for room at a junction, for 10 to 25 minutes in a jam that holds the cars around it as long, is **realistic** (a real 12 m bus in a gridlocked junction does not leave either).
- That the bus is **never taken off the road** while a car in its place is respawned after 180 s is a modelling choice (TASK-452: "no bus respawns"), whose side effect, a bus that holds its lane's queue for the length of
  the jam, is a **mild defect** only in a saturated network: it costs 0.5 to 2 % of the completed trips over seeds 2 and 3 and adds a few standing cars; not the 21 % of seed 1.
- A bus that needs 14 m of exit while cars take 6.5 m at a time (the bus exit-room order of TASK-470 covers nodes without a group; the group at `n:649`, whose exit is a chain, is excluded in the code) is realistic as a wait,
  a defect only if the exemption makes a bus wait longer than the car queue would let it (not measured: with a 4.5 m bus the stands are as long).

## Package suggestion

**No fix for item 12.** Close it as "real effect of a bus in saturated traffic, small (0.5 to 2 %), plus a seed-1 outlier": the 1,366 was the difference between a good and a bad outcome of a chaotic
saturated network, which any change reproduces. For gating, the reading is the one the findings already adopted for full demand (the mean of seeds 1 to 5), and 0.5 on Munich/Freiburg/Lübeck wants its own bar, e.g. the mean of
five seeds with and without buses (the repair list's package for item 11 is the same question).

If the owner wants the bus's side effect gone anyway, one small package: let the 180 s rule act on the cars behind a bus that has stood in a queue (not at a stop) as it does behind a car, or take the bus out
of the road after a long jam and start its next run (a rule, not a fix of this item; measure over seeds 1 to 5 before adopting). Not recommended before the multi-seed reading above shows an effect larger than 2 %.

## How this was run

```
npm run day-run -- D:/cityflows-wt/491-runs/demand --city munich --scale 0.5 --seed 1 --from 7 --to 10 --transit off,on --jobs 2
npm run day-run -- D:/cityflows-wt/491-runs/seeds  --city munich --scale 0.5 --seed 2-3 --from 7 --to 10 --transit off,on --jobs 1
node --experimental-strip-types --import ./bench/register.ts bench/day-jam.ts <out.jsonl> --city munich --scale 0.5 --seed 1 --until 10 --buses off|on
node --experimental-strip-types --import ./bench/register.ts bench/day-jam-map.ts <jam-on.jsonl> <out> --at 08:25 --title <text>
```

The two perturbations and the 4.5 m bus ran in a throwaway worktree with a three-line environment switch in `bench/import-probe.ts` (`HEADWAY`, `BUS_LEN` into `scenario.simParams`);
that switch is not in the repository. No `src/` change. Wall time of the work: about 1 h 30 min, 11 runs of 4 to 7 minutes with at most two at once.
