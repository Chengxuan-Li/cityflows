# TASK-394 — TASK-386 follow-ups: M7 solid lines by country; Sindelfingen crossing links 349 → 347

Status: running 2026-11-29 (Codex, gpt-6.2-sol high). Base: main `65ea80e3`. Parked follow-ups in the owner's 9-hour
run of 2026-11-29; the owner delegated defaults (lead's recommendation below).

## Finding (TASK-386)

1. **M7** draws solid lane lines, not dashes, on the approach to a signal stop line (StVO Anlage 2, Zeichen 295; RMS-1).
   It is theme-agnostic: UK and US maps get it too.
   - US practice matches: MUTCD (2009) section 3B.04 allows solid white lane lines to discourage lane changes near
     intersections, and they are common on signal approaches.
   - UK practice does not: lane lines stay broken up to the stop line (Traffic Signs Regulations and General Directions
     2016, diagrams 1004 and 1005; Traffic Signs Manual chapter 5). Solid lane lines are rare.
2. **Sindelfingen crossing links** went from 349 to 347 with TASK-386 (M3/M5); TASK-386 did not trace why.

## Goal

1. Lead default: M7 by the city's `country` (TASK-372/373): `de`, `ch` and `us` keep it; `gb` gets broken lane lines up
   to the stop line; absent or other countries keep today's behaviour. Render-only: no network, walk or sim change.
2. Trace the two Sindelfingen crossing links TASK-386 removed: which nodes, which rule (M3 trunk ends, M5 bands or
   something else), and whether the removal is right by the rule's own source. Fix by rule only if wrong.

## Scope

`src/render/**` (markings), tests; for item 2, `src/network/walk.ts` only if the trace shows a wrong rule (then the
traffic merge rule applies). Out of scope: OSM edits, per-id curation, gate floors, `bench/traffic-baseline.json`.

## Gates

- A test for M7 per country (de solid, gb broken, us solid) that fails without the change.
- Marking counts before and after for York, London City, Heathrow (M7 solid metres to 0 on approaches) and unchanged for
  de, ch and us cities; compiled graphs and state pins unchanged everywhere (render-only).
- Close-ups (2D and 3D) of one UK and one US signal approach before and after, in `docs/findings/2026-11-29-m7/`.
- Item 2: the two links with node ids, the rule and the verdict; if anything changes in the network, the traffic merge
  rule against main.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.
