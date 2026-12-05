# TASK-490 — A long-waiting head is let in (bus junctions, repair list 1 to 5)

Status: built 2026-12-03 (Claude subagent); the setting merged off (PR 93). **Owner 2026-12-03 ("Yes, turn it on"): on by
default**, also in a saved scenario that names no option; pin round on `task/490-default-on` (below). Source: the repair list of
`docs/findings/2026-12-02-transit-incidents/README.md`, items 1 to 5, and "Unfit cities" of
`docs/findings/2026-12-01-transit-days/README.md`. Prior work: TASK-445 (a waiting head keeps its claim), TASK-433/434, TASK-443,
TASK-470. Findings and pictures: `docs/findings/2026-12-03-bus-junctions/README.md`.

## Traces (main `036b43b1`, transit mornings 07:00 to 10:00, 0.15, buses on)

Every hash of the traces equals the day runner's run of main. `bench/day-jam.ts` (now with `--from` and `--transit on`) gives, each
minute, what every vehicle that has stood 30 s was last refused for.

| # | Where | What the trace says | The rule that holds the bus |
| ---: | --- | --- | --- |
| 5 | Boston `r:3529#0` into n:616 (seed 1, 581 s) | `ln:24931/0` turns right (rank 42) into `r:2819#0`, refused `exit-full` 568 times a minute; `r:617#0`'s through cars (rank 52) go into the same lane | room on the exit: each car length of room that opens is taken by the higher rank, which is resolved first |
| 5 | Boston `r:487#0` into n:486 (seed 2, 391 s) | `ln:24928/1` turns right (rank 42) into `r:1912#1`, refused `exit-full` 600 times a minute; `r:4028#0`'s through cars (52) share the lane | the same; `r:1912#1` is the queue of item 2, so this is item 2 spilling back |
| 1 | London City n:145, `r:181#0` (seed 3, 1,911 s) | `ln:10624/1` (rank 31, right turn) stands 9.2 m short of its line before the crossing, refused `exit-full` about 600 times a minute for the whole stand (a few `box`); `r:148#0`'s through cars (32) go into the same lane `r:843#0` | room on the exit, as 5. Not the gap in the through street the 12-01 reading named: the through street fills the bus's exit lane |
| 2 | Boston n:541, `r:1912#1` (seed 3, 1,105 s; seeds 1 and 2, 334 to 504 s) | `r:1912#1>r:1847#1` is a merge (rank 51) with `r:542#0>r:1847#1` (51, from the right); the bus stands 11 m past its moved line (TASK-471), refused `exit-full` about 550 times a minute and `movement` or `box` the rest | room on the exit lane both merges want; the other merge, to the right, is first in the order and takes it |
| 4 | Boston n:518, `r:517#0` (stop sign, rank 2; seeds 1 and 3, 441 to 671 s) | `exit-full` and `box` (`r:521#0`), a few `stop`; `r:3419#0` and `r:3422#0` (52, 51) turn into `r:521#0`, which is the queue to n:520 and n:524 (the bus stands there next, `exit-full`) | room on the exit, behind a queue that reaches back from n:524 |
| 3 | Boston `r:1815#0` (Mass Pike, seeds 1 and 3, 742 and 556 s) | `ln:24928` stands at the end of lane #0, `wrongLane`: it needs lane #1 for the diverge into `r:4217#0`. Lane #1 is a standing queue: `r:4217#0` takes a car about once a minute (its head stands at 2.6 m). The bus needs about 16 m clear beside it and the leader off the lane | the lane change (TASK-076's cooperative yield): the change is given up after `missedTurnAfterS` (30 s) and, with no fallback for the line, asked again from zero, so the driver who yielded is released every 30 s and closes the gap the queue had opened ahead of it |

