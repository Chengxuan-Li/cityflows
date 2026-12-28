# TASK-710: Follow a vehicle with the camera

Round 5 (lead, 2026-12-27). Decision note: `docs/decisions/2026-12-27-follow-vehicle.md`.
Numbered TASK-593 when written; renumbered 710 because the globe line's TASK-593 (refs, seeds and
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
