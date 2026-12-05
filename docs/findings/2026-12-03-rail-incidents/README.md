# Rail incidents in a day run (TASK-489, TASK-458 phase 4 for rail)

2026-12-03, code `280e67f8` (branch `task/489-rail-hooks` on main `036b43b1`), Node 24.21.0. Ten cities, seed 1, 07:00 to
11:00, demand 0.15, mode choice on, buses on, trains on states of their own (`--trains stateful`). Synthetic traffic, lines,
timetable and riders throughout, not observed. Nothing is switched on by default. Run outputs (one JSON a run and
`incidents.md`) in `D:/cityflows-wt/489-runs/rail/` (outside the repository); two processes at once on a shared machine.

```
node --experimental-strip-types --import ./bench/register.ts bench/day-incidents.ts <out> \
  --city heathrow,boston-logan,zurich-airport,london-city-airport,philadelphia,munich,luebeck,york,freiburg,sindelfingen \
  --from 7 --at 8 --to 11 --trains stateful --jobs 2
```

Each incident is a live edit at 08:00 through the editor's `setDisruption` and `engine.patch`, made possible by TASK-489:

- **dwell:** the run first due at 08:00 or later on the busiest route with stops (by departures over its tracks) stands 120 s
  longer at its second stop (or its only one): a `dwell` disruption of its plan line at that stop, its window the planned
  arrival's second;
- **track:** the busiest track (the middle one of those as busy) is closed 08:00 to 08:05 (`blockTrack`), as TASK-423's bench;
- **quiet**, the control: the same track closed for 300 s from 12:00, after the run's end: an edit that acts on nothing;
- **no edit**, to see what the control's edit does by itself.

The cities run as the editor holds them (with the parking it adds), so that the editor's compiled city is the run's and an
edit of the disruptions takes the plan-only patch; every edit here did ("Plan-only patch: yes").

"Trains delayed": trains whose delay differs from the control's by 5 s or more at some 5 s sample from 08:00; "Most": the
largest such difference. "Service back after": from the incident's end (the dwell's planned departure plus 120 s; the
reopening) to the last sample with a delayed train ("at once": none after the end). "Riders affected": riders on a platform in
one run only, or whose longest wait or time off the platform moved by a minute or more (as the bus incidents). Gave up and car
delay are the incident less the control.

| City | Incident | Where | Trains delayed | Most (s) | Service back after | Riders affected | Gave up | Car delay (s) | Rule 2 |
| --- | --- | --- | ---: | ---: | --- | ---: | ---: | ---: | --- |
| freiburg | dwell +120 s | Hauptbahnhof, `train:rn:12150>rn:12827` (08:04) | 1 | 120 | 1 min | 0 | 0 | 0.0 | pass |
| | track closed 300 s | `rt:12534` | 3 | 303 | 4 min | 0 | 0 | 0.0 | pass |
| munich | dwell +120 s | Donnersbergerbrücke (08:01) | 1 | 120 | 1 min | 0 | 0 | 0.0 | pass |
| | track closed 300 s | `rt:10377` | 2 | 260 | 2 min | 0 | 0 | 0.0 | pass |
| sindelfingen | dwell | no route with stops of a plan line | - | - | - | - | - | - | - |
| | track closed 300 s | `rt:2553` | 1 | 71 | 2 min | 0 | 0 | 0.0 | pass |
| philadelphia | dwell +120 s | Suburban Station (08:02) | 1 | 120 | 1 min | 0 | 0 | 0.0 | pass |
| | track closed 300 s | `rt:10434` | 5 | 255 | 8 min | 0 | 0 | 0.0 | pass |
| luebeck | dwell | no route with stops of a plan line | - | - | - | - | - | - | - |
| | track closed 300 s | `rt:13457` | 1 | 51 | 1 min | 0 | 0 | 0.0 | pass |
| york | dwell | no route with stops of a plan line | - | - | - | - | - | - | - |
| | track closed 300 s | `rt:13552` | 2 | 204 | 1 min | 0 | 0 | 0.0 | pass |
| london-city-airport | dwell +120 s | Platform 2, `train:rn:9950>rn:9960` (08:04) | 2 | 120 | 7 min | 1 | 0 | 0.0 | pass |
| | track closed 300 s | `rt:9904` | 2 | 232 | 3 min | 0 | 0 | 0.0 | pass |
| heathrow | dwell +120 s | Platform 1, `train:rn:29670>rn:29745` (08:11) | 3 | 146 | 13 min | 0 | 0 | 0.0 | pass |
| | track closed 300 s | `rt:29770` | 0 | 0 | at once | 0 | 0 | 0.0 | pass |
| zurich-airport | dwell +120 s | Bahnhof Balsberg, tram `rn:20395>rn:20579` (08:01) | 1 | 120 | 10 min | 3 | 0 | -0.1 | pass |
| | track closed 300 s | `rt:20567` | 2 | 234 | 3 min | 0 | 0 | 0.0 | pass |
| boston-logan | dwell +120 s | Wood Island (08:06) | 2 | 120 | 3 min | 0 | 0 | 0.0 | pass |
| | track closed 300 s | `rt:21439` | 1 | 77 | 1 min | 0 | 0 | 0.0 | pass |

**Gate: rule 2 passes in all 37 runs** (no edit, quiet and incidents): no bus respawned or failed, no bus or train standing
over 1,800 s, no bus past a lane's end, every run done, cancelled or open with a reason, every sum closes. Rule 3 passes in all
37. Every row with its run: `incidents.md` in the run directory.

- **The control acts on nothing: quiet equals no edit, every hour's state hash, in all ten cities.** TASK-458's bus control (a
  line cancelled after the run's end) changed the state from the next hour in every city; through TASK-489's plan-only patch
  an edit of the disruptions alone leaves the roads as they are. (That control also cancels the evening's runs at once, which
  the bus ledger counts in the hash; a closure after the end does not.)
- **Every incident recovers well within the morning**, the trains' own delays at most the 120 s or the closure's 300 s and none
  standing near 1,800 s. The longest tails are Heathrow's dwell (13 min, three trains), Zurich's tram dwell (10 min) and
  Philadelphia's closure (8 min, five trains); not traced. Against TASK-423's bench on trains
  alone (two hours, incident at 1,800 s, `docs/findings/2026-12-02-transit-incidents/`) the counts agree in kind: one to six
  trains hit, worst under 300 s.
- **Heathrow's closure delays no train**: no train was 5 s later than in the control at any sample. TASK-423's bench hit two trains on
  the same track closed from 00:30; why none is hit at 08:00 was not traced.
- **Riders barely notice and cars not at all.** At most three riders affected (Zurich's tram dwell), none gives up, car delay
  within 0.1 s. Rail riders at 0.15 are few (TASK-458).
- **A dwell needs a plan line.** Lübeck, York and Sindelfingen run trains derived from their tracks (no rail line of the plan
  names its tracks, or none with stops), so a `dwell` of the plan addresses none of them; their closures work.

## Not done

- One seed; recovery tails want seeds 2 and 3 before anything is read into them.
- The timetable mover (the default) keeps its times: `blockTrack` and `dwell` act on stateful trains only.
- A dwell added while its train already stands at the stop does not lengthen that stand; not exercised here (the edit is at
  08:00, the dwell's train arrives after it).
