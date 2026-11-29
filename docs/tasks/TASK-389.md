# TASK-389 — Roundabout tool: add, edit and remove, on the grid first, then real cities

Status: done 2026-11-29, all three phases merged: grid editing (handles, ring lanes, arm lanes and crossings, removal priority rule, two-lane lane choice); imported rings recognised by shape and adopted on first edit, refusals with messages, island masking; adding at real junctions with a live limit and auto-fit, short arms absorbed, compact one-lane rings from 13 m (14 of 641 tried junctions fit, from 2). Bundled cities identical.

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

## Result (Phase 3)

Built on the same branch after Phase 2 merged (`ea1e9d37`).

- **Fit and auto-fit.** `roundaboutFit` (`src/editor/commands/roundabout-fit.ts`) gives a
  junction's least radius and the largest radius that fits (0.5 m steps), and names what stops a
  larger one. The Roundabout tool shows this live: past the limit the dragged ring turns red over
  the largest ring that fits, and the sidebar says why (e.g. "25 m does not fit: max 12.5 m
  (building 16 m north-west). Release builds 12.5 m"). Releasing builds the largest ring that
  fits. Where none fits, the drag stays red and releasing shows the reason. `addRoundabout` and
  rebuilds refuse with the same reason and the largest radius that fits.
- **Rules a ring must pass** (each refusal names its reason):
  - each approach is long enough (split at 2r, 15 m beyond it);
  - no building within the carriageway plus a 1.5 m kerb;
  - no building beside the leg corridors (from the ring to each seam);
  - no rail or tram track at the junction's grade within that reach;
  - no two roads in one direction along one bearing;
  - 8 m of ring between neighbouring arms' legs.
- **Short arms.**
  - A short arm whose far end is a simple junction is absorbed: at most two other arms, not
    signalised, grouped or a ring, standing 5 m inside the seams. Its roads become arms of the
    ring. Signalised junctions and junction groups still refuse.
  - A short stub to a dead end stays whole as its own leg.
  - Absorbed junctions are not restored on removal (the junction left is at the centre).
- **Oblique arms.** Legs lean off their own arm's bearing, less where a neighbour is close (down to
  the 8 m spacing). Merging two junctions by dragging over both is not done: absorption covers a
  junction on a short arm, and a free merge of two junctions is out of this version.
- **Compact rings.** Down to 13 m outer radius (11.25 m centreline) where no arm is a motorway or
  trunk road; 20 m otherwise. A compact ring has one lane (a second is refused), 15 m legs with
  10 m of approach beyond (so the set-back crossing fits), and a mountable apron drawn as a band of
  setts.
- **Lead review fixes.**
  - Ring roads never take a default crossing (the shape rule missed rings with a near-tangent leg);
    a mapped crossing over a ring is crossed unmarked and not painted.
  - Place tints and land use stop at the ring and island.
  - Trees and lamps on the ring, apron or legs go.
  - Roadside strips on relaid roads go with a warning.
  - The grey wedge north-west of Philadelphia n:514 is a mapped pedestrian area, not the old
    junction's surface.
- **Performance.** `relocateConnectors` compiles only the lanes (no rail, airside or walk graph),
  and the builder relocates connectors only where one stands on a road it changes; it no longer
  compiles to rank the approaches. An add at Freiburg n:204 dropped from 4.6 s to 2.6 s: 1.0 s for
  the command plus 1.5 s for the editor's own commit compile, which is not changed. A rebuild of
  Sindelfingen r:191 (Phase 2) takes 6.8 s.
- **Tests.** `tests/editor/T12-roundabout-fit.test.ts` covers the fit and its limits, compact
  rings, absorption and the signalised refusal, tracks, and real junctions. The e2e
  `tests/e2e/roundabout-fit.spec.ts` (light set) covers the live limit and auto-fit, and a compact
  ring.
- **Screenshots.** 27–36 in `docs/findings/2026-11-29-roundabouts/`.

Junctions tried: every node with three or more arms, at grade, not in a junction group or on a
ring, without motorway, trunk, ramp or service arms. "Before" is Phase 2's tool at 20 m; "after"
is `roundaboutFit`, and every fit was built.

| city | tried | fit before | fit after | main refusals after (reason at the smallest ring) |
| --- | --- | --- | --- | --- |
| Freiburg | 49 | 0 | 0 | 21 building, 9 absorbed junction's arms too short, 8 junction outside the seams, 7 signalised junction on a short arm, 3 junction group |
| Munich | 57 | 0 | 2 | 35 building, 10 junction outside the seams, 5 junction group, 2 dead end, 1 signalised |
| York | 146 | 0 | 0 | 51 junction outside the seams, 27 building, 26 absorbed arms too short, 15 junction group, 13 signalised, 12 dead end |
| Philadelphia | 159 | 0 | 4 | 71 building, 49 junction outside the seams, 8 absorbed arms too short, 7 signalised, 6 building beside legs |
| Lübeck | 150 | 0 | 2 | 78 building, 34 junction outside the seams, 14 absorbed arms too short, 9 junction group, 5 signalised |
| Sindelfingen | 80 | 2 | 6 | 19 junction outside the seams, 13 absorbed arms too short, 12 junction of 4 arms, 10 building, 7 sharp angle |
| all | 641 | 2 | 14 | |

The three requested cities are dense old centres: buildings stand closer than a compact ring
needs (outer edge plus kerb, 14.75 m at the minimum), and blocks are shorter than a ring's
approaches. Fits after: Munich n:238 (17 m, a dead-end stub kept whole) and n:504 (12.5 m);
Philadelphia n:514, n:692, n:693, n:895; Lübeck n:511 and n:1286 (absorbs n:16); Sindelfingen n:48,
n:205, n:628, n:658, n:1034 (52.5 m, absorbs three junctions) and n:1102 (absorbs n:167). With the
first 10 m compact legs York n:688 and n:1474 also fitted; 15 m legs (so arms keep their
crossings) and the leg clearance rule took them out.
