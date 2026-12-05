# Bus junctions: a long-waiting head is let in (TASK-490)

2026-12-03, branch `task/490-bus-junctions` from main `036b43b1`, Node 24.21.0. Transit mornings as TASK-458's: `npm run day-run`,
07:00 to 10:00, demand 0.15, mode choice on, buses on (`--transit on`), timetable trains. Synthetic traffic, lines, timetable and
riders throughout, not observed. Run outputs are in `D:/cityflows-wt/490-runs/` (outside the repository): `main` (main's own
worktree), `off` and `on` (this branch, the setting off and on), `exp-A` and `exp-B` (one half of the setting each), the
`jam-*.jsonl` traces. At most three processes at once.

```
npm run day-run -- <dir> --city london-city-airport,boston-logan --seed 1-3 --from 7 --to 10 --transit on [--driver letWaitingHeadIn]
npm run day-run -- <dir> --city <the other eight> --seed 1 --from 7 --to 10 --transit on [--driver letWaitingHeadIn]
node --experimental-strip-types --import ./bench/register.ts bench/day-jam.ts <out.jsonl> --city <city> --seed <n> --from 7 --until 10 --transit on [--driver letWaitingHeadIn]
node --experimental-strip-types --import ./bench/register.ts bench/day-jam-map.ts <jsonl> <out> --at hh:mm --city <city> --box <x0,y0,x1,y1> --title <text>
node --experimental-strip-types --import ./bench/register.ts bench/day-gates.ts <out> <runs dir>
```

`day-run` and `day-jam` take `--driver <setting>` (a driver setting turned on, run names end in it); `day-jam` also `--from` and
`--transit on`; `day-jam-map` draws a bus as a square with how long it has stood.

## What holds the buses (traces)

The contract (`docs/tasks/TASK-490.md`) has the trace of each item. In short: **four of the five are one rule.** The bus waits for
room on its exit lane, and a stream that ranks higher, or comes first in the junction's order, shares that lane and takes each car
length of room as it opens. London City n:145 is not a gap in crossing traffic (the 12-01 reading): `r:148#0`'s through cars and the
bus's right turn both go into `r:843#0`, and the bus is refused `exit-full` about 600 times a minute for 1,911 s. Boston n:541 is
two merges into `r:1847#1`, the other one from the right. n:616 and n:486 (item 5) are right turns of rank 42 into a lane that
through cars of rank 52 fill; n:486's lane is `r:1912#1`, the queue of n:541. n:518 (item 4) is the stop-sign turn into `r:521#0`,
the queue back from n:520 and n:524. Item 3 (`r:1815#0`) is a lane change: the bus stands at the end of lane #0 and needs lane #1,
a standing queue that `r:4217#0` takes about one car a minute from; the change is given up every 30 s and asked again from zero.

## The rule

`SimParams.driver.letWaitingHeadIn`, off by default, no interface control (contract, "The rule"):

- **A.** At a junction without a signal and outside groups, a driver who can still stop before its line lets in the head of a
  conflicting movement that has stood at its line for 60 s, longer than the driver, and waits for the driver's traffic or for room
  on the lane both want. Any vehicle; merges included.
- **B.** A vehicle that gives a mandatory lane change up with no other way to go keeps asking, so the driver who yields keeps the gap.

## Gates

### Setting off: every hash is main's

Branch, setting off, against main's own worktree: the state hash at 08:00, 09:00 and 10:00 is equal in all 14 runs (London City and
Boston seeds 1 to 3, the other eight cities seed 1), so every count and stand is main's too. Main itself fails rule 2 once
(London City seed 3, `ln:10624/1` on `r:181#0` from 08:13 for 1,911 s); everything else passes, as on 12-02.

### Rules 2 and 3, setting on (TASK-458's `bench/day-gates.ts`)

| Rule | Main | On |
| --- | --- | --- |
| 2. No bus respawned or failed (13 runs with lines) | pass | pass |
| 2. No bus or train standing over 1,800 s (14 runs) | **fail**: London City seed 3, 1,911 s | **pass**, longest 849 s (Boston seed 3, `r:1815#0`) |
| 2. No bus past the end of its lane | pass | pass |
| 2. No bus waiting over 1,800 s to leave a stop | pass, worst 220 s | pass, worst 1,212 s (Boston seed 1, `r:2603#0`, below) |
| 2. Every run done, cancelled or open with a reason; calls and trains add up | pass | pass (London City seed 3: 2 runs open at 10:00, running, 994 and 1,085 s late) |
| 3. Boarded = alighted + aboard | pass | pass |
| 3. Nobody waiting over 1,800 s at the end, or boarded after it | pass | pass |

