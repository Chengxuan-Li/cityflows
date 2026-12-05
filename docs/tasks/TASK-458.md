# TASK-458 — Day gates for transit on the ten cities (S3-8)

Status: approved by the owner 2026-11-30, choices as recommended.

## Finding (TASK-441, `docs/findings/2026-11-30-full-days/README.md`, `bench/day-run.ts`)

- The runner has cities, seeds, scales, hours, a wall limit and `--resume`, and no bus, train or rider column. It
  counts every `mode: 'car'` trip, which a prototype bus is.
- **The base is red without transit.** 07:00 to 24:00 at 0.15, seeds 1 to 3, respawns: Boston 281, 365, 251; Munich
  198, 59, 44; London City 50, 244, 6; Philadelphia 12, 3, 2; Freiburg 0, 0, 1; Lübeck 0, 1, 0; York 1, 0, 0 with 235,
  241, 263 failed trips. A fixed bar would fail today.
- **Not every day finishes:** Heathrow was cut at 45 min on all seeds (13:00, 12:00, 11:00 reached; 418 to 665 s a
  simulated hour), Zurich on two (147 to 259 s). Boston needs 91 to 120 s an hour, the other seven 0.3 to 12 s.
- At 0.5 and 1.0 Freiburg, Munich and Lübeck have 1,259 to 10,464 trips open at 10:00.
- 18 day runs repeated gave equal results but for timing, so off against on, same seed, is a fair comparison.
- A 120 s dwell at Freiburg Hauptbahnhof has not recovered in two hours (TASK-423): "recovers" is no bar there.

## Goal

One command runs the ten cities with transit off and on and says pass or fail by rules the owner has read. Stage 3
ends on its table.

## Scope

In: `bench/day-run.ts`, `bench/import-probe.ts` (the switches), `tests/bench/day-run.test.ts`,
`tests/traffic/T458-*.test.ts` (full tier), `docs/findings/<date>-transit-days/`, `docs/architecture.md` 14. Out: all
of `src/` (a defect goes to its package), `traffic:quick`, the Munich gates, archives, the airside lead's files.

## Phases

1. **Columns.** Buses: runs planned, done, cancelled by reason, open, calls, detours, spared jams, waits to leave a
   stop, lateness, headway deviation. Trains: entered, over 5 s late, longest stand, summed delay, crossing closures.
   Riders: boarded, alighted, aboard, denied, given up, waits, load. Cars: as today, buses excluded, and the
   difference to off. *Gate:* every sum closes; off gives today's table.
2. **Mornings.** Ten cities, 07:00 to 10:00, 0.15, seeds 1 to 3, off and on: 60 runs, five at once. Heathrow to 08:00
   if it passes 60 min of wall time. *Deliverable:* the table and two pictures. *Gate:* rules 1 to 3; three cities
   repeated, same hash.
3. **Days.** 07:00 to 24:00, off and on, seeds 1 and 2, the seven fast cities; Boston, Zurich and Heathrow 07:00 to
   12:00 with a wall limit. *Gate:* all rules.
4. **Incidents.** Per rail city a 120 s dwell and a 300 s closed track; per bus city a cancelled hour and a closed
   stop. Time to recover, riders affected. *Gate:* rule 2; recovery reported.
5. **Higher demand,** 0.5 on Freiburg, Munich and Lübeck to 10:00, seed 1: reported, no bar. Then the repair list, a
   package each.

## Rules (proposed; the owner sets the numbers after phase 2)

1. Off: state hashes equal main's.
2. On: no bus respawned or failed; no bus or train standing over 1,800 s; every run done, cancelled or open with a
   reason. The 1,800 s rules apply below saturation only (owner, 2026-12-05): in a run with gridlocked car trips a
   bus stands in the cars' queue, and its long stands are listed, not failed.
3. No rider lost: boarded equals alighted plus aboard; nobody waits past 30 min uncounted.
4. Cars, on against off, same seed: mean delay Munich 3%, full demand 2%, Freiburg 5 s, others reported; respawns and
   gridlocked trips not worse as the mean of three seeds.
5. Denied boardings, occupancy and step time: reported; bars unknown until phase 2.

## Tests that fail without it

- `tests/bench/day-run.test.ts`: "transit columns add up and repeat"; "a bus is not a car trip in the table".
- `tests/traffic/T458-transit-day.test.ts`: "a transit town, 07:00 to 10:00, three seeds: every run and rider is
  accounted for"; "the same on a left-hand town".
- `tests/traffic/T458-crossings.test.ts`: "with a late train no car at its crossing is respawned for it".
- `tests/traffic/T458-live-edit.test.ts`: "an hour with a line edited every ten minutes: runs and riders are
  conserved".

## Identical

Transit off: every table, hash and gate of today. No `src/` file or archive changes.

## Risks

- **Trains and buses waiting for ever** appear as cells, not as a hang; the limit is the run's end.
- **Respawns of cars** spread by seed (London City 50, 244, 6): means of three seeds, and the base beside them. Buses:
  rule 2.
- **Left-hand traffic:** York, London City and Heathrow are in the table; the left-hand town is the test that fails
  first.
- **Junction groups and crossings** have no column of their own; a difference in Munich or Freiburg is traced with
  `bench/day-jam.ts`.
- **Live edits** are not part of a day; the T458 test is their only gate here.
- **Machine:** shared, so wall times compare loosely; hashes do not depend on it.

## Owner decisions

| Question | Recommended |
|---|---|
| Rules 2 to 4 and their numbers | As proposed for phase 2, then set by you |
| Boston and Munich red without transit | No blocker; off against on |
| Heathrow | Morning only |
| On by default after green | Buses in cities with lines; trains by 454's list |
| The full tier | One manual run at the end of the stage |

Parallel with: 456 P4. Phase 1 any time after 450; phase 2 after 452 P4, 454 P4 and 455 P4.
