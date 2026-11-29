# TASK-392 — London City and Zurich mornings after TASK-391's demand rules

Status: running 2026-11-29 (Codex, gpt-6.2-sol high). Base: main `74df775a`. Follow-up of TASK-391 in the owner's
9-hour run of 2026-11-29; city work merges under the traffic merge rule.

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
