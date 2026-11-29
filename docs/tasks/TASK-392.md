# TASK-392 — London City and Zurich mornings after TASK-391's demand rules

Status: merged 2026-11-29 (Codex, V1): London City needs no change (the terminal rule removes 496 residents and 59 car requests; delay on Albert Road and feeders); Zurich exposed 33 inferred departures straight onto motorways, now excluded (Zurich 134.1 to 144.8 s, worst 406.6 to 382.9 s, passes). Munich, Freiburg, full demand identical; airside identical.

## Finding (TASK-391)

TASK-391 merged two importer demand rules (no inferred commuters on a building group whose nearest eligible lane is more
than 1 km away; mapped terminals and hangars are not generic floor area) and rebuilt six archives. Boston's morning
went from 1,758.5 to 476.6 s with zero gridlocks. The other airport showcases still pass but moved (seed 1, demand
0.15, choice on, 07:00–10:00; completed / mean delay / worst visit):
- London City: 1,998 / 162.2 / 827.0 → 1,936 / 238.3 / 643.5;
- Zurich: 4,204 / 122.8 / 219.8 → 4,226 / 134.1 / 406.6;
- Heathrow: 4,036 / 217.9 / 674.4 → 4,202 / 130.9 / 164.1.

## Goal

For London City and Zurich, find which rule moved the morning (the terminal rule, the 1 km rule, or neither) and where
the added delay sits (roads, nodes, demand by origin and destination; compare people, places and trip requests before
and after). If the rule is right and the delay is a real effect of corrected demand (e.g. demand moved from terminals
to the streets that really serve them), say so with the evidence and change nothing. If a rule misreads these maps,
fix the rule for every city.

## Scope

`src/importers/**`, demand generation, `src/sim/**` only if the trace points there, tests, bundled-city rebuilds and
re-pins. Out of scope: OSM edits, per-id curation, signal programs, gate floors, `bench/traffic-baseline.json`,
showcase thresholds, reverting TASK-391 for Boston.

## Gates

- Before/after tables for London City and Zurich: completed, mean delay, worst visit, gridlocks; people and trips by
  origin and destination class; the top roads and nodes by added delay.
- If anything changes: a test that fails without it; the traffic merge rule against main (Munich within 3% on seeds
  1–12 × 4 configurations, full demand within 2% on the mean of seeds 1–5, Freiburg within 5 s, drain, every showcase
  passes, Boston included); Heathrow peak and London City airside identical.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.

If the first version fails a gate, at most one variant, with both tables.

## Result

London City’s increase is a seeded-demand effect of removing the fake terminal residents.
Zurich’s increase comes from TASK-391’s eligible-lane filter, not from dropping buildings
past 1 km. That filter also exposed a real error: Zurich’s new fallback spawned cars
directly onto motorway carriageways and a motorway link. V1 fixes that fallback. The
terminal rule, 1 km limit, demand model and simulation are unchanged.

### Isolating the rules

All mornings use seed 1, 0.15 demand, choice on and 07:00–10:00. “Pre-391” is the
committed `e5163847` archive and “base” is `74df775a`. Scratch-only ablations rebuilt
from each committed extract with the normal crop and the import cache disabled. The
fresh neither-rule London City archive matches pre-391 byte for byte. Zurich’s
terminal-only archive matches pre-391 and its eligible-lane-only archive matches
base byte for byte, so their replays also stand for those ablations. The distance
limit dropped no group: the largest eligible snap was 81.9 m in London City and
910.0 m in Zurich.

| City | Import | Completed cars | Mean delay (s) | Worst stopped visit (s) | Gridlocks |
| --- | --- | ---: | ---: | --- | ---: |
| London City | Pre-391, neither rule | 1,998 | 162.2 | 827.0, Albert Road `r:2253` | 0 |
| London City | Terminal/hangar only | 1,936 | 238.3 | 643.5, Fishguard Way `r:1007` | 0 |
| London City | Eligible lane and 1 km only | 1,999 | 174.4 | 311.4, Albert Road `r:2253` | 0 |
| London City | Base, both rules | 1,936 | 238.3 | 643.5, Fishguard Way `r:1007` | 0 |
| Zurich | Pre-391, neither, or terminal/hangar only | 4,204 | 122.8 | 219.8, Flughafenstrasse `r:3040` | 0 |
| Zurich | Base, both, or eligible lane and 1 km only | 4,226 | 134.1 | 406.6, Werftstrasse `r:4965` | 0 |

