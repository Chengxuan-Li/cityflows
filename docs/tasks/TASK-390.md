# TASK-390 — Munich full demand: stalled heads and delay under TASK-381 V2

Status: done 2026-11-29 (diagnosis only, no simulator change). Base: main `e1168505`. Follow-up the owner queued after
TASK-389; city work merges under the traffic merge rule.

## Finding (TASK-381)

TASK-381 V2 (less keep-clear reserve at unmarked crossings) went to main on the owner's acceptance. At Munich full
demand (fixed signals, choice off, seeds 1–5) it raised mean delay 1,796.3 → 1,931.1 s (+7.51%) with 0.6% more trips,
gridlocks 843 → 778, and stalled heads 12 → 21 (seed 2: 0 → 2, seed 4: 2 → 7, seed 5: 2 → 4). The light Munich runs
pass every drain check.

## Goal

Trace the stalled heads that V2 adds (seed 4 first) and the corridors that carry the added delay. Decide which rule
holds them: the reduced reserve letting vehicles stop on a crossing or inside a junction box, a head that cannot leave
because its exit is blocked by a walker queue, or something else. Fix the rule for every city if it is wrong, keeping
V2's gains (London City, Boston, Munich fixed light). If every rule checks out, report the evidence and change nothing.

## Scope

`src/sim/**`, `src/network/keep-clear.ts` and what the fix needs; tests; `docs/architecture.md` if a documented rule
changes. Out of scope: OSM edits, per-id curation, signal programs, gate floors, `bench/traffic-baseline.json`,
reverting V2.

## Gates

- A test that fails without the fix.
- Stalled heads and the full-demand table per seed (completed, mean delay, max visit, gridlocks, stalled heads) against
  main.
- Traffic merge rule against main (Munich within 3% on seeds 1–12 × 4 configurations, full demand within 2% on the mean
  of seeds 1–5, Freiburg within 5 s, drain, every showcase passes); London City and Boston landside not worse than main.
- Heathrow peak and London City airside identical.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.

If the first version fails a gate, at most one variant, with both tables.

## Result

**Diagnosis only. No simulator change.** TASK-381 V2 shifts where Munich queues stand at
full demand. Its historical increase in the 10:00 stalled-head count does not identify a new
junction-box or pedestrian deadlock. Keep V2. The full-demand delay increase is real as a
change in queue distribution and completed-trip delay, not evidence to retune a safety rule.

### Reproduction and stalled heads

All historical probes use 07:00–10:00, full demand, fixed signals and mode choice off.
The paired trees are `2d7fe75f` (pre-381) and `9cbb7f80` (V2), whose only runtime
difference is the crossing reserve. Seed 4 reproduced both TASK-381 hashes, `2143378925`
and `2295543557`. The pinned TASK-390 base `e1168505` is a separate comparison, not
the historical control. It reproduced the later main hash `240108810`, with two stalled
heads, after TASK-386 changed the marking and crossing geometry.

The probe requires no visible displacement at its minute samples for at least 300 s
and driving at 10:00 as either the lane front or a movement occupant. It does not
require the vehicle to have been the front the whole time. The gridlock timer is a
different measurement. It starts for an eligible stopped head and runs for 180 s, so a
long-stopped follower can become a census head just before 10:00 with a small timer.

In seed 4, both old-head lanes (`r:958#0`, `r:663#0`) recur with different trips.
The other five lanes are the net additions. Before V2, car 3706 was at the red on
`r:958#0` and moved at +69 s. Car 14883 stood at the same 23.504 m lot-mouth
setback on `r:663#0`, with `r:884#0` full, and moved at +67 s.
The table follows all seven V2 heads, using public vehicle IDs and the binding
obstacle from the travel pass. The follow-up advances the same engine to 10:05
without changing the demand schedule.

