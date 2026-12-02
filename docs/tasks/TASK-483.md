# TASK-483 — Finding things by name or place (S2-2)

Status: draft for the owner, 2026-12-02. Not approved. Size S. Needs nothing. Parallel with 482 and 484.

## Finding (read at `337bca10`)

- **Commands take ids** (`r:12`, `n:40`, `p:7`; `schema/history.ts:60-208`). A model has street names, places and points,
  not ids, and a city is too large to read: Freiburg's `City` is 5.3 MB of JSON.
- **What names exist.** Roads carry `name` and `streetGroupId` (`schema/city.ts:110-111`) and `provenance.osmIds`
  (`:28`). Freiburg: 776 of 1,017 roads named, 71 distinct names; all 1,017 carry OSM ids, 726 distinct ways (an OSM way
  becomes several roads; 25 roads hold more than one way). Places carry `name` and `kind` (`:155-168`), but the names are
  mostly kinds: of 131 places, 47 are "Homes", 32 "Workplaces", 21 "parking", 10 "Gateway"; 11 have a real name
  ("Rathaus", "Freiburg (Breisgau) Hauptbahnhof"). Transit stops carry names (TASK-451, 456). `town` and `grid5x5` have no
  road names; generated cities have invented two-part names (`citygen/names.ts:4`).
- **No finder exists.** The command menu (`ui/command-menu.tsx:98`) searches app commands, not the city. Picking is in
  `render/picking.ts:41` (render layer; core cannot import it). The compiled city has a lane index, `laneSpatial`
  (`network/types.ts:74`), already used outside render (`network/walk.ts:1278`).
- **Places on Earth.** `localToLonLat` and `lonLatToLocal` (`geo/projection.ts:30`, `:36`) convert with `city.geo`; `town`
  and `grid5x5` have no `geo`.
- **Locale.** `localeCompare` without a locale already makes 38 orders depend on the process (TASK-461 finding); a finder
  must not add to them.

## Goal

A pure function that answers "which element is meant" in one call with a short, ordered answer: by street name, by the
junction of two streets, by OSM id, by place name or kind, by a point (lon/lat or local metres) with a radius, and by id.
Each hit is a summary of a few hundred bytes, never the element's full JSON.

## Scope

In: `src/editor/find.ts` (new; `editor` may import `network` and `geo`), `src/editor/describe.ts` (new: the summary of one
element), tests. Out: the UI (a search field is not part of this package), the schema, the importer, `render/picking.ts`.

Queries and answers:

| Query | Answer, in this order |
| --- | --- |
| `{ street: 'Bertoldstraße' }` | the street's roads grouped by `streetGroupId`, then by connected chains, west to east |
| `{ junction: ['Bertoldstraße', 'Rotteckring'] }` | nodes (or junction groups) where roads of both names meet |
| `{ osm: 123456 }` | roads, nodes and places whose `provenance.osmIds` hold it |
| `{ place: 'Rathaus' }` or `{ placeKind: 'station' }` | places, nearest the city centre first |
| `{ near: { lon, lat } or { x, y }, radiusM, kinds? }` | roads, nodes, places, stops by distance |
| `{ id: 'r:12' }` | that element |

A road summary: id, name, class, length, lanes per direction, speed limit, one-way, ends (node ids and their control),
centre (lon/lat when `geo` exists), OSM ids. A node summary: id, control, arms (road ids, names, bearings rounded to 5
degrees), junction group. A place summary: id, name, kind, residents, jobs, nearest named road. At most 20 hits, with the
total count and the rule that ordered them.

Name matching: Unicode NFD, marks removed, `toLowerCase()` (locale-free), `ß` to `ss`, then exact, prefix, substring, in that
order. No match returns `{ ok: false, code: 'no_match', suggestions }`: up to five names sharing the longest prefix. Ties
break by id, never by `localeCompare`.

## Phases

1. **Find and describe.** All queries above on bundled and generated cities. *Deliverable:* the functions and a table of
   ten queries on Freiburg with their answers. *Gate:* the same answers in two processes and under two default locales
   (en-US, da-DK); every answer under 4 KB as JSON; under 50 ms a query on Freiburg after the first.

## Tests that fail without it

- `src/editor/find.test.ts` (unit, `grid5x5` and a hand-made city with names): "street by folded name, prefix and substring";
  "junction of two named streets is their shared node"; "no match gives suggestions"; "near returns by distance, ties by id";
  "no `localeCompare` in the result order" (two locales).
- `tests/editor/T483-find.city.test.ts` (Freiburg): "Bertoldstraße's roads form chains"; "the Hauptbahnhof is found by name and
  by kind"; "an OSM way id returns all its roads".

## Identical

Everything: new functions, not called by the app.

## Risks

- **Ambiguity.** One name can be two streets (two chains far apart); the answer lists both chains, and the agent picks.
- **Generic place names** make `place` weak on real cities; `placeKind` with `near` is the way in.
- OSM ids identify the source way, not a road: a way split in five gives five roads.

## Owner decisions

| Question | Recommended | Why |
| --- | --- | --- |
| 1. Where | `src/editor/find.ts` | It serves the command layer; no new layer or dependency |
| 2. Fuzzy matching | None: folded exact, prefix, substring, then suggestions | Predictable for a model; edit distance picks wrong streets confidently |
| 3. Hits per answer | 20, with the total | Fits a tool reply; the agent narrows by `near` |
| 4. Coordinates | lon/lat in and out when the city has `geo`, local metres always | Models know lon/lat; generated and fixture cities also have metres |
| 5. Junction groups | A junction answer names the group and its member nodes | Signals and controls apply to the group (architecture 6) |

Not known: how often real street names repeat in one city (none checked beyond Freiburg); the cost of `near` on Heathrow.

Transit and generated cities: stops and lines (451, 453, 456) are found by name like places; generated cities' invented
names (461) need no special case.

Parallel with: 482, 484. Feeds 485 (`find`, `describe` tools) and 487.
