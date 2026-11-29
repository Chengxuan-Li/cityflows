# TASK-389 — Roundabout tool: add, edit and remove, on the grid first, then real cities

Status: Phase 1 merged 2026-11-29 (grid: handles, ring lanes, arm lanes and crossings, removal priority rule, two-lane lane choice; bundled cities identical); Phase 2 running (Claude subagent). Base: main `c92e92b8`. Owner priority (ahead of the Munich follow-up);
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

## Result (Phase 1)

Built on branch `task/389-roundabout-tool` (Claude subagent, 2026-11-29).

- **Command.** `editRoundabout { nodeId, radiusM?, pos?, ringLanes?, arm?: { roadId, entryLanes?,
  exitLanes?, crossing? } }`, one undoable patch per edit (`src/editor/commands/roundabout.ts`).
  Lanes and crossings edit the ring roads and legs in place; radius and centre rebuild the ring
  (removal, junction moved, new ring) and each new arm takes the settings of the old arm nearest
  its bearing. `roundaboutLayout` reads radius, ring lanes and arms for the inspector.
- **Schema.** `Node.roundabout` keeps `{ radiusM, ringRoads, restore }`; the edited settings are
  the roads' own (ring road lanes, leg lanes, the legs' `crossings` override at the ring), so
  nothing is stored twice and old files load unchanged. `restore` became optional (removal without
  it gives priority to the bigger road, class then lanes, yield on the minor arms); history
  patches now parse a node as the legacy TASK-059 snapshot first, which the optional `restore`
  would otherwise have swallowed (the v1 history test fails without it). Architecture section 6
  updated.
- **Geometry.** Legs keep the approach's lane offset, side by side from the seam: the seam is a
  plain continuation (no outline, no crossing) and splitter islands appear between entry and exit.
  Each arm's crossing stands `RING_SETBACK_M` = 6.5 m (a car and its gap) from the ring on both
  legs (`src/network/crossings.ts`). Ring roads of editable roundabouts are flagged
  `CRoad.roundaboutRing` and carry no name label.
- **Traffic.** Entries keep yielding to the ring. Two-lane ring lane pairs as on a spiral-marked
  roundabout: a one-lane entry feeds both lanes, two entry lanes feed outer and inner in order,
  every exit leaves from the outer lane (which ends there), the inner lane moves out at the last
  ring node before an exit. Routing then picks the outer lane for the first exit and the inner
  lane for later exits (the drain test checks every two-lane pass is `0…01`). No sim code changed.
- **UI.** Centre and ring handles in the Select tool (selected roundabout) and the Roundabout tool
  (all roundabouts; a click on the centre still removes it); inspector section with radius, ring
  lanes, per-arm entry/exit lanes and crossing, and Remove (`src/ui/inspector/roundabout.tsx`).
- **Tests.** `tests/editor/T12-roundabout.test.ts` (each edit undo/redo and save/load, two-lane
  lane pairs, priority removal, v1 project edited then removed, rejections);
  `tests/sim/T12-roundabout-drain.test.ts`; e2e `tests/e2e/roundabout-edit.spec.ts` (light set).
- **Screenshots.** `docs/findings/2026-11-29-roundabouts/01`–`14`.

Grid drain, central roundabout r 25 m, 12 OD pairs between the four edge midpoints over 30 min
(per pair 40 / 160 / 240 trips = 960 / 3,840 / 5,760 veh/h offered); queue = stopped cars in the
central block's approach, worst = longest time one car spent in it:

| demand | layout | done | gridlocks | mean delay | max queue N E S W | worst visit s N E S W |
| --- | --- | --- | --- | --- | --- | --- |
| 40 | plain (signal) | 480/480 | 0 | 32.3 s | 3 4 4 4 | 95 95 100 95 |
| 40 | one lane | 480/480 | 0 | 15.4 s | 0 0 0 1 | 5 5 5 10 |
| 40 | two lanes | 480/480 | 0 | 15.9 s | 0 0 0 0 | 10 5 10 10 |
| 160 | plain | 1920/1920 | 0 | 44.6 s | 15 15 17 27 | 100 100 95 200 |
| 160 | one lane | 1920/1920 | 0 | 112.8 s | 23 22 23 23 | 635 645 685 650 |
| 160 | two lanes | 1920/1920 | 0 | 22.7 s | 1 2 1 2 | 15 20 15 15 |
| 240 | plain | 2880/2880 | 0 | 123.7 s | 29 28 28 30 | 190 200 190 195 |
| 240 | one lane | 2880/2880 | 0 | 488.5 s | 23 23 23 23 | 2225 2745 2260 2210 |
| 240 | two lanes | 2880/2880 | 0 | 130.6 s | 12 13 14 13 | 315 200 605 355 |