Four of the five are one thing: **a head waits for room on its exit lane, and a stream that ranks higher (or is first in the order)
takes every car length of room as it opens.** None is held by a gap in crossing traffic. The rank (TASK-470's "rank, not touched") is
the order in which room is shared, not the right of way over a crossing stream.

## The rule (setting `driver.letWaitingHeadIn`, on by default since 2026-12-03)

**A. A long-waiting head is let in** (`src/sim/intersection.ts`). At a junction without a signal and outside junction groups, a
driver about to be granted a movement is refused (`let-in`) when the head of a conflicting movement

- has stood at its line for 60 s, and longer than this driver has (ties by id),
- was refused in this resolve or the last, either for the traffic of another movement (`movement`, `approach`, `gap`, `merge`)
  or for room on its exit (`exit-full`, `box`), and in the second case wants the same exit lane as this driver,
- and is not granted,

and this driver can still stop before its line at `bMps2` (or stands). Any vehicle, bus or car. Merges take part.

*Why.* Drivers in a slow or standing stream let in someone who has waited a long time; through traffic leaves courtesy gaps; in a
queue into one lane drivers take turns. Drivers who cannot stop comfortably go on, as they would. Who waits longer goes first, so two
heads cannot wait for each other. The minute is a driver's patience, not a tuned value; nothing was tuned.

**B. A lane changer that has no other way keeps asking** (`src/sim/lane-change.ts`, `engine.ts`). A vehicle that gives a mandatory
change up after `missedTurnAfterS` and finds no fallback (a bus on its line, a car without another legal movement) keeps its hold
time at `cooperativeYieldS`, so a yielder is picked again at once.

*Why.* A driver who has stopped to let a vehicle into the lane keeps the gap until it has changed; the simulation forgot the request
every 30 s and the gap closed.

Not in the state hash (like TASK-445): what the rule remembers is the resolve of a car's last refusal and its kind. A live edit
resets it with the junctions.

## Scope

In: `src/sim/intersection.ts`, `src/sim/lane-change.ts`, `src/sim/engine.ts` (B's call), `src/schema/sim.ts`, `src/schema/demand.schema.ts`,
`src/sim/params.ts` (the setting), `bench/day-jam.ts` (`--from`, `--transit`, `--driver`), `bench/day-run.ts` and
`bench/import-probe.ts` (`--driver`), tests. Out: per-id curation, OSM edits, signals, junction groups, the airside lead's files
(`src/sim/aircraft*`, `flight-operations*`, `ground-vehicles*`, `src/importers/osm/airport.ts`, `src/network/airside*`).

## Gates

Transit mornings, 07:00 to 10:00, 0.15, buses on: London City and Boston seeds 1 to 3, the other eight cities seed 1. Tables in the
findings.

- **Off equals main**: the state hash at every hour of all 14 runs is main's (main run from its own worktree).
- **On, rule 2 passes in all 14 runs** (main fails once: London City seed 3, 1,911 s); rules 2 and 3 pass otherwise as on main.
  Longest bus stand London City 84, 92, 257 s (main 346, 183, 1,911); Boston 610, 269, 849 s (main 742, 391, 1,105); blocked runs
  London City 5 to 0, Boston 17 to 0.
- **Per item**: 1, 2 and 5 fixed (no stand of 300 s); 3 and 4 not fixed, parked (below); one new stand, Boston `r:2603#0` 610 s
  (seed 1), with a bus waiting 1,212 s to leave its kerb stop there (rule 2's bar is 1,800 s).
- **Cars** (reported): respawns London City 14, 18, 91 to 0, 0, 115; Boston 201, 136, 157 to 129, 55, 61; mean delay London City
  149, 192, 387 to 123, 180, 661 s; Boston 594, 436, 441 to 733, 419, 472 s; gridlocked trips 0 everywhere but London City seed 3 (2,
  within the limit of 3). Freiburg, Lübeck, York, Heathrow and Sindelfingen keep main's hash with it on (the rule never acts);
  Munich, Philadelphia and Zurich move (respawns 5, 8, 9 to 1, 15, 2).

**Parked.** Item 4 (n:518): the main road's drivers arrive at 13.9 m/s and cannot stop when the room on `r:521#0` opens, so A does
not act; the room is the queue back from n:524. Item 3 (`r:1815#0`): B alone changes nothing (seed 3 has main's hash), A alone makes
the stand longer (1,436 and 907 s, 5 blocked runs each), A and B together give 490 and 849 s with no blocked run; the bus waits for
`r:4217#0`'s room, which the lane change only passes on. Neither was given a second variant.

**Recommendation: on by default**, A and B together: drivers let in someone who has waited long, take turns into a full lane and
keep a gap they have opened. It needs the lead's pin round (Munich, Philadelphia, Zurich, London City, Boston move).

**Airside.** A acts on landside roads next to the airports (Boston, London City, Zurich move; Heathrow does not); no airside file is
touched and ground vehicles ask no junction for a grant. The airside references were not re-run.

## Tests

- `tests/sim/T490-let-in.test.ts`: J1 (give way) and J2 (no sign), a side street into a jammed road: off respawns its heads; on, no
  respawn, no overlap, the side street flows more, the main road still more, and a repeat has the same hash.
- `tests/sim/T443-driver-options.test.ts`: the defaults (off).
- Off: every existing pin (unit, city, traffic light tiers) holds; `priority-heads` pins J1, J2, R1@400, R3 off.
