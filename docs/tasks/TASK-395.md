# TASK-395 — Roundabout tool: painted mini-roundabouts where a ring does not fit

Status: running 2026-11-29 (Claude subagent). Base: main `d5222ecc`. Follow-up of TASK-389 in the owner's 9-hour run
of 2026-11-29 (roundabouts are the owner's priority); the owner delegated defaults.

## Finding (TASK-389)

TASK-389's tool now adds rings at real junctions, but only 14 of 641 tried junctions fit, and none in Freiburg or York:
buildings stand closer than a compact ring needs (13 m radius to the lane centre, about 14.75 m to the kerb) and blocks
are shorter than a ring's approaches. Dense centres use mini-roundabouts instead: a fully traversable, painted or
domed central island inside the junction, no ring roads, every entry gives way to traffic already on it.
- Germany: Minikreisverkehr, outer diameter 13–22 m, traversable island (FGSV, Merkblatt für die Anlage von
  Kreisverkehren, 2006).
- UK: mini-roundabout, painted or slightly domed white circle up to 4 m diameter, sign 611.1 (Traffic Signs Regulations
  and General Directions 2016; DMRB CD 116).

TASK-269 already reads OSM `highway=mini_roundabout` nodes: they compile as `CNode.miniRoundabout`, yield on every
entry, and are drawn. TASK-389 left editing them out of version 1.

## Goal

In the Roundabout tool and inspector:
- **Add a mini-roundabout** at a junction: a node flag, no new roads, every entry yields to traffic on the junction,
  drawn as the white circle (UK) or a traversable island (others), sized from the junction's own box (outer diameter
  13–22 m where the box allows it, else the UK 4 m painted circle).
- When a ring does not fit, the drag's refusal offers "Mini-roundabout instead" (one click), and the auto-fit prefers
  a ring when one fits.
- **Edit and remove** mini-roundabouts, including OSM-imported ones (York, London City): toggle it off (the junction
  gets the priority rule TASK-389 uses on removal) or convert to a ring where a ring fits.
- Traffic: as TASK-269's rule (entries yield, the right-of-way order of the driving side); check that a mini-roundabout
  added at a busy signal or priority junction in a real city drains in the showcase morning.

Report the fit count from TASK-389's 641 junctions: how many now take a ring, a mini-roundabout, or nothing.

## Scope

`src/editor/**`, `src/ui/tools/roundabout.tsx`, `src/ui/inspector/**`, `src/render/**`, `src/network/**` and
`src/sim/intersection.ts` only as the mini rule needs, tests, e2e specs. A schema change is allowed only if the node flag
cannot express an edited mini (document it in `docs/architecture.md` section 6 with a migration). Out of scope: OSM
edits, per-id curation, gate floors, `bench/traffic-baseline.json`, archive rebuilds.

## Gates

- Tests that fail without the change: add / remove / convert round trips, undo and redo, save and load.
- An e2e spec for add mini, refusal-offers-mini, remove an imported mini.
- Screenshots in `docs/findings/2026-11-29-mini-roundabouts/` (2D and 3D; UK and German styles; one with traffic).
- Bundled cities byte-identical, compiled graphs and state pins unchanged.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.