The tool's "a city without a line is the same on as off" reads FAIL in both directories only because they hold no transit-off run;
Sindelfingen with the setting on has main's hash.

### London City and Boston, seeds 1 to 3 (main / on)

| City, seed | Bus runs done | Cancelled (blocked) | Longest bus stand (s) | Stands of 300 s or more, on | Car delay (s) | Respawns | Gridlocked | Cars completed |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| London City 1 | 50 / 50 | 0 / 0 | 346 / **84** | none | 149.0 / 123.2 | 14 / 0 | 0 / 0 | 1,916 / 1,916 |
| London City 2 | 50 / 50 | 0 / 0 | 183 / **92** | none | 192.3 / 179.6 | 18 / 0 | 0 / 0 | 1,932 / 1,931 |
| London City 3 | 45 / 48 (2 open at 10:00, running) | 5 / 0 | **1,911 / 257** | none | 387.0 / 660.7 | 91 / 115 | 0 / **2** | 1,889 / 1,876 |
| Boston 1 | 160 / 160 | 0 / 0 | 742 / 610 | `r:2603#0` 610 (new), `r:1815#0` 490, `r:517#0` 464 and 460 | 594.0 / 732.5 | 201 / 129 | 0 / 0 | 4,308 / 4,279 |
| Boston 2 | 160 / 160 | 0 / 0 | 391 / 269 | none | 435.8 / 418.6 | 136 / 55 | 0 / 0 | 4,285 / 4,270 |
| Boston 3 | 143 / 160 | 17 / **0** | **1,105 / 849** | `r:1815#0` 849 | 440.8 / 471.5 | 157 / 61 | 0 / 0 | 4,285 / 4,270 |

Car columns are reported, never a gate. **Rule 2 passes in every run with the setting on** (main fails it once: London City seed 3,
1,911 s). Per item, the stands of 300 s or more:

| # | Where | Main (seed: s) | On | Result |
| ---: | --- | --- | --- | --- |
| 1 | London City n:145, `r:181#0` | 1: 346, 3: 1,911 and 988 | none; the bus is let in after 140 s at 08:14 (seed 3) | **fixed** by A |
| 2 | Boston n:541, `r:1912#1` | 1: 504, 2: 376 and 334, 3: 395, 1,105, 1,102 | none | **fixed** by A; 17 blocked runs to 0 (seed 3) |
| 5 | Boston `r:3529#0` (n:616) | 1: 581 | none | **fixed** by A |
| 5 | Boston `r:487#0` (n:486) | 2: 391 | none | **fixed** (the queue of item 2) |
| 4 | Boston n:518, `r:517#0`, `r:521#0`, `r:523#0` | 1: 441, 3: 671, 547, 320 | 1: 464, 460 (`r:517#0`) | **not fixed**, parked: the main road's drivers come at 13.9 m/s and cannot stop when the room opens; the room is the queue back from n:524 |
| 3 | Boston `r:1815#0` | 1: 742, 3: 556 | 1: 490, 3: 849 | **not fixed**, parked: B alone changes nothing (`exp-B`: seed 1 742 s, seed 3 the hash of main); A alone makes it worse (`exp-A`: 1,436 and 907 s, 5 blocked runs each), A and B together give 490 and 849 s, 0 blocked. The stand is `r:4217#0`'s room, which the lane change only passes on |
| new | Boston `r:2603#0` (seed 1) | - | 610 s, and a bus that waits 1,212 s to leave its stop there | not traced to the end: the bus stands at its kerb stop on lane #0 and needs lane #1, the queue of the signal group at n:563 (where A does not act); A alone gives it too (`exp-A`) |

### The other eight cities, seed 1 (main / on)

