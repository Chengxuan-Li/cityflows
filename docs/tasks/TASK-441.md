# TASK-441 — Full-day and higher-demand runner, and a baseline of the ten cities

Status: done 2026-11-30 (Claude subagent). Findings: `docs/findings/2026-11-30-full-days/README.md`. Bench only: no `src` or fixture change.

**Runner.** `bench/day-run.ts` (`npm run day-run`): city ids or all, demand scales, start and end hour, seeds, mode choice, jobs, a wall
limit and `--resume`, one process a run. One JSON file a run and a Markdown table: car trips requested, completed, failed by reason and
unfinished, respawns, gridlocked, mean and worst delay, drains, peak driving, step time per simulated hour and state hash. Only the
timing differs between repeats.

**Baseline.** Current `origin/main`: ten cities, 07:00 to 24:00 at 0.15, seeds 1 to 3, mode choice on (Heathrow and Zurich stopped at 45 minutes of
wall time and reported as unfinished); Freiburg, Munich and Lübeck 07:00 to 10:00 at 0.5 and 1.0, seed 1. Compared with the numbers of
`docs/decisions/2026-11-29-direction.md`. No causes diagnosed.

Files: `bench/day-run.ts`, `bench/import-probe.ts` (a start hour), `package.json`, `tests/bench/day-run.test.ts`, `docs/findings/2026-11-30-full-days/`.

**Tests.** `tests/bench/day-run.test.ts` on the grid (hash repeats, counts and table add up); `npm run check`. No e2e.