A queue of 23 fills the block (it spills back past the next junction). At 160 per pair each entry
gets about 960 veh/h against a similar circulating flow, where a real single-lane roundabout takes
about 430 veh/h (HCM 2010, c = 1130·e^(−0.001·v_c)): the single-lane ring is the bottleneck because
the demand is heavy, and the second lane removes it. With no circulating flow (one west-to-east
stream) a one-lane entry passed 1,536 veh/h and the two-lane approach 1,614 veh/h, both limited by
the origins, not below the 1,200–1,400 veh/h reference: if anything the sim's entries are generous,
since a yielding car with nobody to give way to follows at its car-following headway (about 2.3 s)
rather than a roundabout follow-up headway of 2.6–3.2 s.

For Phase 2: imported rings have no centre node, so adoption must create one (and a record without
`restore`, which removal now handles). A pre-existing renderer glitch (also on `main`): the
central island's kerb shows one short gap on some rings.

## Result (Phase 2)

Built on the same branch after Phase 1 merged (`980a8516`).

- **Recognition.** `importedRings` finds an OSM ring by shape (roads keep no tags): a closed cycle
  of three or more one-way roads, each continuing into the next within 30 degrees, nodes between r
  and 2r of their centroid, r at most 100 m. Sindelfingen: its seven `junction=roundabout` ways
  make four rings (r:120, r:191, r:212, r:1068), all one-lane; York: one (the `service` ring
  r:218/220/221); the grid: none.
- **Adoption.** `editRoundabout` / `removeRoundabout` take `{ nodeId }` or `{ ringRoadId }`. The
  first edit adopts the ring in the same undoable patch: a center node at the area centroid, joined
  to no road, record `{ radiusM, ringRoads }` without `restore`. Selecting a ring road or showing
  its handles reads the ring and changes nothing.
- **Real-ring cases.**
  - Oblique, unequal and one-way arms (entry-only or exit-only), and two-way streets meeting the
    ring at one node: arms are paired by their far node and described per leg. An imported leg that
    ends at a junction is the approach itself, so its lanes can shrink but not grow.
  - Rings with two lanes already, or on part of the ring: ring lanes read as the most lanes on
    the ring and stay as mapped through other edits; setting ring lanes sets 1 or 2 on all of it.
  - Motorway, trunk or ramp arms: no crossing (refused, and the checkbox is disabled).
  - Signalised entries: kept on lane edits; removal makes a generated signal program.
  - Mapped crossings: a crossing toggle is the legs' override, as in the junction inspector; a
    mapped crossing node nearer than the 6.5 m set-back keeps its mapped place, and its walk link
    stays when the stripes are turned off.
  - Sindelfingen has no ring with a signalised or motorway-ramp arm (all arms are residential or
    service, controls yield or uncontrolled), so those two are covered by unit tests on a modified
    copy, not by a screenshot.
- **Refusals** (the edit is not applied, the message says why):
  - two ring lanes under 10 m radius;
  - a move or resize of a ring under 20 m;
  - a rebuild without enough approach (names the road and length);
  - any built ring whose carriageway and 1.5 m kerb would reach a building (names distance and
    side);
  - a crossing on a motorway, trunk or ramp arm.

  On Sindelfingen every radius or centre edit is refused by one of these: r:191 by a building
  23 m north-east, the others by short arms. Ring lanes, arm lanes, crossings and removal all
  apply.
- **Lead notes.**
  - A rebuilt imported ring keeps its class, speed, access and name. The circle markers in the
    first 25 m shot were access signs: r:191 is `access=private` and the rebuilt ring was not, so
    every leg showed a sign. They were not diagnostics.
  - The renderer cuts land-use and green areas away under an editable roundabout's ring and island
    (`src/render/islands.ts`, 2D and 3D; shipped rings are not recorded, so they draw as before).
- **Warnings.** On the real rings, "too short for setbacks" warnings are already on the shipped
  arcs (r:193, r:216, r:218, r:120, r:1236): imported geometry, not an edit, so listed only. Two
  ring lanes add `reference_eased` info notes (curves eased by under 0.1 m). The island kerb gap
  does not show on the edited Sindelfingen rings.
- **York mini-roundabouts** (n:209, n:319): nodes, not rings. The Roundabout tool refuses to build
  over n:209 (a 20 m ring would run into a building 14 m north). Editing a painted mini stays out
  of version 1.
- **Tests.** `tests/editor/T12-imported-roundabouts.test.ts`, `src/render/islands.test.ts`, and
  e2e `tests/e2e/roundabout-imported.spec.ts` (full suite, not light: it loads Sindelfingen).
- **Screenshots.** 15–26 in `docs/findings/2026-11-29-roundabouts/` (19 and 20 replaced after the
  lead's review: the building refusal, and r:191 with two lanes in 3D).
