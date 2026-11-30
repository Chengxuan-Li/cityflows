# One stream starves the other (TASK-434)

2026-11-30, on `task/434-starvation`. Capacity rows: seeds 1 to 5, 600 s and 1,800 s, default `SimParams`. New cases in
`bench/capacity/`: T1 and T2 (the editor's `addRamp` with its 60 m taper), R3 (ring, four saturated arms), J1 and J2 (a side
street into a jammed road). `bench/capacity/starvation.ts` lists the heads refused for over 60 s, by rule, and the conflicting
cars granted meanwhile.

![Cars passed over 20 minutes](streams.png)

([SVG](streams.svg). Seed 1; the merge panels are the same before and with the candidate.)

## Why a stream stands: one gap, worn by several refusals

The refusal that a standing car reports changes from step to step (`exit-full`, `box`, `movement`, `approach`) and is not the
cause. The cause is that **a car that stands has no claim**. Priority protects only a car that moves: the give-way rule skips an
approaching car with speed 0 (`canGrant`, and its distance is under `speed × gapS` anyway), and the ranked order of `resolve`
helps only a car that can go in that step. Cars of one stream do not conflict with each other, so once the other stream rolls
each of its cars is granted behind the last, the exit or zone is never free when the standing car asks, and after
`boxWaitS` (10 s) its own forecast of the exit is dropped while the rolling cars keep theirs.

| Case | Who stands | Refused (vehicle-seconds, seed 1, 1,200 s) | Passed meanwhile |
|---|---|---|---|
| R1@400 | circulating cars (6 heads, 183 s) | exit-full 530, box 373, movement 112, approach 52 | 471 entering cars, all lower ranked |
| M1 | motorway (6 heads, 190 s) | movement 368, approach 356, exit-full 234, box 160, merge 2 | 657 ramp cars, all lower ranked |
| M2 | ramp (4 heads, 178 s) | approach 310, movement 122, exit-full 73, box 57 | 174 motorway cars |
| M2 | motorway lane 0 (2 heads, 154 s) | merge 226 | 2 |
| G4@1000 | both, in turn (4 heads, 186 s) | left turn: approach 248, movement 98; through: approach 236, movement 135 | not counted |
| T1, T2 | nobody | | |

Merges add their own rule (`merge.ts`): a motorway car that can stop yields to a ramp, a ramp yields only to one that cannot.
So a ramp passes any standing motorway head (M1). In M2 a ramp car whose exit is the inner lane crosses lane 1, whose
cars do not yield to it, while lane 0 yields to a ramp car that cannot come. **The taper does not starve**: T1 passes 1,391 an hour
(801 main, 590 ramp), T2 2,936 (1,981 and 955; its row is invalid, downstream not free). Both are under 1,800 a lane.

## The cities (before the candidate)

One morning each, 0.15. Heads refused for over 60 s, red lights not counted:

| City | Heads | On a ring | At a give-way or stop sign, passed by 5 or more lower cars | At a merge | Elsewhere unsignalled, passed by 5 or more lower cars |
|---|---|---|---|---|---|
| Munich, choice off | 1,187 (1,127 for `exit-full` or `box`) | 0 | 0 | 71 without a signal, at 4 movements; none passed by 5 or more lower cars | 146 at 30 movements |
| Freiburg, choice off | 1,596 (1,549) | 0 | 0 | 45, all at signals | 63 at 16 movements |
| Freiburg, choice on | 0 | 0 | 0 | 0 | 0 |
| Sindelfingen, choice off | 0 (445 trips) | 0 | 0 | 0 | 0 |

Freiburg with choice off is overloaded (555 respawns); with choice on it has none. The ring starvation
occurs in no city at this demand. It is the same gap in Munich at junctions without a sign, where rank comes from the road class and turn
(n:1365, 37 heads passed by 376 cars from r:1367; n:1311, 14 heads, 282 from r:1313; n:186, n:189, n:79). 274 of Munich's
heads were passed by nobody: their exit was simply full.

## What the road rules say

- Germany, StVO (read): §8(1a) circulating cars have priority; §8(2) who must wait may go only when the priority car is not
  endangered or significantly obstructed; §11(1) do not enter a junction you would stop in, even with priority; §11(3)
  priority may be waived when traffic calls for it; §18(3) the through carriageway has priority over an
  acceleration lane; §7(4) the zipper applies where a lane ends or is blocked. On whether §18(3) still holds for
  a car that has stopped, the courts differ: OLG Celle (14 U 186/20) yes, OLG Hamm (4 RBs 117/18) tied it to movement (from a search summary).
