# TASK-395 — Roundabout tool: painted mini-roundabouts where a ring does not fit

Status: merged 2026-11-29 (Claude): add, remove and convert mini-roundabouts (imported ones too); the ring refusal offers "Mini-roundabout instead"; island (de/ch/us) or painted circle (gb); of 641 tried junctions 14 take a ring, 547 a mini, 80 neither. York n:21 and Freiburg n:336 drain in the showcase morning; bundled cities identical.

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

## Result

Built on branch `task/395-mini-roundabouts` (Claude subagent, 2026-11-29).

- **No schema change.** An edited mini-roundabout is TASK-269's node flag (`MINI_ROUNDABOUT` in
  `Provenance.inferred` on a `yield` node), which expresses every edit; `isMiniRoundabout`
  (`network/junctions.ts`) reads it, and a ring's center keeping the flag of the mini it replaced
  is not one. One command kind is added to the editing API (`src/schema/history.ts`, not
  persisted: history stores patches): `addMiniRoundabout` by node, ring center or ring road.
  Architecture section 6 documents it.
- **Commands** (`editor/commands/roundabout.ts`), each one undoable patch that survives save and load:
  - `addMiniRoundabout` at a junction: the flag, `yield` with every entry minor, no signal, turn
    rules kept, no road built or moved. On a ring (recorded or imported) it removes the ring first,
    in the same patch (the ring's stored junction, else TASK-389's priority rule).
  - `removeRoundabout` on a mini-roundabout's node: the flag goes and the junction gives priority
    to the bigger road (class, then lanes), yield on the minor arms, turn rules kept. Works on
    imported ones (York n:209 and n:319, London City n:116, n:371, n:372, Freiburg n:347).
  - `addRoundabout` at a mini-roundabout builds a ring (where one fits) whose stored junction is
    the mini, so removing the ring gives the mini back.
- **Fit** (`miniFit`, `roundabout-fit.ts`): three or four arms; none a motorway, trunk road or ramp;
  at most two lanes a direction (a lead default: ordinary streets); every arm at most 50 km/h
  (FGSV Merkblatt, the Minikreisverkehr is a built-up-area junction), 30 mph under the `uk` theme
  (DMRB CD 116); no rail or tram track within 10 m at its grade; not in a junction group (the
  message says to take it out) and not on a ring. Nothing is built, so buildings and arm lengths do
  not limit it.
- **Tool and inspector.** A drag where no ring fits ends with the refusal kept in the sidebar and
  one button, "Mini-roundabout instead" (or why no mini fits either); a ring is still built
  wherever one fits. A click on a mini-roundabout's centre (shown as a handle) removes it; a drag
  from it sizes a ring. The junction inspector has "Make mini-roundabout" (disabled with the
  reason); a mini-roundabout's inspector shows its style and size, "Make a 20 m ring" (or the
  largest that fits; disabled with the reason) and "Remove mini-roundabout"; the ring inspector
  has "Make mini-roundabout".
- **Drawing** (`render/marking-geometry.ts` `miniRoundaboutStyle`, 2D and 3D from the same shapes),
  by marking theme: `uk` keeps TASK-269's painted white circle (at most 4 m) and its clockwise
  arrows. Elsewhere a traversable island: a light kerb ring, setts lighter than the asphalt and
  rings of sett courses, in the largest circle round the node on the junction's own carriageway
  (junction polygon and road corridors, every 5 degrees, at most 22 m): the circle less 4.5 m of
  carriageway each side (13–22 m, FGSV), or 35% of it on a smaller box (lead's review: a German
  Minikreisel must read as an island; real German junctions mostly give 9–13 m), and under 8 m
  the painted circle. York's two imported minis draw an island and a disc under the `de` theme.
- **Traffic.** Unchanged sim rule (TASK-269: one priority, the side the circulating traffic comes
  from first). Showcase morning (0.15, mode choice on, 07:00–10:00) with a mini-roundabout added:

| city | junction | mean delay before → after | gridlocks | stalled | no route | worst visit (any road) | worst wait on an entry | passes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| York | n:21, signalised (Station Road / Rougier Street) | 88.1 → 88.1 s | 0 | 0 | 0 | 142 s (r:3109, as before) | 0.1 s | 365 |
| Freiburg | n:336, priority (Belfortstraße / Moltkestraße) | 59.2 → 60.4 s | 0 | 0 | 0 | 144 s (r:904, as before) | 6.7 s | 367 |

