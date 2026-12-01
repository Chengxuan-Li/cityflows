# TASK-437 — Acute and lobed junctions

Status: Phase 1 (diagnosis) done 2026-11-30, `docs/findings/2026-11-30-junctions/`. Owner: Claude subagent. Branch `task/437-junction-shapes`.

**Finding (TASK-402, class 4).** V-shaped stop lines and broken crossings at arms under 30 degrees (with the owner's open report on the
10 m setback cap, B21, B26, B31); kerb lobes and dividers in an S in Freiburg's groups (`n:651`, `n:717`, `n:744`, `n:1152`/`n:1169`);
gyratory links bent outward (Heathrow `r:10050`, London City `r:1016`).

**Phase 1.** Which step makes each, by experiment; counts in the ten cities; the smallest rule per class. A commit only for a small one.
**Phase 2, for the lead to choose.** The candidate commit (crossings at acute arms); `side-by-side-steep.patch` after TASK-431; then a contract
question: may the network ease a road's `lateralOffsetM` onto the next road's, so that `placement` need not be dropped (90 roads in Freiburg)?

Files: `bench/junction-shapes.ts`, `src/network/crossings.ts` (candidate), `docs/architecture.md`, tests, the findings folder. Out of scope in
Phase 1: `continuity.ts`, `lot-junctions.ts`, `src/sim`, importer, archives, pins, traffic tiers, e2e.

Rules, tests and gates: as TASK-431.

## Phase 2: the crossing band (2026-12-01)

The candidate on main `6a5ab4a5`, branch `task/437-signal-band`; the other patches are not taken. One change to it: three arms of which only the neighbours
are within 30 degrees keep a crossing each (before, the arm placed last set the middle arm's band). No such place in the ten cities.

- V stop lines in the ten cities 8 to 5, crossings in pieces 7 to 6. Left as in Phase 1.
- Compiled cities compared field by field: 16 lanes stop 0.06 to 1.9 m farther back (Munich `n:635` 4, Philadelphia `n:629` and `n:814` 9, Heathrow `n:6528` 3) and one
  mapped crossing link in Philadelphia has one split more (walk node and link indices after it move by one, `n:629` serves both). Every movement, outline, lane and road is identical.
- Heathrow `n:6528` was neither a V nor in pieces: its arms are 26.6 degrees apart with an island between them and no overlap. The rule turns the trunk's
  square crossing 10 degrees there. Asking for an overlap too would leave it out; not done, for the lead.

| Morning, 0.15, seed | Completed | Mean delay (s) | Respawns | Worst visit (s) |
| --- | --- | --- | --- | --- |
| Munich 1 | 2,573 / 2,572 | 98.2 / 97.4 | 2 / 4 | 302 / 301 |
| Munich 2 | 2,529 / 2,531 | 78.2 / 75.7 | 3 / 2 | 272 / 179 |
| Munich 3 | 2,550 / 2,548 | 92.0 / 93.4 | 3 / 2 | 194 / 300 |
| Philadelphia 1 | 4,685 / 4,697 | 154.7 / 145.6 | 13 / 7 | 445 / 354 |
| Philadelphia 2 | 4,593 / 4,584 | 159.0 / 167.1 | 6 / 4 | 595 / 557 |
| Philadelphia 3 | 4,679 / 4,700 | 153.9 / 142.0 | 8 / 8 | 498 / 404 |

Main / this. No gridlocked or failed trip, no stalled head. Body overlaps within 45 m of the nodes, seed 1, every step: Munich 0 / 0, Philadelphia 2 / 1 (one step each, lane
changes on `r:1631`), Heathrow 07:00 to 08:00 0 / 0. Pictures: `*-band-before.png`, `*-band-after.png` in the findings folder.

Geometry audit, ten cities: every width, gap, fold, through, overlap, bulge, join, corner, void and lane-extent figure identical; painted length 1 m less in Munich, 4 to 8 m in
Philadelphia, 1 m in Heathrow. Archives are fresh as they are. Pins moved: Munich's compile hashes (the four stop positions, nothing else), arrows and paint (`r:636`, `r:933`) and one curb
strip. T41.2 lets a band of entering arms lie on their overlap inside the outline. One generated lamp at Heathrow `n:6528` goes.