London City’s mapped terminal (OSM relation `4829763`) is a two-storey
`building=yes` multipolygon. The old importer merged it with the control tower
into `p:2942`, 496 inferred residents, 74 people and 59 car requests, on a private
layer −1 service road. The terminal correctly contributes zero residences or jobs;
the tower remains a separate generic footprint (six inferred residents, one
synthetic person, no car request). There is no passenger trip in that removed group.
With the terminal excluded, the eligible-lane rule moves an 817-job industrial
group from a service tunnel `r:2389` to a surface service road `r:2393`, but changes
the mean by just 0.002 s at the exact showcase seed.

Deleting the terminal shifts 36 surviving place IDs. Matching surviving homes by
source footprint and people by ordinal within home, 1,112 of 2,304 shared people
get a different seeded ID and 1,030 get a different work assignment. The ID seeds
the work, departure-time, household, mode and parking draws. An additional diagnostic
kept the corrected archive and mapped only the seeded place keys back to their
pre-391 identities. It produced 1,941 completions at 135.2 s, with one 997.8 s visit.
The 238.3 s result is sensitive to the resulting demand draw, not evidence the
terminal needs generic floor-area demand or that its cars moved to another curb.
The key-remap experiment is not a fix and is not shipped.

Zurich’s explicit terminals and hangars already had building types outside the
former occupancy rule. All 5,074 person IDs and home/work assignments survive the
eligibility change. Real demand access does move. The 1,608-job Frachthalle Ost
(`p:6929`) was initially tied to a closed Frachtstrasse service way and repaired
to Bimenzältenstrasse. The eligible-lane rule moves it to the public Frachtstrasse
(`r:1691`); its car requests rise from 262 to 293. Its completed-trip delay rises
from 26,067 to 40,910 vehicle-s, part of the 50,428 vehicle-s citywide increase.
The 551-resident group `p:6805` likewise moves off a closed driving-school road
and ends up on Allmendstrasse rather than Bimenzältenstrasse. These are surface
access changes, not terminal passenger demand.

### Demand and delay before TASK-391 → task base

Assigned people are counts at their home and work/gateway respectively. Trip
columns count all requests due by 10:00 and the subset realized as cars, from and
to the listed place class. Trips due before 07:00 are included. “Other airport”
means the place centroid is inside the mapped airport boundary, excluding the
aerodrome record itself and the explicit terminal-derived group.

| London City class | Places | Inferred residents/jobs | Assigned home/work | Requests from/to | Car from/to |
| --- | ---: | --- | --- | --- | --- |
| Gateway | 10 | 3,260/3,160 | 489/593 → 489/596 | 489/593 → 489/596 | 489/593 → 489/596 |
| Local homes | 41 | 11,909/0 | 1,784/0 | 1,784/0 | 1,426/0 → 1,428/0 |
| Local work | 27 | 0/8,499 | 0/1,783 → 0/1,708 | 0/1,783 → 0/1,708 | 0/1,403 → 0/1,339 |
| Local shops | 2 | 0/16 | 0/2 → 0/1 | 0/2 → 0/1 | 0/2 → 0/1 |
| Other airport | 11 → 12 | 211/0 → 217/0 | 31/0 → 32/0 | 31/0 → 32/0 | 24/0 → 19/0 |
| Terminal/hangar-derived | 1 → 0 | 496/0 → 0/0 | 74/0 → 0/0 | 74/0 → 0/0 | 59/0 → 0/0 |
| Aerodrome and other mapped | 44 | 0/0 | 0/0 | 0/0 | 0/0 |

