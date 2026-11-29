# TASK-389 — Roundabout tool: add, edit and remove, on the grid first, then real cities

Status: running 2026-11-29 (Claude subagent). Base: main `c92e92b8`. Owner priority (ahead of the Munich follow-up);
owner accepted the lead's defaults 2026-11-29.

## Today

TASK-049 and TASK-059 built the Roundabout tool (`src/ui/tools/roundabout.tsx`, key 5) and the commands
`addRoundabout` / `removeRoundabout` (`src/editor/commands/roundabout.ts`). Drag from a junction to size a ring; click
its centre to remove it.
- The ring is always one 3.5 m lane, radius at least 20 m, at least three arms, each longer than 2r + 15 m.
- A built roundabout cannot be edited: resize or change it means remove and add again.
- Imported OSM rings (`junction=roundabout`, e.g. Sindelfingen's seven on the A81) are plain one-way roads, not
  `Node.roundabout`, so the tool cannot edit or remove them. Mini-roundabouts (TASK-269) are a node flag.

## Goal

A roundabout is an editable object. Three phases, each merged on its own gates before the next starts.

**Phase 1, grid (`fixtures/projects/grid5x5.cityflows.json` and the test layouts).**
- Add as today, plus edit after creation:
  - drag handles on the ring for the radius, and on the centre to move it;
  - ring lanes 1 or 2;
  - entry and exit lanes per arm (1 or 2, never more than the arm road has);
  - a walk crossing per arm, on or off, set back one car length from the ring.
- Inspector section for a selected roundabout with these fields; edits are one undoable command each
  (an `editRoundabout` command, or more if cleaner), and round-trip through save and load.
- Remove: the junction left behind gives priority to the bigger road (class, then lanes) with yield on the minor arms;
  the junction inspector's control dropdown changes it afterwards. Keep TASK-059's restore of the original junction
  when one was stored, and use the priority rule when none was (imported rings).
- Traffic: entering vehicles give way to the ring; on a two-lane ring, vehicles pick the lane by exit (outer lane for
  the first exit, inner lane for later exits, leaving from the inner lane only to the next exit), as in the driving
  side's convention. The grid with a central roundabout (one and two lanes) drains with no gridlocks.

**Phase 2, real cities.**
- Recognise imported OSM rings by shape (a closed cycle of one-way roads tagged as a roundabout, legs attached at ring
  nodes) and let the tool select, edit and remove them. Adopting a ring happens on its first edit; bundled archives
  stay byte-identical until a user edits one.
- Test on Sindelfingen's A81 rings and a York mini-roundabout (editing a mini-roundabout may stay out: say so).

**Phase 3, adding in real cities.**
- Add at junctions with oblique arms, short legs and nearby junctions: clear error messages where it cannot fit,
  absorbing a short leg into the ring where the geometry allows.

Out of version 1: painted mini-roundabout editing, signalled roundabouts, turbo roundabouts.

## Scope

`src/editor/**`, `src/ui/tools/roundabout.tsx`, `src/ui/inspector/**`, `src/ui/toolbox.tsx`, `src/network/**`,
`src/sim/intersection.ts` and lane choice in `src/sim/**` as needed, `src/render/**` for handles and markings, tests,
e2e specs. Contract change authorised: extend `Node.roundabout` in `src/schema` (ring lanes, per-arm entry and exit
lanes, crossings) with a history migration, documented in `docs/architecture.md` section 6.

Out of scope: OSM edits, per-id curation, gate floors, `bench/traffic-baseline.json`, bundled archive rebuilds
(nothing in phase 2 needs a rebuild).

## Gates (each phase)

- Tests that fail without the change: command round trips, undo and redo, save and load, history migration.
- An e2e spec that exercises the tool workflow of the phase.
- Screenshots of each step in `docs/findings/2026-11-29-roundabouts/` (2D and 3D where it matters).
- Grid drain: one-lane and two-lane central roundabout, no gridlocks, report mean delay against the plain grid.
- Bundled cities byte-identical and their compiled graphs and state pins unchanged; if a sim change moves an imported
  roundabout's traffic, the traffic merge rule (Munich within 3%, full demand within 2% on seeds 1–5, Freiburg within
  5 s, drain, every showcase passes) and Heathrow peak / London City airside identical.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.
