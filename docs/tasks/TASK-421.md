# TASK-421 — Bus line generator, pure functions (S3-3a)

Status: started 2026-11-30. Extension package of `docs/decisions/2026-11-30-stage-plan.md`. Not wired: nothing the app
imports changes, and no archive, pin or hash moves.

## Goal

Made-up bus lines for a city from its mapped bus stops, in the shape TASK-420 proposes (`Line`, `Pattern`, `Service`), so that
S3-2 and S3-3 have something to run. The ten extracts hold stops but no bus route relation. The lines are synthetic and say so
(`source: 'generated'`).

## Work

1. `src/transit/bus-stops.ts`: poles, platforms and stop positions with a name, from an extract's parsed XML; each on the kerb
   lane of the road it serves, if a bus may stop there; opposite sides paired; stops of one name grouped into a place. What gives
   no stop is listed with the reason.
2. `src/transit/lines.ts`: `generateBusLines({ compiled, stops, places, people, stations, hourWeights, seed, options })`. Seeded,
   no clock, no state. Two directed patterns a line, each with its own stops, road path and legs; headway windows by hour.
   - Hubs: the stop place nearest each station, then the places with most residents and jobs within 400 m.
   - Candidates: hub to place, and place to hub to place, on bus routes that prefer streets with stops and bigger roads.
   - Greedy: most people and places not yet served per length and turns, less on streets lines already use; then the next.
   - Every leg is a route `src/routing` gives a bus; a line without one is dropped with a reason. No U-turn between stops.
   - A line turns round at its end over streets, or over the map's gateways where the extract cuts its street off.
3. `bench/bus-lines.ts`: the ten cities, a table and a map each.

## Scope

In: the files above and their tests, `eslint.config.js` (the layer rule for `src/transit`), `docs/findings/2026-11-30-bus-lines/`.
Out: every other file under `src/`, the schema, the importer, the sim, the app, fixtures, demand and routing rules.

## Acceptance

- The same seed gives the same bytes (test); every leg of every line is a legal bus route (test and bench).
- `npm run check`. Ten cities in the table, at most ten images. `git diff origin/main -- src ':!src/transit' fixtures` is empty.
