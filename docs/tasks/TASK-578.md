# TASK-578: Trains and trams run the whole day in the A2 tiled view, from the real timetable

Owner's request for the Frankfurt Rhine-Main tiled view (`?city=a2&tiled`), round 2 (2026-12-26).

## Problem

- **The tiled view has no trains.** It draws the rail, the stations and their boards, but nothing runs on them (D37, D45); the boards' text is fixed at 07:50 from the synthetic timetable of each unit alone.
- **The rail is not joined across the units.** `bench/a2-import.ts` joins the roads only; each of the 55 unit projects keeps its own rail, so no train can cross a unit's edge.
- **The synthetic timetable has no categories.** It knows S-Bahn, mainline and tram, not ICE, IC, RE, RB, U-Bahn, so a board cannot show what Rhine-Main's boards show.

## Change

- **The real timetable.** The gtfs.de free feeds (DELFI-derived, CC BY 4.0: long distance, regional and local) for one representative weekday, the whole service day with its trips past midnight, the rail, S-Bahn, U-Bahn and tram trips that call in the region (`src/importers/gtfs`).
- **One rail network for the region** (`bench/a2-trains.ts`): each unit's compiled rail, clipped to the unit's square, with the rail top's height as the unit's 3D view draws it (terrain, bridges, tunnels, the rail's rise), joined at the squares' edges and at the units' own switches.
- **The trips on the network**: each GTFS stop matched to the OSM platforms, stations and tram stops near it, each trip routed between its stops on the network (no shapes in the feed), its times from `stop_times` with a dwell at each call, accelerating and braking into stations.
- **Files for the page**: a region index (stops, lines, trips, paths) and the network's geometry by z13 tile, streamed near the camera, in the release's join (`join.trains`), with the feed's credit in the release's credits.
- **A tiled layer** (`src/tiled/layers/trains`) draws the trains and trams moving by the layer frame's day clock with the app's train models (a variant for each category), hidden in tunnels; the stations' boards show the next real departures (line, destination, time).

## Tests

`tests/tiled/T578-*.test.ts`: the GTFS reader (times past midnight, calendar exceptions), stop matching, trip routing on a small network, the pose of a train at a time (dwell, braking into a stop, the tunnel), the files' round trip, the boards' rows.
