# TASK-529 — Loading: a named stage within a second, no long freezes, 3D and playing by default

Status: built 2026-12-13 (Claude subagent) on `task/529-loading` from main `db3b7722`; not merged (the lead reviews).
Part of the UI redesign (TASK-526, owner-approved 2026-12-12). The mockup is `D:/cityflows-wt/526-mockups/loading.html`
(`loading-*.png`); TASK-530 builds the landing page and the city cards, this task what happens once a city opens.

## Goal

- Something useful within 1 s of choosing a city; a wait over 1 s names its stage and never looks stuck (no long
  main-thread freezes).
- A city opens in 3D, Model city (TASK-525), playing, on a computer; in 2D on a phone. A viewer's stored choice wins
  where one is stored.
- The large airports (Boston Logan, Zurich, Heathrow) say so up front and offer "Watch in 2D now" while the 3D view
  finishes.

## Design

**Stages.** `src/ui/loading.ts` (pure) names six stages: download, roads (parse, compile, implicit garages, population),
map (the 2D drawing), walk (the walk graph and the signals' walk phases), trips (`scheduleTrips` and the engine's
load), 3D view. A 2D open has the first five; a file, a new or an imported city has no download. The store records each
stage's start, end, count and detail (`opening`), and times it as a `cityflows:open:<stage>` measure; the screen
marks `cityflows:loading-shown` when it first shows and the store `cityflows:opened` when it ends.
The map draws on the page while the worker goes on, so stages can end out of order and two can be under way: the list
shows the stages done in the order they ended, then the open ones (each with its own timer), then those ahead, and
never a ticked row below an open one; "Stage n / N" counts the stages done and one.

**The open worker.** `src/ui/open-worker.ts` runs `prepareCity` (`src/ui/open-city.ts`): the download of a bundled
archive (XHR, progress every 100 ms), `openProject`, `withAirportDay`, `compileOpened` with the walk graph deferred,
`createEditor`, the population, then `compileWalk` and `scheduleTrips`; the same calls in the same order as the main
thread's `loadSession` at `db3b7722`. It posts the compiled city as soon as it is compiled (its Flatbush lane index as
its buffer, as the host protocol sends it), then the walk graph (filled into the received city in place, as `compile`'s
deferred step does), then the trips with the population whose agendas `scheduleTrips` wrote. The page draws the map
while the worker works on the walk graph and the trips. The host worker and its protocol are unchanged
(`docs/architecture.md` §10 untouched; the open worker lives in `src/ui` as the new-city worker does).

