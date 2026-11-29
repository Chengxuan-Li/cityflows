# TASK-397 — Mini-roundabouts: vehicles drive round the island, not across it

Status: merged 2026-11-29 (Claude): paths at mini-roundabouts go round the island (clockwise in left-hand traffic); conflicts follow. York, London City, Heathrow landside and Freiburg (one mini) moved: Freiburg 59.22 to 60.26 s, others within 0.4 s, all showcases pass; Munich and cities without minis identical; airside identical.

## Finding (TASK-395)

Mini-roundabouts (TASK-269 imported, TASK-395 added) are drawn with an island or painted circle, but vehicles still
take the junction's straight movement paths across it. At a real mini-roundabout cars pass the island on the driving
side's circulating side (anticlockwise in right-hand traffic, clockwise in left-hand traffic); only long vehicles may
overrun a traversable island (FGSV Merkblatt für die Anlage von Kreisverkehren, 2006; DMRB CD 116, mini-roundabouts).

## Goal

At a mini-roundabout node, every movement's path goes round the island on the circulating side: right turns (left in
left-hand traffic) stay a short arc outside the island; through and other turns swing round it; U-turns go round it.
Paths keep the existing lane endpoints. One rule for all styles: cars, vans and bikes go round; trucks and buses may
overrun the island. Conflict areas between movements follow the new paths, so give-way still works.

## Scope

`src/network/**` (movement geometry at mini-roundabout nodes), `src/sim/**` only as the paths need, `src/render/**`
if drawn paths need it, tests. Out of scope: OSM edits, per-id curation, gate floors, `bench/traffic-baseline.json`,
signal programs, ring roundabouts.

## Gates

- A test that fails without the change: path points stay outside the island radius for cars at a synthetic mini, for
  both driving sides.
- Screenshots in `docs/findings/2026-11-29-mini-paths/` (before and after, 2D and 3D, traffic at York n:21 added and an
  imported York mini).
- Cities with imported minis (York, London City, others found) re-pinned where paths move; traffic merge rule against
  main (Munich within 3% on seeds 1–12 × 4 configurations, full demand within 2% on the mean of seeds 1–5, Freiburg
  within 5 s, drain, every showcase passes); cities without minis identical; Heathrow peak and London City airside
  identical or not worse.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.

## Result

Built on branch `task/397-mini-paths` (Claude subagent, 2026-11-29). Passes the gates.

- **Rule** (`network/movements.ts` `miniRoundaboutPaths`, architecture 5.2). At a mini-roundabout node
  every movement passes the island on the circulating side (clockwise under left-hand traffic,
  anticlockwise under right-hand; FGSV Merkblatt für die Anlage von Kreisverkehren, 2006; DMRB CD 116).
  A path that already keeps 1 m off the island and sweeps round it in that sense stays: near-side
  turns at the corner (left in the UK, right in Germany). Every other path, and every U-turn, leaves
  its lane end on the lane's tangent, joins a circle round the island an eighth of a turn round
  (half the sweep on a shorter one), follows it, and leaves it an eighth of a turn before its exit
  lane, joining that lane on its tangent: through traffic swings round, the turn across the flow
  goes three quarters round. Lane ends stay. One path for every class: trucks and buses follow it
  too and may overrun the traversable island with their bodies (per-class paths would need more
  than one polyline per movement, a contract change). The node's conflicts and zones are computed
  again on the new paths, so give-way works on them; the sim rule is TASK-269's, unchanged.