Fit over TASK-389's 641 junctions (ring first where one fits, else a mini-roundabout):

| city | tried | ring | mini-roundabout | nothing (reasons) |
| --- | --- | --- | --- | --- |
| Freiburg | 49 | 0 | 37 | 12 (7 tram tracks, 5 over two lanes) |
| Munich | 57 | 2 | 52 | 3 (2 tram tracks, 1 over two lanes) |
| York | 146 | 0 | 144 | 2 (over two lanes) |
| Philadelphia | 159 | 4 | 111 | 44 (40 over two lanes, 3 over 50 km/h, 1 five arms) |
| Lübeck | 150 | 2 | 145 | 3 (2 over 50 km/h, 1 over two lanes) |
| Sindelfingen | 80 | 6 | 58 | 16 (9 over two lanes, 7 rail tracks) |
| all | 641 | 14 | 547 | 80 |

Of the 547 the base geometry draws 93 as islands under their theme (3 Freiburg, 11 Munich, 45
Philadelphia, 26 Lübeck, 8 Sindelfingen; York is `uk`: all painted circles).

- **Tests.** `tests/editor/T12-mini-roundabout.test.ts`: add (signal replaced, every entry minor,
  priorities 0, no road touched), undo and redo, save and load, removal (priority rule, turn rules
  kept), mini to ring and back (ring removal gives the mini back; `addMiniRoundabout` on a ring),
  refusals (two arms, 60 km/h, 40 mph under `uk`, three lanes, trunk, tram track, junction group),
  York's imported n:209 removed and added back. `tests/importers/mini-roundabouts.test.ts` checks
  the island and disc styles. E2E: `tests/e2e/mini-roundabout.spec.ts` (light set: on the grid a
  52 m ring at n:13 leaves n:8 no ring; the refusal offers the mini, one click adds it, undo, redo,
  a click on its centre removes it) and `tests/e2e/mini-roundabout-york.spec.ts` (full suite: York
  n:688 refusal offers the mini; the imported n:209 removed with one click, undone).
- **Screenshots** (`docs/findings/2026-11-29-mini-roundabouts/`): 01 Freiburg n:336 before; 02a the
  drag refused (building 11 m south-east); 02b the refusal offering "Mini-roundabout instead"; 03 the
  German-style island added (2D); 04 its inspector; 05 the same in 3D; 06 York n:21 (signalised)
  before; 07 the UK painted mini added from the junction inspector (the signal heads left belong to
  the separate signalised junctions n:441 and n:1582); 08 in 3D; 09 and 10 traffic through it at
  about 08:00 (2D, 3D); 11 York's imported n:209 with its centre handle; 12 after one click removed it.
- **Bundled cities.** No archive, extract or bench file changed (`git diff origin/main -- fixtures
  bench` is empty). `compile` reads the flag through `isMiniRoundabout`, identical for every
  shipped node (no shipped ring center is `yield`); the bundled-city staleness tests, compiled
  graph and state pins pass unchanged in `npm run check` and `test:city`.
- **Extra files** beyond the contract's scope, needed to wire the feature in: `src/schema/history.ts`
  (the command kind), `src/ui/store.ts` and `src/ui/sidebar.tsx` (the refusal's offer),
  `playwright.config.ts` (light set), `docs/architecture.md` section 6.
- **Not done.** Double mini-roundabouts and offset (non-centred) minis at T-junctions; a mini's island
  is drawn but does not change the movement paths (cars cross it as at TASK-269's minis). Selecting a
  junction under a place's 6 m pick circle stays hard (existing picking order), so the screenshot
  script clicks beside such points.
- **Tiers** (on main `73e5abb5` merged in): `npm run check` 317 files passed, 1 skipped (2,303 tests,
  build done); `test:city` 77 files passed (300 tests, 1 skipped); `test:traffic:light` 2 files
  passed (5 tests, 1 expected fail); `test:e2e:light` 66 passed (port 5395); the York spec passed.