| V2 lane and vehicle | What held it | First change after 10:00 |
| --- | --- | --- |
| Barthstraße `r:1182#0`, 1302 | Red at `n:474`. The group route sometimes had a full exit while green. Front 160.674 m, 0.5 m before the retained approach span and 152 m beyond the unreserved `n:120` span. | Moved at +8 s. |
| Arnulfstraße `r:958#0`, 8697 | Followed 16399 until 9:59:59.9. That head's 180 s timer expired at the cutoff after red phases and group-exit refusals. Its `n:647` group exit tail on `r:663#0` had 5.00 m of actual rear clearance for a 6.50 m car-plus-gap. The same group bottleneck was present before V2. | Moved at +1 s, reached `r:663#0`. |
| `r:663#0`, 13564 | Stood at 23.504 m, 0.5 m before the lot-mouth zone, not for a walker or crossing. Once it became the front, a conflicting group path occupied by car 4609 on `r:275#0` and real storage on `r:884#0` held the chain. | Moved at +61 s. |
| Westendstraße `r:292#0`, 20077 | Red at `n:294`, or real group-exit spillback toward `r:1179#0` on green. There is no crossing span on this lane. | Requeued by the normal recovery at +118 s. |
| Elvirastraße `r:240#0`, 30603 | Followed 25930, stopping at 12.405 m for the lot-mouth reserve at 12.905 m. Its rear at 7.905 m overlapped the unreserved `n:238` span by 0.885 m but fully cleared the junction. No pedestrian hold bound it. It became the lane front about one second before 10:00. | Moved at +1 s. |
| Westendstraße `r:179#0`, 35693 | Stood 0.5 m short of the retained `n:178` approach crossing. The tail of `r:181#0` left only 0.053 m at its entrance. A follower covered the unreserved span on `r:181` with its rear on the lane, not in the box. The chain reached the retained tight exit at `n:180` into Schrenkstraße. | Removed by normal recovery at +14 s after exhausting respawns. |
| Schrenkstraße `r:762#0`, 36346 | Red at `n:197`, with exit-full refusals on green. Its front at 120.834 m was clear of both the retained tight `n:180` crossing and the approach at `n:197`. | Requeued by normal recovery at +36 s. |

That is four moving, two requeued and one failed by the recovery rule. No seed 4 V2
census head was still in its 10:00 stand at 10:05. A refusal labelled `box` in these
traces is an admission decision, not a vehicle physically waiting inside the box.

The other seeds with net additions did not show a new persistent lock. In seed 2 (0 → 2),
`r:958#0` car 4673 inherited the queue when 20190's timer reached 180 s at the
cutoff and moved at +1 s. `r:402#1` car 20572 waited for red at `n:403` or real
exit storage on green, then requeued at +16 s.
In seed 5 (2 → 4), car 7488 stood 0.5 m before the `r:482#0` lot mouth, with
the `r:254#0` exit full (+118 s, requeued). Car 16952 stood at the same
`r:663#0` lot-mouth setback as seed 4, with the `r:884#0` group exit full
(+36 s, requeued). Car 31858 on `r:666#0` waited for the signal at `n:650`
(+40 s, moved). Car 34118 on `r:327#1` waited for red at `n:328` or
a full exit when green (+60 s, requeued). None of the seed 5 heads stood
on an unmarked band or a movement at the cutoff.

Seeds 1 and 3 had no net additions but did replace which vehicles were counted. In
seed 1 the V2 cases were the same Arnulfstraße group and lot-mouth queues (`r:958#0`,
`r:663#0`), red or exit storage on `r:1182#0` and `r:978#0`, and a follower of
a red-held head on `r:981#2`. The `r:978#0` trace also shows an earlier rail hold.
In seed 3, the three V2 heads (`r:964#1`, `r:964#2`, `r:327#1`) were at reds
at the cutoff and requeued within 118 s. The ten historical replays matched all ten
archived state hashes. All 21 V2 census heads were on lanes, none had a walker hold
at the cutoff, and all moved, requeued or reached the retry limit within 162 s.

On pinned main, the two seed 4 heads were also on lanes and neither had a walker hold.
Arnulfstraße `r:958#0` car 5560 inherited the queue when 1421 reached the same recovery
limit on the last tick (+1 s, moved). Trappentreustraße `r:482#0` car 12528 stood
at 44.682 m, 0.5 m short of a lot mouth, with only 1.17 m of actual rear clearance on
`r:254#0` (+123 s, requeued). The nearby stopped cars on the other `r:482` movement
in the two-second sample were not the trips in the exact 10:00 census.

### Where the delay went

A 2 s sample counts lost time against desired speed while a binding obstacle affects
travel, then follows the vehicle, exit tail or occupying movement that caused it.
This includes unfinished trips. Crossing exposure can be counted at multiple crossings
in the same chain and is not an additive decomposition of completed-trip delay.