- **Circle** (`network/junctions.ts` `miniRoundaboutCircle`, the same under every marking theme, since
  compile is display-independent: V114). TASK-395's island (the junction's carriageway circle less
  4.5 m each side, or 35% of it, 8–22 m across), now ending 1.5 m short of the nearest lane end at
  the node (Heathrow n:4104's 12.5 m island lay over lane ends 5 m from its centre); where no island
  fits, TASK-269's disc. Cars circulate at `pathM`, midway across the carriageway round it, at least
  1 m (half a car's width and 0.1 m) off it and 0.5 m inside the nearest lane end. The renderer draws
  from the same function (`miniRoundaboutStyle`): the UK theme keeps its painted disc and arrows
  (cars circle just outside the arrows), other themes the island; no shipped drawing changes (the cap
  bites only at Heathrow, drawn under `uk`). The junction polygon keeps the straight paths' shape, so
  the island it holds does not move.

| city | minis (compiled) | paths moved | compiled graph |
| --- | --- | --- | --- |
| York | 2 (n:209 island-size, n:319 disc) | yes | differs |
| London City | 3 (n:116, n:371, n:372) | yes | differs (re-pinned) |
| Heathrow | 20 (landside) | yes | differs (re-pinned) |
| Freiburg | 1 (n:347) | yes | differs (state re-pinned) |
| Zurich | 0 (its one OSM mini is outside the build) | no | identical |
| Munich (bundled and the traffic tier's bbox import), Sindelfingen, Philadelphia, Lübeck, Boston | 0 | no | identical |

**Traffic merge rule.** Munich has no mini-roundabout: its compiled graphs (bundled archive and the
bbox import the seed reports and full-demand runs use) are byte-identical to main's and no simulation
code changed, so Munich's 48 light runs (seeds 1–12 × actuated/fixed × choice on/off) and the
full-demand means (seeds 1–5) are identical by construction (0.00%; drain as on main). The same holds
for the showcases of Munich, Sindelfingen, Philadelphia, Lübeck, Zurich and Boston. Measured where
paths move, showcase morning (0.15, mode choice on, 07:00–10:00):

| city | mean delay main → branch | completed | gridlocks | stalled | no route | parking fails / local arrivals | worst visit | showcase |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Freiburg (gate: within 5 s) | 59.22 → 60.26 s (+1.04 s) | 1,530 → 1,528 | 0 | 0 | 0 | 0 / 1,042 | 144.1 s r:904 (143.7) | pass |
| York | 88.09 → 87.69 s | 1,807 → 1,806 | 0 | 0 | 0 | 25 / 1,545 | 141.9 s r:3109 (same) | pass |
| London City | 238.33 → 238.35 s | 1,936 → 1,936 | 0 | 0 | 0 | 0 / 1,340 | 643.5 s r:1007 (same) | pass |
| Heathrow (landside) | 130.94 → 131.27 s | 4,202 → 4,200 | 0 | 0 | 0 | 36 / 3,072 | 179.6 s r:9096 (164.1 r:5060) | pass |
| York with n:21 made a mini (TASK-395's check) | 88.06 → 89.57 s | 1,808 → 1,806 | 0 | 0 | 0 | | | |

**Airside** (`bench/airside-delay.ts`, seed 1, `--checks`): Heathrow 06:00–08:00 155 completed / 4
go-arounds / 0 overlaps / 0 real runway conflicts on both; London City 150 / 0 / 0 / 0 on both; the
whole reports are identical to main's apart from wall time.

- **Tests.** `tests/network/mini-roundabout-paths.test.ts`: the grid's centre made a mini-roundabout,
  under right-hand traffic and mirrored under left-hand: every car path stays at least the island
  radius plus 0.9 m off the centre and sweeps round it in the circulating sense, lane ends kept,
  through traffic swings round and the turn across the flow goes over half round, and the node's
  conflicts are exactly the crossing or same-exit pairs of the new paths with zones on them. It
  fails on main (a path 1.35 m from the centre against 6.56 m needed).
- **Re-pins.** Freiburg's showcase-morning state (`tests/city/freiburg.city.test.ts`, 2977102306 to
  984432786); London City's and Heathrow's compiled graphs and first-minute states
  (`tests/traffic/bundled-airport-load.test.ts`; loaded states and flight boards unchanged). No archive,
  extract or bench file changed; the other airport pins (Zurich, Boston) and every other city pin hold.
- **Screenshots** (`docs/findings/2026-11-29-mini-paths/`, before on main, after on the branch, York
  under its UK theme; the debug view pairs are the proof of the paths): 01a–c and 02 York n:209
  (imported) with a car in the junction, 2D frames 0.4 s apart and 3D, before; 03a–c and 04 York n:21
  made a mini with the Roundabout tool's command, before; 05a–c, 06, 07a–c, 08 the same after (07: a
  vehicle circling the east side of the disc); 09 and 10 the debug view "Lanes and movements" at n:209
  and n:21 before (paths straight across the disc); 11 and 12 after (paths round it, clockwise).
- **Extra files** beyond the contract's scope: `docs/architecture.md` (5.2 and the TASK-395 bullet in
  section 6 describe the rule).
- **Not done.** Per-class paths (trucks and buses take the cars' path; their bodies may cross the
  island). At a large junction whose nearest lane end is close to the centre (Heathrow n:4104) every
  path circles at that lane end's radius, tighter than the junction allows elsewhere.
- **Tiers** (origin/main unchanged at `2316e922`, so nothing to merge): `npm run check` 318 files
  passed, 1 skipped (2,305 tests passed, 2 skipped; build done); `test:city` 77 files passed (300
  tests, 1 skipped); `test:traffic:light` 2 files passed (5 tests, 1 expected fail); `test:e2e:light`
  66 passed (port 5395); `mini-roundabout.spec.ts` and `mini-roundabout-york.spec.ts` 2 passed;
  `bundled-airport-load.test.ts` 4 passed.
