# TASK-440 — Abrupt width steps

Status: Phase 1 done 2026-11-30 (Claude subagent), merged (PR 27). Sprint phase 2 (gains, class 7) candidate on
`task/440-phase2` 2026-12-05 (Claude subagent, merged with main `07797932`), for the lead's review; Freiburg, Philadelphia and Heathrow archives rebuilt. Findings: `docs/findings/2026-11-30-width-steps/README.md`,
`docs/findings/2026-12-05-task440-phase2/README.md`.

**Finding (TASK-402, class 7).** Square shoulders where a road's width changes at a plain node (Lübeck `n:1382`/`n:1577`, `n:2098`/`n:2100`).

**Phase 1, diagnosis.** In the ten cities, list the two-arm nodes where the drawn edge steps by 0.5 m or more a side, with tags, whether a `width`
was read or refused and why, and the cause. Measured by `bench/width-steps.ts`.
**Phase 2, fix.** `narrowingEnd` (`src/network/lanes.ts`): the wider of two one-way, one-lane roads tapers to the narrower one it meets. No archive
moves; the walk geometry beside the changed roads does, so the pins of Lübeck and Freiburg that read it and the gates below.

In scope: `src/network/lanes.ts`, `compile.ts`, `types.ts` (`CLane.narrow`), `src/importers/osm/roads.ts` (exports for the bench), architecture 5.1, tests,
`bench/width-steps.ts`, `bench/geometry-audit.ts`, `docs/findings/2026-11-30-width-steps/`. Out of scope: `continuity.ts` (TASK-431), lot code, paint rules (TASK-436), sim;
OSM edits and per-id curation.

**Rules and gates:** as TASK-431.

**Sprint phase 2 (2026-12-05, geometry sprint 3a: group G and lane fans).** `gainWidenings` (`src/network/lanes.ts`): at a
continuation node where a one-way road gains lanes on its outside, the road before widens from its own edges to the
gaining road's block over the speed's shifting taper (`shiftTaperM`, MUTCD's L = WS²/60 or WS, halved), the gaining road
starts at full width (`opened`) and its added lanes are painted from the node; where the lanes meet out of line, the road
before takes the move. Not where the widening would be no longer than the gaining road's own taper, would reach another
road or a footway beside it, or the road before is a street group, corridor or itself an opened gain, nor where the
move and widening would run up to a plain node behind the road or the gaining road is a stub shorter than its added width
into a junction. Compiler only. Of the group's 10 places 1 is fixed (Sindelfingen `n:364`) and 9 unchanged (`continuity.ts` causes or
crossings); width-steps 156 to 141, jumps 34 to 25; airside identical. The importer places lot and place entries with
compiled geometry, so the Freiburg, Philadelphia and Heathrow archives are rebuilt (two entries move, Heathrow
`pk:11453` 2 bays to 1), with the lead's grant.