| City | State hash | Bus runs done | Longest bus stand (s) | Wait to leave a stop, worst (s) | Car delay (s) | Respawns | Gridlocked | Riders boarded = alighted + aboard |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Freiburg | equal | 30 / 30 | 28 | 2 | 60.9 | 0 | 0 | 0 = 0 + 0 |
| Munich | differs | 30 / 30 | 87 / 87 | 1 / 1 | 98.9 / 96.4 | 5 / 1 | 0 | 34 = 34 + 0 |
| Sindelfingen (no line) | equal | - | - | - | 17.1 | 0 | 0 | - |
| Philadelphia | differs | 90 / 90 | 131 / 262 | 25 / 330 | 153.8 / 158.9 | 8 / 15 | 0 | 93 / 94, sums close |
| Lübeck | equal | 120 / 120 | 47 | 16 | 125.3 | 0 | 0 | 123 = 123 + 0 |
| York | equal | 150 / 150 | 94 | 5 | 92.3 | 0 | 0 | 20 = 20 + 0 |
| Heathrow | equal | 130 / 130 | 39 | 7 | 136.6 | 1 | 0 | 282 = 281 + 1 |
| Zurich | differs | 110 / 110 | 287 / 116 | 135 / 199 | 159.2 / 147.2 | 9 / 2 | 0 | 107 / 108, sums close |

"Equal": the rule never acts there in these mornings (same hash at every hour as main). Rules 2 and 3 pass in all eight (above).

### Capacity rows J1 and J2 (`tests/sim/T490-let-in.test.ts`, 300 + 300 s, seed 1)

A side street turning into a jammed main road (TASK-434). Cars an hour, off / on: J1 (give way) major 660 / 372, minor 0 / 288,
respawns 1 / 0; J2 (no sign) major 636 / 372, minor 24 / 288, respawns 1 / 0; no overlap. A acts four times in the 600 s (a minor
head that has stood 71 to 96 s); after each, the side street's platoon follows the head in, so the two roads share the lane.

### Pins

With the setting off no pin moves (`npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`; final lines in the PR).
With it on, nothing is pinned: no test runs the default on. Hashes that move with it on: Munich, Philadelphia, Zurich, London City
and Boston mornings (table above); the pins of these cities' own tests would move if it became the default.

## Pictures

Each is one minute of a `day-jam.ts` trace: standing cars, heads, what each head waits for, and buses as squares.

![London City n:145, setting off](n145-before.png)

![London City n:145, setting on](n145-after.png)

At 08:40 on seed 3 the bus has stood 1,586 s at n:145 with the setting off; with it on it went at 08:14 after 140 s. The price is
visible: Woodman Street, which feeds `r:148#0`, holds a longer queue (102 standing in the city against 74).

![Boston n:541, setting off](n541-before.png)

![Boston n:541, setting on](n541-after.png)

At 08:30 on seed 3 two buses stand on `r:1912#1` for 754 and 750 s with the setting off; with it on, no vehicle stands 30 s there.

## Airside

A acts at any junction without a signal outside groups, landside roads next to the airports included (Boston, London City,
Heathrow, Zurich); B acts wherever a vehicle gives a change up. Heathrow's morning has main's hash with the setting on; London City's,
Boston's and Zurich's differ. Neither touches `src/sim/aircraft*`, `flight-operations*`, `ground-vehicles*`,
`src/importers/osm/airport.ts` or `src/network/airside*`; ground vehicles do not ask the junctions for grants. The airside
references (`bench/airside-delay.ts`) run no road cars, so they should not move; not re-run here (the lead asks the airside lead).

## Recommendation

**On by default, A and B together**, for the conceptual reason: drivers let in someone who has waited a long time, take turns into a
full lane, and keep a gap they have opened; nobody waits behind a stream for half an hour. With it on, the buses' rule-2 failure goes
and London City's and Boston's blocked runs fall to 0; respawns fall in four of six runs. Against it, reported and not a gate: London
City seed 3 gets slower for cars (387 to 661 s, 2 gridlocked trips, within the limit of 3) and Boston seed 1 (594 to 733 s), and
the through streets that let others in queue longer. Two items (3, 4) are not fixed and one stand is new (`r:2603#0`, 610 s); all
are under 1,800 s. Switching the default moves the pins of Munich, Philadelphia, Zurich, London City and Boston, so it waits for the
lead's pin round; the full tier was not run.

## Not done

- Rule 1 for the setting on (there is no "on" main); other seeds of the eight cities; the full tier; incidents.
- `r:2603#0` traced only to the lane change at a signal group; item 4 not fixed (the main road cannot stop).
- The airside references not re-run.
