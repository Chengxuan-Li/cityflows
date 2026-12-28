# Following a vehicle with the camera

Date: 2026-12-27. Task: `docs/tasks/TASK-710.md`. Owner: "allow user to follow a vehicle (this
change should go to main first ... then merge to this work)".

## Decisions

1. **What can be followed.** Whatever moves and can be picked: a road vehicle (car, van, truck,
   bus), a train (tram, S-Bahn, main line) and an aircraft (`FollowTarget` in
   `src/render/follow.ts`). Walkers and airside ground vehicles are not vehicles one rides along
   with, and ground vehicles cannot be picked.
2. **Follow is tied to the selection.** The store keeps `follow`; the camera follows it only while
   it is the selection (`followedOf`). Selecting another vehicle moves the follow to it (one can
   hop from car to bus), selecting anything else or clearing the selection ends it. This keeps one
   rule for every way the selection changes (a restart, a tool, an edit), and the inspector always
   shows the vehicle followed.
3. **Centred exactly, at the drawn place.** The views draw moving things at the shown moment each
   frame (TASK-523's motion clock), between snapshots. The camera reads the followed vehicle's
   place from the frame itself (the 3D instance matrix after posing, the 2D vehicle layer, the
   drawn train cars, the aircraft model), so the vehicle stands still on screen and the city moves
   under it; no filter lags behind it. Starting a follow glides there (exponential, 0.25 s), since
   a vehicle is picked away from the middle.
4. **Trains drawn from snapshots.** Where a city has level crossings, the snapshot carries the
   trains' poses and both views draw them as the snapshot has them, about 12 times a second
   (existing behaviour, not changed here). Locked to such a pose the whole city would step. The
   camera follows the pose carried along its heading at its speed to the shown moment instead
   (`carried`): the view glides; the train itself still steps as before. Drawing those trains at
   the shown moment is a separate change (the timetable mover holds trains at crossings, so the
   plan is not its poses).
5. **3D camera.** The user's distance, pitch and bearing are kept: the camera and its target move
   together. Zoom to the cursor is off while following, so a zoom closes on the vehicle; orbiting
   turns about it. A pan (the controls' target moving by more than `followPanPx`, 6 px, during
   their update) ends the follow. The chase view turns the bearing behind the vehicle's heading
   with a 1.2 s time constant and leaves the view to the user while they hold it.
6. **2D map.** The map keeps the vehicle in the middle of the part the panels leave visible (the
   rule TASK-203 frames with). A drag ends the follow; a wheel zoom stays about the vehicle (the
   follow re-centres in the same frame).
7. **Labels.** Labels are not placed while the camera moves (da3fe374). A follow moves it for
   minutes, so `FollowLabels` holds them while the vehicle carries the camera (as during a drag)
   and asks for one placement once 1.5 s have passed and the view has moved 120 px since the last;
   a vehicle that stands 250 ms lets them settle by the usual rule. On Lübeck at the overview and
   at street zoom no frame took over 50 ms while following.
8. **The end of a trip.** The views keep the camera where it was while the vehicle is not drawn
   for a frame; the follow ends only once the newest snapshot no longer has the vehicle, with a
   note that says why where the run knows ("Car 12 arrived", "parked", "left the map"; a train
   "left the city", an aircraft "left the area").
9. **Words in one place.** `src/ui/vehicle-words.ts` says what a vehicle is and where it goes, for
   the follow panel and for TASK-711's vehicle labels to share.

## Contract

No change to `src/schema` or `docs/architecture.md`. `Scene.aircraftPosition` became
`Scene.followPose` (render interface, used by the map view only); `Scene3D.follow` takes a
`FollowTarget` and the chase flag; `Trains3D.poseOf` and `Aircraft3D.poseOf` are new.

## Left open

- On a phone the 3D view keeps the vehicle in the middle of the canvas, which a half-height sheet
  may cover; the 2D map uses the visible part.
- The panel's speed is the drawn vehicle's, a few times a second; trains from snapshots show the
  snapshot's speed.

## The A2 port

The tiled view reuses the rules (`render/follow.ts`) and the store's follow state; it adds what
the app's inspector gave: a click selects a vehicle and the panel offers to follow it. Its layer
views say where their vehicles are drawn (`LayerView.pickVehicle`, `vehicle`, additive), and the
labels layer takes the follow's placements through `LayerFrame.placeLabels`. Its cars arrive ten
times a second; the camera carries a followed car on by its motion between the last two snapshots.
Trains and aircraft are drawn in 3D only, so their follow ends on switching to 2D.
