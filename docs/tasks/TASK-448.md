# TASK-448 — A car its place holds out is not stuck

Status: built 2026-12-01 (Claude subagent), for the lead's review. Approved by the owner 2026-12-01.

**Rule.** The stuck-car rule (TASK-442, `recoverGridlock`) does not count a car at its destination
(`queued_destination`) while its place is at its `capacity` or the place's events have admitted all
they allow so far: its timer stays 0. `connectors.placeHolds` is that test, and `canArrive` uses the same one.
No parameter. Everything else stays as it was: lot entrances and exits, full or not admitting
facilities (such a car chooses another and never stands there), a connector's rate, cars behind such a car.

**Reading.** The place is the trip's destination, so a car at a lot entrance whose place is full
is held too. With both the place and the connector's rate in the way the place decides; once only the rate
is left the 180 s start. A place of capacity 0, or an event gate with more guests than
`arrivals`, holds its surplus cars for good, as before TASK-442.

**In scope.** `src/sim/connectors.ts`, `src/sim/engine.ts` (`recoverGridlock`), `docs/architecture.md`.

**Tests.** `tests/sim/T448-place-holds.test.ts`: an event gate, a full place and live edits (each fails
without the rule), and a guard for a lot entrance. `T30-gridlock` has its blocker's expectation from before
TASK-442 again (capacity 0: it waits). The first T442 test used capacity 0 as its closed gate; its gate is
now closed by the connector's rate, and its expectations are the same. No bundled city has events or
capacity, so no hash moves.