- UK Highway Code (read): 185, priority to the right on a roundabout; 174, do not enter a box whose exit is not clear;
  134, merge in turn at low speed. Rule 259 (joining a motorway) was not read.
- US: WSDOT (read): entering drivers yield to circulating ones.

None lets a car take the gap that a car with priority waits for.

## Candidate: a head that waits keeps its claim

In `intersection.ts` only, at junctions without a signal, not in groups and not between merge movements:

1. A car does not go before a car that outranks it and was refused in this step or the last for its stream: for its cars, or for the
   exit lane both want.
2. In a jam the streams take turns: a car that stands lets in a head, waiting for the same exit, that its stream has
   already gone before. Without 2, the side street of J1 gets none (0 an hour, 4 respawns).

It touches `refuse`, `release`, `canGrant` (conflict loop, after `approach`), the grant in `resolve`, and adds `heldHead`. It does not touch
`needsStop` or `request`. No parameter.

| Case | Before | With the candidate |
|---|---|---|
| R1@0 | 1,358 | 1,358 |
| R1@200 | starved: 1,326 in, 46 circulating, 78 respawns | 1,111 in, 194 circulating, 0 (1.00 of the read value) |
| R1@400 | starved: 1,334 and 35, 78 | 840 and 396, 0 (0.84) |
| R1@600 | starved: 1,331 and 36, 78 | 598 and 569, 0 (0.66) |
| R1@800, @1000 | starved: 1,330 and 32, 83 and 85 | 580 and 580, 0 (0.65): one in turn, so 220 and 420 an hour of the circulating demand wait |
| R2, all | 1,715 to 481 | the same |
| R3 | starved: 525 an hour, 264 respawns | 2,131, the least arm 507, 0 (invalid: doubling the feed adds 7.8%) |
| G4@200, 600, 800, 1000 | starved: 1,244, 735, 587, 455; 1, 2, 4, 5 respawns | 1,237, 710, 529, 378; 0. Valid; the opposing flow rises from 972 to 989 at 1,000 |
| G4@0, 400 | 1,715, 921 | 1,715, 920 |
| G1, G2, G3 | 1,715 to 382 | within 1.6% |
| J1 (no row is valid before) | starved: 615 major, 74 minor, 45 respawns | 630 and 57, 0 |
| J2 | starved: 625 and 63, 45 | 632 and 56, 0 |
| M1, M2, T1 | 47 and 28 respawns; T1 1,391 | the same |

`tests/sim/priority-heads.test.ts` (R1@400, R3, J1, J2) fails in all four without the rule. `R1@1000` and the G4 rows also show the price: the give-way stream
falls by up to 17%.

## Merges stay as they are

Four variants were tried and left out; seed 1, 600 s window after 600 s:

| Variant | M1 (main, ramp) | M2 (main, ramp, respawns) |
|---|---|---|
| today | 0, 1,800 | 2,784, 402, 0 |
| one ramp car past a standing main head, the yield lifted for it | 234, 744 | 2,604, 462, 0 |
| the head that stood 10 s (`boxWaitS`) goes first | 558, 540 | 3,684, 60, 2 |
| as above after 20 s or more | 1,350, 576 (3 respawns) | 3,504, 132, 2 |
| the candidate's rule without its exception for merges | 0, 726 (3) | 3,624, 96, 2 |

Taking turns at a point costs 39% of M1's flow: each change starts a car from rest in an exclusive zone. A merge needs
cars that interleave while they roll, which is the taper's lane change. So the remedy to look at is a taper for imported point joins, or a
merge rule of its own, not this one. Cities show little of it: Munich 71 heads at four unsignalled movements, none passed by lower-ranked
cars in numbers.

## Limits

- No city or traffic tier and no pin change; the candidate's effect on Munich and Freiburg is not measured. Its rule acts at
  junctions without a sign, where Munich's starved heads are, so hashes and pins there will move.
- The city table is one seed and one morning each. Rings were found by shape (one-way cycles under 400 m), not from a tag.
- Every case before the candidate used `dc52024e`. The candidate's G1 to G3, T1, M1, M2, R2 and J2 rows were measured before the last
  line (a refusal must be from this step or the last); the others were repeated with it.
- Published values are those of TASK-401; R3, J1, J2 have none.