| Zurich class | Places | Inferred residents/jobs | Assigned home/work | Requests from/to | Car from/to |
| --- | ---: | --- | --- | --- | --- |
| Gateway | 12 | 3,400/3,440 | 510/426 | 509/426 | 509/426 |
| Local homes | 116 | 30,091/0 | 4,514/0 | 4,514/0 | 3,664/0 → 3,684/0 |
| Local work | 22 | 0/13,118 | 0/2,114 | 0/2,111 | 0/1,762 → 0/1,754 |
| Local shops | 3 | 0/180 | 0/35 | 0/35 | 0/28 |
| Other airport | 70 | 344/13,672 | 50/2,499 | 46/2,497 → 48/2,499 | 46/2,003 → 48/2,033 |
| Aerodrome and other mapped | 114 | 0/0 | 0/0 | 0/0 | 0/0 |
| Terminal/hangar-derived | 0 | 0/0 | 0/0 | 0/0 | 0/0 |

London City’s completed-trip delay rises from 324,121 to 461,401 vehicle-s despite
62 fewer completed trips. The main increases are local homes to work (+79,424
vehicle-s), local homes to gateways (+44,972) and gateways to local work (+26,768).
Zurich rises from 516,115 to 566,543 vehicle-s, mainly local homes to other airport
destinations (+28,240) and local homes to local work (+13,345). Zurich’s due-car
total rises from 4,219 to 4,241 with the same 11 parking failures and no stalled heads.

The roads below use closed-visit time minus distance at posted speed, in vehicle
seconds. The node ranking sums that measure over incoming road visits, so it
locates approach queues without claiming the node itself caused every second.
The measure excludes open visits, junction movements and off-road queues, and
is distinct from mean completed-trip delay. Values are rounded independently.

| City | Road | Downstream node | Pre-391 → base (vehicle-s) | Added |
| --- | --- | --- | ---: | ---: |
| London City | Albert Road `r:6` | `n:174` | 41,947 → 62,922 | 20,975 |
| London City | Albert Road `r:1552` | `n:167` | 2,906 → 12,129 | 9,223 |
| London City | Pier Road `r:2300` | `n:323` | 150 → 5,950 | 5,800 |
| London City | Fishguard Way `r:1007` | `n:282` | 420 → 6,127 | 5,707 |
| London City | Woolwich Manor Way `r:1970` | `n:281` | 1,197 → 5,874 | 4,677 |
| Zurich | Werftstrasse `r:1953` | `n:1952` | 2,764 → 17,408 | 14,644 |
| Zurich | Flughafenstrasse `r:2996` | `n:2995` | 48,332 → 55,724 | 7,393 |
| Zurich | Werftstrasse `r:4956` | `n:4372` | 7,876 → 14,296 | 6,420 |
| Zurich | Flughafenstrasse `r:3040` | `n:3041` | 17,513 → 20,086 | 2,573 |
| Zurich | Flughafenstrasse `r:3407` | `n:3408` | 5,237 → 7,805 | 2,568 |

| City | Top downstream nodes by added approach delay (vehicle-s) |
| --- | --- |
| London City | `n:174` +22,173, `n:167` +14,568, `n:323` +6,804, `n:262` +6,487, `n:164` +5,949 |
| Zurich | `n:1952` +14,646, `n:2995` +7,393, `n:4372` +6,417, `n:3041` +3,521, `n:3408` +2,569 |

London City’s queue shifts east of the terminal toward Albert Road and its
local feeders. The Albert Road `r:6` approach takes 499 visits instead of 457.
Zurich’s `r:1953` and `r:4956` carry fewer visits but accumulate larger queues
near the Balsberg connection. Bimenzältenstrasse `r:741` falls from 263 to 73
visits. The Zurich movement is not a uniform overload or a broken signal.

### V1 correction

Reject motorways and OSM `motorway_link` ways as inferred building entrances in
polygon imports, alongside the existing underground and access exclusions. The
generic `ramp` class also includes ordinary city links, so it is not itself the
filter. Mapped facility connectors, gateways, private destination lanes,
non-motorway links and bbox imports keep their existing rules.

