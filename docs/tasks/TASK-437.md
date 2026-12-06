# TASK-437 — Acute and lobed junctions

Status: Phase 1 (diagnosis) done 2026-11-30, `docs/findings/2026-11-30-junctions/`; phase 2 merged (PR 20, 47); phase 3 (sprint package 2a, with
TASK-371) ready for review 2026-12-05 on `task/437-phase3`, `docs/findings/2026-12-05-junction-shapes/`; phase 4 (sprint batch 3d)
ready for review 2026-12-05 on `task/437-phase4`, `docs/findings/2026-12-05-junction-phase4/`. Owner: Claude subagent.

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

The candidate on main, branch `task/437-signal-band`; the other patches are not taken. Two changes to it: the arms' lane blocks must overlap (the lead,
2026-12-01: Heathrow `n:6528`, an island between its arms, keeps its square crossings); and three arms of which only the neighbours are
such a pair keep a crossing each (before, the arm placed last set the middle arm's band; no such place in the ten cities).

- V stop lines in the ten cities 8 to 5, crossings in pieces 7 to 6. Left as in Phase 1.
- Compiled cities compared field by field: 13 lanes stop 0.06 to 1.9 m farther back (Munich `n:635` 4, Philadelphia `n:629` and `n:814` 9) and one
  mapped crossing link in Philadelphia has one split more (walk node and link indices after it move by one, `n:629` serves both). Every movement, outline, lane line and road is identical.

Mornings before the overlap condition and TASK-445 (Munich's and Philadelphia's networks are the same with it):

| Morning, 0.15, seed | Completed | Mean delay (s) | Respawns | Worst visit (s) |
| --- | --- | --- | --- | --- |
| Munich 1 | 2,573 / 2,572 | 98.2 / 97.4 | 2 / 4 | 302 / 301 |
| Munich 2 | 2,529 / 2,531 | 78.2 / 75.7 | 3 / 2 | 272 / 179 |
| Munich 3 | 2,550 / 2,548 | 92.0 / 93.4 | 3 / 2 | 194 / 300 |
| Philadelphia 1 | 4,685 / 4,697 | 154.7 / 145.6 | 13 / 7 | 445 / 354 |
| Philadelphia 2 | 4,593 / 4,584 | 159.0 / 167.1 | 6 / 4 | 595 / 557 |
| Philadelphia 3 | 4,679 / 4,700 | 153.9 / 142.0 | 8 / 8 | 498 / 404 |

Main / this. No gridlocked or failed trip, no stalled head. Body overlaps within 45 m of the nodes, seed 1, every step: Munich 0 / 0, Philadelphia 2 / 1 (one step each, lane
changes on `r:1631`). Pictures: `*-band-before.png`, `*-band-after.png` in the findings folder.

Geometry audit, ten cities: every width, gap, fold, through, overlap, bulge, join, corner, void and lane-extent figure identical; painted length 1 m less in Munich, 4 to 8 m in
Philadelphia. Archives are fresh as they are. Pins moved: Munich's compile hashes (the four stop positions, nothing else), arrows and paint (`r:636`, `r:933`) and one curb
strip. T41.2 lets a band of entering arms lie on their overlap inside the outline.

## Phase 3: mapped transitions (2026-12-05, sprint package 2a with TASK-371)

The TASK-492 re-audit's group D (31 acute and lobed junctions) and H (2 stub inner roads), worst example Freiburg `n:651`. Cause by experiment:
a `placement=transition` way (`r:775`) is centred on its diagonal line while its lanes run straight on, so the block leaves `n:652` up to a lane
width off the lanes it continues. Rule (`transitionShifts` in `junctions.ts`, called from `compile.ts` after the continuation layout): at a junction
cut the continuation layout leaves alone, the transition's block starts where the road it continues lies (TASK-071) and runs on along it through
the cut, then eases onto its own line (quintic Hermite); the node's cuts are worked out again. It keeps its line at a lane gain or drop, for a
transition continuing a transition or a chain of them, and where the ease would be tighter than 5 m radius (inside the AASHTO P vehicle's turning
path). Three Freiburg roads take it (`r:775`, `r:818`, `r:877`); every other compiled network, Lübeck's included, is identical to main.

- Places: Freiburg `n:651` and `n:413` better, the other 35 group entries unchanged, none worse; Freiburg's and Lübeck's 150 places: 5 frames
  differ visibly (all the two better places), none worse.
- Contract question: yes, as a network rule; the importer's half (keep `placement`) is package 2b's with an archive rebuild.
- TASK-371: Freiburg `n:776` is a lane drop in a group surface (class G, render or continuity); Philadelphia P17's stop line and signal in the
  parkway belong to a signalised inner node, a traffic change the TASK-371 owner decision rules out. Both left, reasons in the findings.
- Not reachable in this package's files: Heathrow's gyratory links (`sideBySide`, `continuity.ts`), Zurich's X-crossing carriageways
  (importer or continuity), continuation pairs (`n:799`, `n:2168`).

## Phase 4: side-by-side blocks that turn (2026-12-05, sprint batch 3d)

Group D and H again, by cause. Rule B (`sideBySide`, `continuity.ts`): a TASK-080 block whose `smoothstep` ease would
turn a branch's lanes by more than 30 degrees (the layout's own run-on limit) is not laid; the branches keep their
places. It changes 13 nodes in seven cities (Freiburg `n:390`, `n:403`; Lübeck `n:1592`, `n:1594`; Philadelphia `n:696`;
London City `n:1185`; Boston `n:3439`; Zurich `n:1641`; Heathrow `n:2241`, `n:2731`, `n:4874`, `n:4924`).

- Places: D 3 fixed (Heathrow w20, Philadelphia P15, Freiburg `n:403`), 2 better (Heathrow 13, 26), 26 unchanged, none
  worse; H unchanged. Of the 737 audit places, 39 change visibly, all better or the same.
- Rule A (pave needles between a junction's arms, renderer) parked after two attempts: the first paved real medians,
  the second blunted real islands' noses; `junction-fill.patch` keeps it, with a third variant for the lead to choose.
- Pins: Freiburg's gate hash, V217 M5, the four airports' graphs (airside days identical). The Heathrow and Zurich
  archives are rebuilt here (rights from the lead): connectors and roadside strips placed on compiled lanes move, bays
  unchanged.
- Traffic: equal within noise except London City seed 2 (6 gridlocked against 1). That is main's own hold at the
  `n:1106` signal, met more often under heavier airport queues; there is no standing car at the changed node.