**Chunked drawing.** The 2D scene's `buildCity` and `buildDetails` and the 3D scene's `buildCity` are generators
(`setCity` and `drawDetails` run them whole, so every other caller is unchanged); the map view runs them until just
before the third frame from the frame's start (at least 25 to 30 ms). Inside the long parts they yield every few
roads, junctions, walk links, lamps, tree points or ground-cover grid columns: 2D road drawing (`drawTerrain`), tree
and street placement (`placeDetailsParts`, `placeTreesParts`, `placeStreetParts`), 3D road geometry
(`buildGeometryParts`), 3D walks (`buildWalkParts`), and the drawn styles' greenery and ground cover
(`greeneryParts`, `groundCoverParts`, `Scene3D.styleExtrasParts`); the synchronous functions stay as wrappers with
the same results. The 3D build applies the viewer's style and aims the camera first, builds the style's extras
around that view (they were built in the first frame, Boston's 15 s freeze), and ends by requesting the scene's and
the style variants' programs with `compileAsync` (`StylePass.compileAsync`), so the first 3D frame waits on fewer
shader links. A city opening in 3D shows its 2D map under the loading caption until the 3D view is built. The 3D
build restarts only for a new compiled city, not for a new session object.

**The screen.** `src/ui/loading-screen.tsx` and `loading-screen.css` (the app's colour and spacing tokens only):
a slim bar of stage segments and a caption over the map for an ordinary city; for a large airport or a failure, the
mockup's panel: the stage line with times, a progress bar or a busy bar with what the stage is doing ("6,778 roads",
"4 of 12 parts built; now footpaths"), the day's fact once known, and "Back to cities". On failure: the stage that
stopped and the error, "Try again" (the same request), "Back" (keep the city open before), "Back to cities"; a failed
3D build offers "Open in 2D". "Watch in 2D now" (once the traffic is ready and the 3D view is building) switches to 2D
and plays; the 3D view finishes behind it and offers "Switch to 3D".

The onboarding hints wait until the opening ends (they showed over the loading panel).

**Defaults.** A computer opens in 3D and plays a bundled city once it is drawn; a phone (`(pointer: coarse)` or at
most 600 px wide) opens in 2D. The 3D style is TASK-525's (stored visual settings keep theirs). The view mode is not a
stored setting today, so there is no stored choice to keep. The test build (`--mode test`) keeps 2D and paused, so the
e2e specs open as they were written; a file, a new or an imported city opens paused.

## Measurements

Production builds of main `db3b7722` and the branch under `vite preview`, Chromium with the GPU (RTX 4070 SUPER,
D3D11), 1440 x 900, one cold open each by `?city=`, main then the branch back to back; other work kept the machine at
30 to 37% CPU, so the times are long and noisy (quieter runs: branch Freiburg playing in 7.3 to 7.9 s, Heathrow 55 to
64 s). Main opens in 2D, paused: its time to playing in 3D is to the first moving clock after clicking 3D and Play as
soon as Play is enabled. The branch opens in 3D and plays by itself. "Useful" is the first thing that says what is
happening: main's first map frame, the branch's loading screen (its stage named, its time counting).

| City | Useful (main → branch) | First map frame | Playing in 3D | Longest main-thread task | Tasks over 1 s (sum) |
|---|---|---|---|---|---|
| Freiburg | 2.95 s → **0.27 s** | 2.95 → 4.06 s | 13.2 → **12.0 s** | 4.78 → **1.47 s** | 5 (11.2 s) → 1 (1.5 s) |
| Boston Logan | 11.2 s → **0.15 s** | 11.2 → 14.0 s | 50.7 → **48.8 s** | 26.2 → **1.41 s** | 5 (45.1 s) → 1 (1.4 s) |
| Heathrow | 32.6 s → **0.15 s** | 32.6 → 41.2 s | 78.7 → **77.3 s** | 21.4 → **3.06 s** | 5 (69.4 s) → 10 (16.4 s) |
| Zurich | 12.0 s → **0.15 s** | 12.0 → 16.9 s | 69.7 → **60.9 s** | 24.8 → **1.84 s** | 5 (51.7 s) → 3 (4.5 s) |

On main the first map frame is followed by freezes of 5 to 26 s (compile, the walk graph, the trips, the 3D build).
On the branch the first map frame comes later (the worker's start and the copy of the compiled city to the page,
0.2 to 1.5 s, and a map drawn between frames), but the page answers throughout: the longest tasks left are the 3D
view's first frames (programs the style draws that `compileAsync` does not see: the frame, bloom and blur passes,
1 to 1.5 s), Heathrow's receipt of its compiled city (about 1 to 1.5 s of structured clone) and single long parts
(Heathrow's tunnels and rail, about 1 to 3 s). `npm run test:e2e` `qa-production` (Freiburg, production build,
this machine): loading screen 0.16 s, first map frame 3.3 s after page load, 3D 3.9 s after it.

Simulation identical: mornings 07:00 to 10:00, 0.15, seed 1 (`bench/project-step.ts`, branch against an export of
main): Philadelphia 1744822724 and Boston Logan 3728610110 on both. The open path itself:
`tests/ui/T529-open-worker.test.ts` opens Freiburg and London City in the worker (messages structured-cloned) and on
the page as main did: the same compiled city (lane index bytes included), city, population, trips and scenario, and
the same engine state hashes after 300, 600, 900 and 1,200 steps.

## Limits

- The download size is unknown under `vite preview` (gzip with chunked transfer, no Content-Length): the bar then shows
  megabytes so far with a busy bar. GitHub Pages sends a length for the compressed body, which is what XHR counts.
- Receiving the compiled city costs the page about 1 to 1.5 s at Heathrow (structured clone of about 100 MB); it is
  one task, the longest left with the 3D view's first frames.
- `largeCities` (the seconds a large airport says up front: Boston 45, Zurich 50, Heathrow 65) are this machine's
  times to playing in 3D, rounded up.
- The first map frame comes 0.3 to 1.5 s later than main's at Freiburg (2 to 9 s at the airports); the loading
  screen covers it. `qa-production`'s first-frame budget is 4 s after page load (was 3 s; this machine measured
  3.3 to 3.7 s on the branch); its loading screen is gated at 1 s.
- The view mode is not stored, so "the viewer's stored choice wins" applies to the 3D style (TASK-525) only.
- A file, a new city and an imported city open paused; only a bundled city plays by itself.
- 3D has six stages where the mockup shows five (the map is drawn as its own stage).
