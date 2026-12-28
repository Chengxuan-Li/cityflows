# TASK-710: Follow a vehicle with the camera

Round 5 (lead, 2026-12-27). Decision note: `docs/decisions/2026-12-27-follow-vehicle.md`.
Numbered TASK-710 when written; renumbered 710 because the globe line's TASK-710 (refs, seeds and
sources) holds that number (Frankfurt tasks use 700-799 from round 6).

Owner: "allow user to follow a vehicle (this change should go to main first ... then merge to this
work)".

## Problem

- **Only aircraft could be followed.** TASK-301 gave the aircraft inspector a "Follow with camera"
  switch. Cars, buses, trams, S-Bahn and main-line trains could not be followed, and the 3D follow
  carried the camera by the aircraft's step, so a pan left it off centre and a zoom (to the
  cursor) moved the target away from it.
- **Nothing said what was followed, nor how to stop.** The switch sat in the inspector; Escape
  cleared the selection with it. An aircraft that left the area ended the follow without a word.
- **Labels and a moving camera.** Labels are not placed while the camera moves (da3fe374). A
  camera carried by a vehicle moves for minutes: faster than "still" the labels would never be
  placed again, slower they would be placed every few frames (about 35 ms each on a large city).

## Change

- **Follow any moving vehicle** (`store.ts` `follow`, `startFollow`, `stopFollow`): a road
  vehicle (car, van, truck, bus), a train (tram, S-Bahn, main-line) or an aircraft. The
  inspector of each has the switch "Follow with camera". Following lasts while the vehicle stays
  selected: selecting another vehicle moves the follow to it, selecting anything else ends it.
  It carries over between 2D and 3D and through pause, steps and every speed.
- **The camera keeps it centred** (`src/render/follow.ts`): each frame at the vehicle's drawn
  place, the one the frame shows (the per-frame motion of TASK-523, not the snapshots), so the
  vehicle stands still on screen. On starting, the camera glides to it (time constant
  `followGlideS`, 0.25 s), then holds it exactly. In 2D the map centres it in the part the panels
  leave visible; in 3D the user's distance, pitch and bearing are kept, orbiting turns about the
  vehicle and zoom closes on it (zoom to cursor is off while following).
- **Chase view** (3D): the bearing turns behind the vehicle's heading (time constant
  `chaseTurnS`, 1.2 s, so a turn at a junction swings the view, it does not snap); the user may
  still orbit, and the view swings back behind once they let go.
- **The follow panel** (`follow-panel.tsx`) at the top of the map: what is followed (kind, line
  and destination where known: "Bus 52 to Ostbahnhof", "S-Bahn to Holzkirchen", "Aircraft
  D-AIZB · A320neo"), its speed, Chase (3D) and Stop. Escape stops following before it clears
  the selection; any pan (a drag in 2D, a pan drag in 3D) stops it too.
- **The end of a trip.** A followed vehicle that leaves the run (it arrived, parked, left the
  map, its train ended its run) ends the follow with a note in the panel for a few seconds
  ("Car 12 arrived", "Train left the map").
- **Labels while following** (`FollowLabels` in `follow.ts`, driven from `render3d/scene.ts`
  through `Labels3D.setInteracting`): while the vehicle carries the camera, labels are held as
  while a drag, and placed again at most once every `followLabelMs` (1.5 s) and only once the view
  has moved `followLabelPx` (120 px) since the last placement; a vehicle standing at a light lets
  them settle as for a still camera.
- **Shared description** (`src/ui/vehicle-words.ts`): a vehicle's kind, line and destination in
  words, for the follow panel (and for TASK-711's labels).

## Tests

`tests/render/T710-follow.test.ts`:

- The glide converges at the same rate at 30, 60 and 240 fps and never overshoots; the chase turn
  takes the short way round and is frame-rate independent.
- The label pacing: a vehicle carrying the camera fast places the labels about once per
  `followLabelMs` (never every frame); slowly, only after `followLabelPx`; a stopped vehicle lets
  them settle; with no follow nothing is held.
- `followTargetOf` and `sameFollow`: what can be followed, and a selection copied after an edit
  is the same vehicle.

`tests/e2e/T710-follow-vehicle.spec.ts` (light set): on the 5 × 5 grid, a car picked in 2D is
followed (the map keeps it centred while it drives at ×5), the panel names it, a drag stops the
follow; followed again in 3D, it stays centred, Escape stops it and keeps the selection; then
followed to the end of its trip, which ends the follow with a note.

## The A2 port (branch `task/593-follow-vehicle-a2`, local)

The tiled view of Frankfurt Rhine-Main (`?city=a2&tiled`) has no inspector, so a click selects:

- **Pick in 3D** (`view3d.ts` `pickVehicle`): the vehicle drawn nearest the click within 12 px: a
  replayed car or a cell's puppet (the frame's car matrices), a train or tram (the trains layer's
  drawn cars, `layers/trains/view.ts`), an aircraft (the airport layer's `Aircraft3D.pick`).
- **The panel** (`app.tsx` `TiledFollowPanel`): what it is ("Tram 12 to F Rheinlandstraße",
  "Aircraft WIHK E175", "Car 63945"), its speed, Follow and Close; while
  followed, Chase and Stop. Escape, a pan, or selecting elsewhere stops as in the app.
- **The camera** (`follow-camera.ts`): the app's rules (render/follow.ts) on the tiled view's
  MapControls. Trains and aircraft are placed each frame at the day clock; the cars come from the
  worker's snapshots ten times a second, so a followed car is carried on along its motion between
  the last two snapshots to the day clock (`carVehicle`), as the app carries snapshot trains.
- **Layers** (contract, additive: `layers/types.ts`): a layer view may give `pickVehicle` and
  `vehicle` (its vehicle's pose and words); `LayerFrame.placeLabels` asks the labels layer to place
  now (the follow's pacing), with `held` holding them meanwhile.
- **2D**: the tiled 2D map draws cars only: it keeps a followed car centred (its road line at the
  snapshot); a followed train or aircraft ends with a note when the view switches to 2D.

`tests/tiled/T710-follow-tiled.test.ts`: the tiled camera glides onto a car and keeps its offset,
the chase view turns behind it (not while the user holds the camera), a pan of 20 m ends the
follow and a few centimetres do not, the labels are asked for about once per `followLabelMs`.