| Seed 4 local road | Before → V2 sampled loss (vehicle-s) | Binding chain |
| --- | ---: | --- |
| `r:772` to `n:771` | 124 → 98,078 | Following dominated. The largest chain, 4 → 62,472 vehicle-s, reached the lot-mouth keep-clear stop on `r:1198`. |
| Landsberger Straße `r:1358` and `r:1366` | 214,757 → 388,418 | Queues reached `r:1366`'s keep-clear stop and `r:961`'s signal at `n:362`. These are the increased links, not the net for the entire street. |
| `r:925` toward Donnersbergerbrücke | 901,431 → 986,001 | Through queues and mandatory lane changes on `r:1258`, plus following spillback via `r:706` and `r:313`. |
| Erika-Mann-Straße `r:1047` | 19,511 → 86,872 | Mostly following the queue into `r:1048`, and the local keep-clear stop. |
| Arnulfstraße `r:950` | 148,666 → 216,938 | Most chains ended at its stop line at `n:417`, especially red and heads waiting to request. |
| `r:840` and `r:1253` toward Philipp-Loewenfeld-Straße | 53,880 → 178,783 | They feed the same `r:343` queue. That chain has considerably more keep-clear loss and some direct walker loss. |

The clearest unreserved exit witnesses were Ligsalzstraße `n:76`/`r:759#0`
(+221,375 chain vehicle-s), Tulbeckstraße `n:79`/`r:83#0` (+200,602), and
Richelstraße `n:154`/`r:156#0` (+193,487). All of the slow blockers counted at
those exit spans had their rears on the lane, not a movement. Across the city,
sampled following rose by 1,008,940 vehicle-s and direct walker holds rose by
15,260 vehicle-s. Mean unmarked walker wait rose from 9.1 to 19.8 s. That is a
real cost of using the new storage, but pedestrian holds were not the leading source
of added vehicle delay. Seed 4 finished 216 fewer trips. Its finished-trip mean rose
by 79.9 s while the sum for that smaller cohort fell by about 142,000 s. Neither
finished-trip number measures how much waiting the vehicles still in the queues had
accumulated.

### Historical full-demand comparison

Fixed signals, choice off. Cells give completed / mean delay (s) / citywide worst visit
(s) / gridlocks / stalled heads. The worst visit is the largest wait added during one
road visit, not accumulated over the entire trip.

| Seed | Pre-381 | TASK-381 V2 |
| ---: | --- | --- |
| 1 | 3,178 / 1,725.0 / 10,500.1 / 173 / 5 | 3,265 / 1,763.9 / 10,489.1 / 166 / 5 |
| 2 | 3,032 / 1,842.9 / 9,636.7 / 182 / 0 | 3,200 / 2,021.1 / 10,200.2 / 160 / 2 |
| 3 | 3,445 / 1,787.6 / 10,501.2 / 170 / 3 | 3,147 / 1,968.1 / 10,452.5 / 164 / 3 |
| 4 | 3,350 / 1,816.3 / 10,615.8 / 155 / 2 | 3,134 / 1,896.2 / 10,232.6 / 136 / 7 |
| 5 | 3,107 / 1,809.7 / 10,368.0 / 163 / 2 | 3,468 / 2,006.3 / 10,215.6 / 152 / 4 |

Mean delay rose from 1,796.3 to 1,931.1 s (+7.51%). Gridlocks fell from 843 to
778. The 10:00 stalled-head count rose from 12 to 21.

### Traffic merge rule against pinned main

The branch and `e1168505` have identical simulator, benchmark, fixtures and test inputs.
The no-change comparison uses TASK-388's measured matrix at `25554d75`, verified identical
to `e1168505` for those inputs. The ten full-demand hashes also match TASK-386's
citywide visit probes. This task replayed current seed 4, London City, Freiburg, Boston,
the two airside runs and the required tiers. The full 58-run matrix was not repeated
on the unchanged tree.

Full demand, seeds 1–5, choice off. Same cell order as above. These are both the
main and the result values. Mean fixed delay is 1,937.76 s and actuated is 1,827.99 s.
Both are unchanged (0.00%, limit +2%). Full-demand stalls and visit maxima are record
figures. The drain gate is the light-demand one.

| Seed | Fixed | Actuated |
| ---: | --- | --- |
| 1 | 3,356 / 1,824.3 / 9,746.8 / 146 / 6 | 3,679 / 1,778.8 / 9,539.7 / 168 / 3 |
| 2 | 3,161 / 1,902.9 / 10,186.3 / 152 / 1 | 3,885 / 1,708.3 / 10,227.6 / 142 / 3 |
| 3 | 3,119 / 2,033.7 / 10,422.7 / 159 / 4 | 3,380 / 1,956.3 / 10,046.7 / 167 / 1 |
| 4 | 3,021 / 1,931.0 / 10,562.1 / 158 / 2 | 3,413 / 1,879.0 / 10,375.9 / 161 / 1 |
| 5 | 3,187 / 1,996.9 / 10,023.3 / 184 / 5 | 3,558 / 1,817.6 / 10,322.6 / 163 / 2 |

