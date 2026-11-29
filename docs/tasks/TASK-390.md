# TASK-390 — Munich full demand: stalled heads and delay under TASK-381 V2

Status: running 2026-11-29 (Codex, gpt-6.2-sol high). Base: main `c92e92b8`. Follow-up the owner queued after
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
