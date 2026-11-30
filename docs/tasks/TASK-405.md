# TASK-405 — A helicopter climbs out over an aircraft that waits for it

Status: started 2026-11-30 (Codex, gpt-6.2-sol, high). Part of the owner's 12-hour run. Airside; merges on the gates.

## Finding (TASK-404 Phase B, 2026-11-30)

Heathrow seed 3 day, 49,557–49,560 s, on the TASK-404 tree (branch task/404-wake-spacing `9f3b8279`, output
`R/t404/b/lhr-d3.err`): helicopter G-EQQO (A139) climbs out at 15.5 to 19.6 m above G-FZMY (B748), which stands on Link 43
(`ae:33696`, next `ae:33690` on Link 44). Four one-second samples in `overlapCount`. The wake fix only changed the traffic
that led there; nothing in it touches helicopters.

Likely cause, to be confirmed: `heliClear` (`src/sim/aircraft.ts`, TASK-358) skips every aircraft that already waits for the
helicopter (`other.waits.some((w) => w.pred === h && !passed(w))`), because it assumes that aircraft waits short of the pad.
The low sweep of a departure reaches further than the pad, so an aircraft waiting short of the pad can stand in the
sweep. Main has the same code, so the case is possible there too; no recorded main run shows it.

## Work

1. Confirm the cause (the wait G-FZMY holds, its point against the pad and the departure sweep) in a fixture that
   overlaps on main. State if another cause is found.
2. Fix with the smallest rule. Preferred: an aircraft that waits for the helicopter and stands in the departure sweep but
   not over the pad makes the helicopter climb straight to `HELI_CLEAR_M` first, the rule TASK-399 gave for a parked
   helicopter in the way (`padClearanceM`); if it stands over the pad's own footprint, the movement is refused as now.
   No deadlock: neither may wait for the other for ever. Same for the arrival and hover-taxi sweeps if they share it.
3. The fixture overlaps without the fix and not with it.

## Scope

`src/sim/aircraft.ts` helicopter rules, tests, `docs/architecture.md`. Out of scope: everything fixed-wing, gate floors, schema,
city traffic, archives, TASK-404's fix.

## Gates

- Where the case does not arise, runs are identical to TASK-399's final tree: Heathrow peaks 1-3 and days 1-3, Zurich days 1-3
  (`--daily 730`), London City day 1, Boston day 1, all with `--checks`; otherwise completed and landings up or equal,
  go-arounds not worse, helicopter waits reported, zero overlaps (bodies and helicopters) and real runway conflicts.
- Replay of the failing day: merge this fix into a scratch branch with `9f3b8279` and run Heathrow seed 3 as far as
  14:00; no overlap at 49,557 s.
- Cities byte-identical; `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, airport startup pins.
