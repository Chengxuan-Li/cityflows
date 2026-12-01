# TASK-455 — Riders over buses and rail (S3-5)

Status: approved by the owner 2026-11-30, choices as recommended.

## Finding

- `routing/transit.ts` builds a two-day time-expanded graph from `railTimetable`; a ride is `route`, `departure`,
  `cycle`. A late or cancelled run has no such name, and a bus has no table.
- `sim/transit.ts` boards and alights by a run's planned age (`visit.arrivalS` to `+ serviceDwellS`, 25 s for a tram).
  With real calls those times are wrong.
- **TASK-128's riders break under delay** (`sim/transit.ts`, `demand/stations.ts`): they are keyed by platform and
  planned second, their walk out leaves by the plan, so they walk before their train stands. They have no give-up
  either: on a cancelled run one waits for ever.
- A stop's kind comes from its id prefix (`ts:` tram, else S-Bahn); a bus stop would count as an S-Bahn station.
- Mode choice has one `transit` alternative (`demand/mode-choice.ts`: ride 1.1, 5 min a transfer, 0.5 EUR expected
  fare); trips get mode `rail`. T15 pins a requested `bus` or `rail` trip as unsupported.
- Capacity is tram 210 and S-Bahn 1,088 at full population. **No bus capacity and no seconds per boarding person exist
  in the repo**; TASK-424's dwell was 20 s, or 8 s plus 1 s per 20 s of gap. The TRB source that has them is parked.
- Lines reach 40 to 92% of people by straight line (TASK-421), nine cities with lines. The walk-network figure is
  unknown.

## Goal

People walk to a stop, wait, board what comes with room, ride, change between bus, tram and S-Bahn, and walk on, on
real times; denied boardings, give-ups and waits are counted.

## Scope

In: `src/routing/transit.ts`, `sim/transit.ts`, `sim/persons.ts`, `demand/mode-choice.ts`, `demand/stations.ts`, the
transit hook in `sim/engine.ts`, `sim/hash.ts`, `src/transit/boarding.ts` (new), `host/` types,
`ui/inspector/person.tsx`, the demand panel's transit counts, `docs/architecture.md` 7, 8, 9, tests. Out:
`sim/bus.ts`, `sim/trains/`, `rail-crossings.ts`, importers, editor, the choice's constants, population and trip
generation, parking, the airside lead's files.

## Phases

1. **Runs and calls.** Rides carry a run id; boarding follows the mover's calls (arrived, departs). TASK-128's riders
   leave when their train stands and give up as others do. *Gate:* on the old table T80, T65 and every rider hash
   equal to the bit; a late-train test.
2. **Buses in the network.** Kind from the stop, not the id; kerb stops reached from the walk network on their own
   side; changes between all kinds; one `transit` alternative. *Gate:* a bus town fixture; Freiburg trams without a
   plan equal.
3. **Dwell by persons** (question 4) for buses, and for trains where 454 is on, floored at the planned dwell.
   Constants assumed and named in the architecture. *Gate:* a run at half and at double of each constant, reported.
4. **Ten cities** (after 452 P4): riders a line, load a departure, denied, given up, waits, walk to the stop, mode
   shares and car delay, service off and on, seeds 1 to 3 at 0.15. *Gate:* persons conserved; nobody waiting over 30
   min uncounted; off equals main.

## Tests that fail without it

- `tests/routing/T455-bus-routing.test.ts`: "bus then tram, with the change walked"; "the stop across the street is
  reached by its own walk"; "a bus stop is not an S-Bahn station".
- `tests/sim/T455-riders.test.ts`: "a late bus boards its riders when it comes"; "a full bus leaves riders for the
  next"; "a cancelled run's riders take the next or give up at 30 min"; "a background rider leaves when the late train
  stands".
- `tests/sim/T455-live-edit.test.ts`: "a live edit keeps riders": aboard they stay, at a deleted stop they walk on,
  none is lost.
- `tests/sim/T455-dwell.test.ts`: "one more person, one boarding time more"; "an empty call dwells the floor".
- `tests/sim/T455-left-hand.test.ts`: "a left-hand kerb stop is boarded from its own pavement".
- `tests/city/T455-freiburg.city.test.ts`: "without a plan, riders and hash as before".

## Identical

No plan and trains by timetable: rider hashes, the choice's draws (streams by person and trip), TASK-128's trips and
walks, T80, T65, T15. Mode choice off: main's run.

## Risks

- **Riders waiting for ever:** a line off, a closed stop, a stuck bus. Every rider ends by boarding or the 30 min
  rule, background riders included.
- **Trains waiting for ever** hold riders aboard: counted as aboard at the end, named with the train.
- **Respawn:** no bus respawns, so riders stay aboard a stuck bus; counted, not moved.
- **Live edits:** kept plans name runs; `persons.patch` re-plans those not aboard.
- **Left-hand traffic:** the pavement side of a stop comes from the kerb, not from the pole's mapped point.
- **Junction groups and crossings:** the walk to a stop uses the walk graph's crossings; a bus stop may have no link
  within reach (unknown, phase 4; trams use 60 m).
- Fewer car trips where transit is good, by an unknown amount. The Munich car gate runs with choice off and stays
  comparable.
- The time-expanded graph grows with bus runs: node count and memory unknown, measured in phase 2 on Heathrow.

## Owner decisions

| Question | Recommended |
|---|---|
| 4: dwell by persons, assumed constants, floor `minDwellS` | Yes, with the half and double run |
| Bus capacity at full population | Owner or lead names a data sheet in phase 2; not from memory |
| Re-plan when a bus is late | No; the next run that reaches the stop. A cancelled run or closed stop: once |
| One transit alternative in the choice | Yes; bus and rail told apart in the counts only |
| 7: fares, accessibility | Not modelled; the flat expected fare stays |
| A lower car share from buses is accepted | Yes; reported per city |

Parallel with: 456, 453 P3, 454 P3-4. Phase 1 after 450 and 454 P2 or 452 P1; phase 4 after 452 P4.