For example, two Zurich groups (`p:6753` and `p:6755`, 191 inferred residents)
moved from Bülacherstrasse in pre-391 to A51 `r:4802` at base, releasing 26 cars
directly on it. The base has 33 non-gateway releases on a motorway or motorway
link in all, against zero pre-391. The affected groups’ own completed-trip delay
actually goes from 3,598 to 3,079 vehicle-s, so fixing that bad snap is not a
claim that it caused all of the citywide increase. V1 restores those groups to
Bülacherstrasse and moves the other bad snaps to local roads, including Eichweg,
Butzenbüelstrasse and Militärstrasse. The nine groups retain all their residents.

The focused importer test caught both regressions before the code change: it
kept the distant block when its only nearby retained lane was a motorway or
motorway link. Both cases now pass. Rebuilt all ten archives with
`bench/bundled-cities.ts`. Only Zurich changed. Its archive, compiled graph and
startup states were re-pinned, with the flight-board pin unchanged. All node and
junction-group signal programs are identical to base, matched by node and group
membership. No OSM, simulator, gate, dependency or scenario-control edits.

The instrumented V1 replay has zero non-gateway motorway or motorway-link releases.
It still has 5,074 people and 5,071 due requests. Nine local-home requests change
from car to another mode (three to local work and six to other airport places),
leaving 4,232 car requests. V1 completes 4,217 cars at
144.8 s mean, up 10.7 s from base, with a shorter 382.9 s worst visit. It has zero
gridlocks, zero stalled heads and the same 11 parking failures (0.29% of 3,803 local
arrivals). The added V1 approach delay is largest on Werftstrasse `r:1953` (+4,735
vehicle-s), the `r:1061` link (+4,155) and Balz-Zimmermann-Strasse `r:2272`
(+4,067), led by downstream nodes `n:1952` (+5,810), `n:8` (+4,282) and `n:1060`
(+4,155). We keep the legal street access despite this mean-delay tradeoff.

### Showcase merge gates

Cells are completed cars / mean delay (s) / worst stopped visit (s) /
gridlocks / stalled heads. Freiburg is identical at 59.219 s (0.000 s difference
against the 5 s limit). Boston’s unchanged road replay drains.

| Showcase | TASK-392 base | V1 | Gate |
| --- | --- | --- | --- |
| Freiburg im Breisgau | 1,530 / 59.2 / 143.7 / 0 / 0 | 1,530 / 59.2 / 143.7 / 0 / 0 | Pass |
| Munich Donnersbergerbrücke | 2,574 / 92.4 / 277.0 / 0 / 0 | 2,574 / 92.4 / 277.0 / 0 / 0 | Pass |
| Sindelfingen A81 | 444 / 17.1 / 90.3 / 0 / 0 | 444 / 17.1 / 90.3 / 0 / 0 | Pass |
| Philadelphia Center City | 4,685 / 155.6 / 566.7 / 0 / 0 | 4,685 / 155.6 / 566.7 / 0 / 0 | Pass |
| Lübeck Altstadt | 2,506 / 128.6 / 111.5 / 0 / 0 | 2,506 / 128.6 / 111.5 / 0 / 0 | Pass |
| York city centre | 1,807 / 88.1 / 141.9 / 0 / 0 | 1,807 / 88.1 / 141.9 / 0 / 0 | Pass |
| London City Airport | 1,936 / 238.3 / 643.5 / 0 / 0 | 1,936 / 238.3 / 643.5 / 0 / 0 | Pass |
| London Heathrow Airport | 4,202 / 130.9 / 164.1 / 0 / 0 | 4,202 / 130.9 / 164.1 / 0 / 0 | Pass |
| Zurich Airport | 4,226 / 134.1 / 406.6 / 0 / 0 | 4,217 / 144.8 / 382.9 / 0 / 0 | Pass |
| Boston Logan Airport | 4,344 / 476.6 / 848.0 / 0 / 0 | 4,344 / 476.6 / 848.0 / 0 / 0 | Pass |

### Airside

`bench/airside-delay.ts --checks`, seed 1, Heathrow `--from 6 --to 8` with the
default drain, London City full day. Each V1 report equals its task-base report
after excluding only wall time.

