# TASK-470 — The three things that stop a bus (after TASK-452 phase 4)

Status: built 2026-12-01 (Claude subagent), for the lead's review. The blockers of `docs/findings/2026-12-01-bus-cities/README.md`: 1 and 2 are
fixed, of 3 the half that is the bus's length; the other half is TASK-445's subject. Runs: `bench/bus-day.ts`, 06:00 to 10:00, 0.15, seeds 1 to 3, at `ec4cbafb`
and with the three fixes on it, so before TASK-460, the yield to a leaving bus and main's 32 new lines. Synthetic throughout.

**Off is unchanged.** Hash at each hour equal to `ec4cbafb`: fix 1 in the 21 mornings of the seven fast cities and, with the wider 2 below, Heathrow (three seeds) and Zurich
(seed 1); fixes 1 and 2 in Boston and London City (three seeds); all three in seed 1 of those two. Fixes 2 and 3 act only for a vehicle
of class `bus`, which demand does not make. No pin of T443 moves.

## 1. `entryChain`, `src/sim/intersection.ts`

A group chain whose exit road is shorter than the body is lengthened by the first continuation to the next road; the exit itself is
checked against the route (`usableExit`), the lengthening was not. Now: the route's own movement, else one the route can go on
from, else the first, as before. It can act on 7 lanes of Freiburg, York, Heathrow (two of its three for cars too) and Zurich, and is a
defect of trucks as well: T68 "a short exit is lengthened into the lane the route goes on from" drives one and fails without it.

**Heathrow's 782 respawns are all this blocker's.** With it alone, 06:00 to 07:00: 30 of 30 runs, no respawn, no spared jam.

## 2. Walkers behind a standing bus, `src/sim/walkers.ts`

At Boston n:451 a bus stands over the zebra at the mouth of r:456 and waits for the rear of a second bus. That one leaves the junction by r:455 and
stops, its rear in the junction, for the walkers the first keeps from stepping out. Now a driver on a movement, or with the rear still on it, does not wait on
the movement's exit for walkers whose way a standing bus covers. Walkers hold every other driver as before. `zebra-cover.test.ts` (a car and a truck leaving) fails without it.

Not for every body: with a car or truck in the bus's place the rule is as right (`8f990e11`, local branch `task/470-walkers-all`, the same test with
a car), but it moves Boston, London City, Philadelphia and York seed 1 off, the town's two T443 pins, and Boston's day gate fails by 20 s (a visit of 1,820 s at
r:750; limit 1,800). A still wider rule, such walkers hold nobody (`1f8b2288`), let eleven walkers of one Boston morning wait over 300 s at zebras.

## 3. Room at a full exit, `blockedExit` and `resolve`, `src/sim/intersection.ts`

- **Length: fixed for buses.** A full exit frees a car's length at a time; cars that come after the bus in the junction's own order took each one. At n:451 (rank 32) 169 cars of rank 31
  passed a bus in 768 s; n:174 and n:258 (72 against 2) and n:541 (equal) are the same. Now a standing bus refused for room keeps that exit from shorter
  bodies behind it in the order. `exit-room.test.ts`: a car in its place goes at once, a bus was respawned twice. For trucks too it is `1bcb48ba`
  (local `task/470-exit-room`); it moves the car mornings of London City, Munich, Lübeck and Philadelphia, so it waits for the lead.
- **Rank: not touched.** At n:145 the bus turns (rank 31) into a street its through cars (32) keep full; at n:518 it stands at a stop sign (2 against 52); at
  n:541 the others come from the right. Whoever goes first takes every gap, so a car starves there too, until it is respawned. That is TASK-445's option (off,
  owner). On, London City makes 60 of 60 runs on each seed, longest stand 144, 156 and 390 s against 528, 359 and 1,467, and no jam is spared on seeds 1 and 2 (2 on
  seed 3). Car delay with the service on, branch point then with the option: 403, 175, 243; 223, 247, 394 s. Measured with the wider rule of 2 (`1f8b2288`) in London City only.

## Service on (seeds 1, 2, 3)

| City | Runs done | Spared jams | Respawns | Completed cars | Mean car delay (s) | Longest bus stand (s) | Bus stands of 300 s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Heathrow, before | 142, 142, 142 of 176 | 254, 252, 162 | 777, 823, 747 | 3470, 3438, 3532 | 172, 177, 182 | 14,342, 14,343, 14,343 | 5, 5, 5 |
| Heathrow, after | 176, 176, 176 | 0, 0, 0 | 2, 4, 9 | 4145, 4147, 4173 | 135, 142, 143 | under 100, under 100, 174 | 0, 0, 0 |
| Boston, before | 75, 132, 132 of 132 | 136, 10, 14 | 267, 115, 127 | 4270, 4295, 4299 | 561, 370, 424 | 6,911, 611, 551 | 14, 7, 6 |
| Boston, after | 127, 132, 132 | 16, 4, 5 | 186, 110, 125 | 4315, 4300, 4299 | 582, 387, 419 | 996, 473, 664 | 5, 2, 3 |
| London City, before | 60, 60, 55 of 60 | 7, 2, 12 | 98, 12, 33 | 1911, 1929, 1889 | 403, 175, 243 | 528, 359, 1,467 | 2, 1, 1 |
| London City, after | 56, 60, 51 | 15, 1, 13 | 102, 13, 45 | 1911, 1929, 1890 | 408, 173, 275 | 1,755, 187, 1,516 | 2, 0, 2 |

Boston after: 5 runs `blocked` at r:1815 (the findings' point 4, a lane change beside a full lane). **London City is not better:** what
is left there is n:145 (r:181), the rank; 13 runs lost against 5. It is near gridlock and every change reorders it. The stop at n:145 is the case for
TASK-445's option.

## Stands of 300 to 611 s

Boston r:517, r:515, r:521, r:523: n:518 and its queue (rank). r:1912: n:541 (length and the right of way to the right); a van waits there as well. London City r:2410: n:258, the length;
r:6 and r:2259: n:174, the length. Not traced: Boston r:487, r:1815.

## Not verified

The merged code with the service on (TASK-460, the yield to a bus and the new lines are in it); the other seven cities on; off with fixes 2 and 3 in the eight other cities
(by construction only); full demand; e2e; the gate tool.