Munich at 0.15, seeds 1–12. Every configuration is unchanged (0.00%, limit +3%).
All 48 runs satisfy TASK-154. No sustained ring, no inner-link wait over box-wait at
10:00, no stalled head, and all watched visits below 900 s.

| Munich 0.15 | Mean delay (s) | Completed | Gridlocked | Drain | Max loop visit (s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Actuated, choice off | 640.72 | 63,749 | 1 | 12/12 | 340.0 |
| Actuated, choice on | 85.60 | 30,622 | 0 | 12/12 | 251.8 |
| Fixed, choice off | 824.98 | 63,643 | 8 | 12/12 | 270.1 |
| Fixed, choice on | 124.48 | 30,348 | 0 | 12/12 | 150.3 |

Mean delay (s) by seed and choice setting, main and result.

| Seed | Actuated off | Actuated on | Fixed off | Fixed on |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 643.90 | 92.36 | 837.04 | 126.66 |
| 2 | 601.18 | 78.27 | 813.18 | 117.84 |
| 3 | 720.72 | 78.87 | 807.58 | 128.24 |
| 4 | 595.32 | 81.53 | 820.86 | 117.19 |
| 5 | 651.26 | 79.44 | 824.36 | 130.74 |
| 6 | 703.65 | 89.17 | 863.91 | 118.97 |
| 7 | 582.29 | 79.27 | 782.68 | 120.78 |
| 8 | 664.76 | 89.12 | 788.33 | 131.04 |
| 9 | 625.48 | 93.95 | 963.19 | 132.95 |
| 10 | 629.43 | 81.79 | 844.65 | 127.96 |
| 11 | 609.53 | 84.89 | 764.63 | 113.48 |
| 12 | 661.07 | 98.58 | 789.30 | 127.93 |

### Showcases and airside

Showcase cells give completed / mean delay (s) / worst visit (s) / gridlocks.
Freiburg is unchanged at 59.22 s (band 5 s). London City and Boston landside are
unchanged. Boston is a road-only comparison, not a showcase gate.

| City | Main = result | Gate |
| --- | --- | --- |
| Freiburg | 1,530 / 59.2 / 143.7 / 0 | Pass |
| Munich Donnersbergerbrücke | 2,574 / 92.4 / 277.0 / 0 | Pass |
| Sindelfingen A81 | 444 / 17.1 / 90.3 / 0 | Pass |
| Philadelphia Center City | 4,685 / 155.6 / 566.7 / 0 | Pass |
| Lübeck Altstadt | 2,486 / 125.2 / 85.9 / 0 | Pass |
| York | 1,804 / 85.6 / 140.3 / 0 | Pass |
| London City Airport | 1,998 / 162.2 / 827.0 / 0 | Pass |
| Heathrow | 4,036 / 217.9 / 674.4 / 0 | Pass |
| Zurich Airport | 4,204 / 122.8 / 219.8 / 0 | Pass |
| Boston Logan landside | 5,320 / 1,758.5 / 3,834.5 / 47 | Record only |

Both seed 1 airside runs used `bench/airside-delay.ts --checks`. Heathrow used
`--from 6 --to 8` with the default drain and London City ran the full day.
The complete reports match main after excluding only wall time.

| Run | Completed | Go-arounds | Overlaps | Real runway conflicts | Gridlock |
| --- | ---: | ---: | ---: | ---: | --- |
| Heathrow peak | 155 | 4 | 0 | 0 | None |
| London City | 150 | 0 | 0 | 0 | None |

### Verification and disposition

| Command | Final lines |
| --- | --- |
| `npm run check` | `Test Files 311 passed \| 1 skipped (312)` · `Tests 2266 passed \| 2 skipped (2268)` · `✓ built in 1.58s` |
| `npm run test:city` | `Test Files 77 passed (77)` · `Tests 298 passed \| 1 skipped (299)` · `Duration 1862.25s (tests 99%, import 1%)` |
| `npm run test:traffic:light` | `Test Files 2 passed (2)` · `Tests 5 passed \| 1 expected fail (6)` · `Duration 192.09s (tests 99%)` |
| `npm run test:e2e:light` | `63 passed (3.9m)` on port 5393 |

**Pass, diagnosis only.** No rule violation was demonstrated in the stalls that V2 adds,
so no simulator patch, regression-test change, or variant was made. The full-demand
queues and historical V2 delay increase remain on the record. The scratch runners and
logs are in `D:/cityflows-wt/330-pilot/R/t390`, including the two-second corridor
samples and the last-tick head traces. No OSM, fixtures, signal programs, gate floors,
traffic baseline or dependencies changed.