| Airside run, seed 1 | Completed / scheduled | Mean / worst delay (s) | Go-arounds | Overlaps / real conflicts | Gridlock |
| --- | --- | --- | --- | --- | --- |
| Heathrow 06:00–08:00 | 155 / 188 | 1,776.4 / 5,547.5 | 4 | 0 / 0 | None |
| London City full day | 150 / 150 | 11.6 / 185.2 | 0 | 0 / 0 | None |

### Munich traffic merge gates

The two freshly compiled Munich input recipes have the same canonical and compiled
hashes as the TASK-391 verification. V1 reran all 48 light cases and all ten
full-demand cases and matched the reference state hashes. Light delays and drain
counters match exactly. No sustained ring, inner-link wait over the box, stalled
head or watched visit over 900 s. The four configuration means are unchanged
against the 3% limit.

| Control | Choice | Mean base / V1 (s) | Difference | Completed | Gridlocks | Drain | Max watched visit (s) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Actuated | off | 640.72 / 640.72 | +0.00% | 63,749 | 1 | 12/12 | 340.0 |
| Actuated | on | 85.60 / 85.60 | +0.00% | 30,622 | 0 | 12/12 | 251.8 |
| Fixed | off | 824.98 / 824.98 | +0.00% | 63,643 | 8 | 12/12 | 270.1 |
| Fixed | on | 124.48 / 124.48 | +0.00% | 30,348 | 0 | 12/12 | 150.3 |

Mean delay by light-demand seed (s), base and V1.

| Seed | Actuated / choice off | Actuated / choice on | Fixed / choice off | Fixed / choice on |
| --- | --- | --- | --- | --- |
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

Full demand, choice off. Each cell shows completed cars / mean delay (s) / worst
citywide stopped visit (s) / gridlocks / stalled heads. All counts and worst visits
match. Each full-demand mean is identical at common per-run precision (0.1 s) and
within the 2% limit.

| Full demand seed | Fixed | Actuated |
| --- | --- | --- |
| 1 | 3,356 / 1,824.3 / 9,746.8 / 146 / 6 | 3,679 / 1,778.8 / 9,539.7 / 168 / 3 |
| 2 | 3,161 / 1,902.9 / 10,186.3 / 152 / 1 | 3,885 / 1,708.3 / 10,227.6 / 142 / 3 |
| 3 | 3,119 / 2,033.7 / 10,422.7 / 159 / 4 | 3,380 / 1,956.3 / 10,046.7 / 167 / 1 |
| 4 | 3,021 / 1,931.0 / 10,562.1 / 158 / 2 | 3,413 / 1,879.0 / 10,375.9 / 161 / 1 |
| 5 | 3,187 / 1,996.9 / 10,023.3 / 184 / 5 | 3,558 / 1,817.6 / 10,322.6 / 163 / 2 |
| Mean delay (s) | 1,937.76 / 1,937.76 (+0.00%) | 1,828.00 / 1,828.00 (+0.00%) |

### Verification

| Command | Final lines |
| --- | --- |
| `npm run check` | Test Files 312 passed, 1 skipped (313). Tests 2,279 passed, 2 skipped (2,281). Built in 1.47 s. |
| `npm run test:city` | Test Files 77 passed (77). Tests 300 passed, 1 skipped (301). Duration 2,263.05 s. |
| `npm run test:traffic:light` | Test Files 2 passed (2). Tests 5 passed, 1 expected fail (6). Duration 233.02 s. |
| `npm run test:e2e:light` | 64 passed (4.2 min), port 5393. |
| Airport startup pins | Test Files 1 passed (1). Tests 4 passed (4). Duration 80.51 s. |

Raw ablations, traces, benchmark outputs and test logs are in
`D:/cityflows-wt/330-pilot/R/t392/out`. In addition to the importer, the only
tracked changes are this result, the import-rule documentation, the regression
test and Zurich’s rebuilt archive and its two pin files.

**Pass V1.** All required gates pass. The corrected Zurich access is legal and
still drains, even with higher mean delay. No second variant was needed.
