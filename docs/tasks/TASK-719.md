# TASK-719: The labels' gaps on Frankfurt's tiled page

Round 6b of the A2 tiled pilot (lead, 2026-12-28), on top of TASK-710 and TASK-711. Decision note:
`docs/decisions/2026-12-28-label-gaps.md`.

## Problem

- **Aircraft labels without a callsign.** Some of FRA's labels read "D-AODQ / Ready for pushback ·
  to NCE" or "D-AIXJ / Taxiing": a registration and no callsign. A business jet's flight had no
  callsign at all (`flightIdentity` gave private aircraft none). An arrival that landed in the
  hour before and taxies into the next hour's file could not be placed: the replay's file starts
  with its taxi and goes on to the stand, which `movementAt` did not read as an arrival. A tow,
  which has no flight, showed its registration alone with nothing saying so.
- **Buses are not labelled.** A bus's line is not in the traffic snapshot (only `inspect` of one
  vehicle gives it). On Frankfurt's tiled page there are no buses at all: the traffic join holds
  the day's cars, the trains join the timetable's rail and trams.
- **Place names too large at street zoom.** In the 3D view the region's place names keep their
  em on screen at every scale inside their band; a main station's band runs from the whole region
  down to street level, so at the Hauptbahnhof "Frankfurt (Main) Hauptbahnhof" lies across the
  station and much of the screen. The names lie on the ground at the metres they were placed at:
  after a jump or a zoom in they stay that large until the camera settles and they are placed
  again.
- **The followed vehicle's label comes and goes** (lead, round 6b). The T17 tram followed by
  `follow-words.mjs` (trip 1870) showed its label in 12 of 57 samples: at the middle of the view
  it lost its slot to the map's names and then waited out the hold and the delay to show again.

## Change

- **Every scheduled flight has a callsign** (`src/demand/flight-identity.ts`, shared): a business
  jet's flight is an operator's (by its registration's country) or, where the tables know none,
  the registration as the callsign (ICAO practice, without the hyphen); the registration is
  unchanged, so the sim's registrations and the A2 day files stay as they are.
- **A flight read from the hour's track** (`src/tiled/layers/aircraft/flight-words.ts`, tiled): a
  taxi that ends at the stand (ready for pushback, pushback or parked next) is an arrival; a
  pushback or a wait for it that ends in a tow is a positioning move, with no flight.
- **No flight, said** (`src/render/vehicle-describe.ts`, shared): an aircraft with no flight (a tow,
  a positioning pushback) shows its registration and "· no flight" after what it does.
- **Buses**: a design only (the note): what the city view's snapshot and Frankfurt's joins would
  need, and what each costs.
- **Place names sized by screen and importance** (`src/render3d/labels.ts` `screenEm`, shared;
  `src/tiled/place-names.ts` `placeNameNear`, core, added to each candidate by
  `src/tiled/layers/labels/view.ts`; the pinned candidates of T703 are unchanged): a name keeps
  its kind's em from far; a settlement's (city, town, suburb, village), nearer than its kind's
  `nearZoom`, shrinks with the map scale towards its kind's floor (`minEmPx`: a city's the
  largest), while stations, summits, quarters, hamlets and neighbourhoods keep their em; it is
  never wider than 40 % of the view; and while the camera moves it keeps that size on screen
  instead of the metres it was placed at. The region and city views are as before.
- **The followed vehicle's label always shows** (`src/render/vehicle-labels.ts`, shared; the city
  view's and the tiled view's callers): laid out first and at once, whatever its distance, the
  count or a held camera, in its slot or a free one, else over what is there; the other labels
  give way; it is not dropped as hidden. A vehicle not drawn (in a tunnel) has none.

## Tests

- `tests/render/T719-flight-callsigns.test.ts`: a business jet's flight at each bundled airport
  has a callsign (an operator's) or flies under its registration, which is unchanged; every
  flight's label leads with a callsign; a tow says it has no flight
  (`T711-vehicle-labels.test.ts`'s tow words updated).
- `tests/tiled/T719-flight-words.test.ts`: a taxi at a file's start that ends at the stand is an
  arrival; a pushback that ends in a tow has no flight; the pushback before a take-off is the
  departure's.
- `tests/tiled/T719-place-name-size.test.ts`: a settlement's em from far is its kind's; nearer it
  shrinks, never under its floor; the small kinds keep their em; placed in a region view at its
  kind's em, a station at street level at its em, on a phone-wide view no wider than its share;
  zoomed in before it is placed again, it keeps the rule's size on screen.
- `tests/render/T719-followed-label.test.ts`: the followed label shows at once, far, with the
  camera held and over a taken box, in one slot; among eight crossing trams it shows every frame
  and no two labels overlap.
- Probes (output dir, not in git): FRA's labels without a callsign at 08:00, 13:00 and 23:30 before
  and after; follow-words (panel = label, a shortened label counted as the panel's words, no
  overlaps) for the T17 tram trip 1870 before and after; car counts; place names at four poses.
