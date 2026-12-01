# TASK-451 — Bus stops and bays imported (S3-1)

Status: approved by the owner 2026-11-30, choices as recommended.

## Finding

- `src/transit/bus-stops.ts` (TASK-421) reads stops from a parsed extract; nothing imports it. Ten cities: 868 mapped
  elements, 665 used, **388 stops** (`docs/findings/2026-11-30-bus-lines/README.md`): Heathrow 103, York 60, Lübeck
  50, Zurich 46, Boston 46, London City 28, Freiburg 20, Philadelphia 17, Munich 12, Sindelfingen 6.
- **Unused, with a reason:** Zurich 62 of 151 (22 cut off), Boston 42 of 91 (37 no road), Heathrow 26 of 172, Lübeck
  22 of 162.
- **Bays are hardly mapped.** The ten extracts hold three `bus_bay` tags (counted for this contract): York 2, Zurich
  1, all `right`. York drives on the left, so which direction its `right` serves needs the way's direction. The reader
  gives every stop `bay: { kind: 'lane' }`. With "a stop blocks the lane unless a bay is mapped" at least 385 of 388
  stops block a lane.
- **Depots are hardly mapped:** `industrial=bus_depot` once (London City), `industrial=depot` twice (Heathrow),
  `landuse=depot` once (Sindelfingen). Bus stations: Freiburg 1, Heathrow 2.
- The reader imports `importers/osm/parse`; the importer calling `src/transit` would turn the layers round, so it
  moves.
- The app has only the saved city, not the extract, so stops must be in the archives (or the city imported again).
- TASK-422 (the importer half behind a switch, stage plan) was not built; this package contains it.

## Goal

An imported city holds its bus stops (lane, position, bay, places, name, shelter, reason if unused); the map shows
them, a click explains them.

## Scope

In: `src/importers/osm/bus-stops.ts` (moved, with its test), `importers/osm/index.ts`, `src/render/bus-stops.ts`,
`src/render3d/bus-stops.ts` (new) and their wiring in both scenes, picking and `ui/layers.tsx`,
`ui/inspector/bus-stop.tsx` (new), `bench/bundled-cities.ts`, the ten archives and pins (phase 3),
`docs/architecture.md` 4, 11, 13, tests. Out: `src/sim/`, routing, demand, `importers/osm/rail.ts`, `tram-stops.ts`,
`strips.ts`, `lot-junctions.ts`; `src/transit/lines.ts` but its import; the airside lead's files and Boston's pinned
airside.

## Phases

1. **Reader in the importer, switch off.** Ids allocated last, as TASK-137's tram stops, so no existing id moves. Bays
   from `bus_bay` by the way's direction and the driving side. *Deliverable:* the stop table from the importer.
   *Gate:* TASK-421's counts; archives identical.
2. **Drawing and inspector.** Stop sign, shelter, bay outline in 2D and 3D; name, direction, bay, lines (empty before
   453), reason if unused. Unused stops in the debug layer only. *Gate:* screenshots of Freiburg, York, Heathrow and
   Zurich to the owner; `test:e2e:light` once.
3. **On, archives rebuilt once, with 453 P2.** *Gate:* each archive equals its old one but for `transit`, `nextId` and
   hashes of files; the state hash of 07:00 to 10:00 at 0.15, seed 1, equal in all ten; `test:city`; load time before
   and after (unknown, `bench/load-time.ts`).
4. **Counts for the owner, no change,** all unknown today, by one bench table: stops on a road with one lane in their
   direction; 12 m stands overlapping a kerb parking strip; stands over a zebra or rail crossing; stops within 15 m of
   a junction or on a junction group's inner road; stops in a lane wide enough to pass.

## Tests that fail without it

- `tests/importers/T451-bus-stops.test.ts`: "stop ids come after every existing id"; "an unused element is kept with
  its reason"; "a bay tagged right on a left-hand two-way road belongs to the other direction"; "a bus platform in
  `rail.platforms` is not counted twice".
- `tests/city/T451-stops.city.test.ts`: "the ten cities give TASK-421's counts"; "an archive differs only in transit
  and nextId".
- `tests/render/T451-bus-stops.test.ts`: "a sign stands on the kerb side, left in York"; "a bay outline lies beside
  the lane".
- `tests/e2e/T451-bus-stops.spec.ts` (light set): "selecting a stop shows its name and bay".

## Identical

Phases 1 and 2: archives, hashes, pixels of cities without stops. Phase 3: state hashes of all ten cities, every
existing id, every existing diagnostic, walk and road geometry.

## Risks

- **Left-hand traffic.** A wrong kerb side is silent, so the count test is per side. Heathrow already has 8 elements
  on the wrong side of the mapped lane.
- **Junction groups:** a stop on an inner road, or whose 12 m tail stands in the group, is refused with a reason;
  number unknown, phase 4.
- **Crossings:** a stand over a crossing is counted, not moved; 452 must not dwell there.
- **Live edits:** until 456 an edit to a stop's road may turn its lines off; the stop stays with a warning.
- **Respawn and trains:** not touched here.
- **Re-imports** give new ids; nothing in a saved project refers to the extract.
- Zurich's Rümlang (22 elements cut off) is an importer question and stays out.

## Owner decisions

| Question | Recommended |
|---|---|
| A bay only where mapped (3 in ten cities) | Yes now; inferring bays is its own contract, after phase 4's counts |
| Unused stops (TASK-420 question 16) | Kept with a reason, drawn in the debug layer, shown in the inspector |
| Archive rebuild | Once, shared with 453 P2 |
| Kerb parking under a stop's stand | Left as it is, reported; parking changes need your word |
| Stop signs visible by default | Yes; a layer switch |
| Bay places (questions 10, 13) | By length: one per 15 m, at least one; a lane stop one |

Parallel with: 452 P1-3, 454, 456 P1-2. Not with another importer package or an archive rebuild.
