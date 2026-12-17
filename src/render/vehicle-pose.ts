import { headingAtDistance, pointAtDistance, segmentAtDistance } from '../geo/polyline';
import type { CLane, CMovement, CompiledCity } from '../network';
import { vehicleClasses } from '../schema/city';
import { style } from './style';
import type { VehicleSnapshot } from './types';

export type Segment = CLane | CMovement;
export interface Pose {
  x: number;
  y: number;
  heading: number;
}

/** TASK-523 (street): a long segment's pieces in runs of `runPieces`, each run's bounding box
 * (min x, min y, max x, max y), made once per segment. */
const runPieces = 8;
const runBoxes = new WeakMap<Segment, Float64Array>();
function runBoxesOf(segment: Segment) {
  let boxes = runBoxes.get(segment);
  if (boxes) return boxes;
  const { polyline } = segment;
  const runs = Math.ceil((polyline.length - 1) / runPieces);
  boxes = new Float64Array(4 * runs);
  for (let r = 0; r < runs; r++) {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (let i = r * runPieces; i <= Math.min(polyline.length - 1, (r + 1) * runPieces); i++) {
      const p = polyline[i]!;
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    boxes.set([x0, y0, x1, y1], 4 * r);
  }
  runBoxes.set(segment, boxes);
  return boxes;
}

/** The squared distance from (x, y) to run `r`'s box: no piece of the run is nearer. */
function boxDistance(boxes: Float64Array, r: number, x: number, y: number) {
  const dx = Math.max(boxes[4 * r]! - x, 0, x - boxes[4 * r + 2]!),
    dy = Math.max(boxes[4 * r + 1]! - y, 0, y - boxes[4 * r + 3]!);
  return dx * dx + dy * dy;
}

const found = { nearest: Infinity, distance: 0, piece: -1 };

/** Pieces `from` to `to` (each from point i - 1 to i) into `found`: a nearer one, or as near
 * and earlier, replaces it. */
function nearestPiece(segment: Segment, from: number, to: number, x: number, y: number) {
  const { polyline, cumulative } = segment;
  for (let i = from; i <= to; i++) {
    const a = polyline[i - 1]!;
    const b = polyline[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const squared = dx * dx + dy * dy;
    if (!squared) continue;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / squared));
    const error = (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2;
    if (error < found.nearest || (error === found.nearest && i < found.piece)) {
      found.nearest = error;
      found.piece = i;
      found.distance = cumulative[i - 1]! + t * Math.sqrt(squared);
    }
  }
}

/** `distanceAlong` over every piece in turn. */
function distanceAlongPieces(segment: Segment, pieces: number, x: number, y: number) {
  let nearest = Infinity;
  let distance = 0;
  for (let i = 1; i <= pieces; i++) {
    const a = segment.polyline[i - 1]!;
    const b = segment.polyline[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const squared = dx * dx + dy * dy;
    if (!squared) continue;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / squared));
    const error = (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2;
    if (error < nearest) {
      nearest = error;
      distance = segment.cumulative[i - 1]! + t * Math.sqrt(squared);
    }
  }
  return distance;
}

/** How far along `segment` the point nearest (x, y) lies (the first of equally near pieces). A
 * long segment (TASK-523, street) starts from the run whose box is nearest and skips the runs whose
 * boxes lie further than the nearest piece found (with a margin for rounding): the same answer as
 * every piece in turn. */
export function distanceAlong(segment: Segment, x: number, y: number): number {
  const pieces = segment.polyline.length - 1;
  if (pieces <= 4 * runPieces) return distanceAlongPieces(segment, pieces, x, y);
  found.nearest = Infinity;
  found.distance = 0;
  found.piece = -1;
  const boxes = runBoxesOf(segment);
  const runs = boxes.length / 4;
  let first = 0,
    firstDistance = Infinity;
  for (let r = 0; r < runs; r++) {
    const d = boxDistance(boxes, r, x, y);
    if (d < firstDistance) {
      firstDistance = d;
      first = r;
    }
  }
  nearestPiece(segment, first * runPieces + 1, Math.min(pieces, (first + 1) * runPieces), x, y);
  for (let r = 0; r < runs; r++) {
    if (r === first || boxDistance(boxes, r, x, y) > found.nearest * (1 + 1e-9) + 1e-9) continue;
    nearestPiece(segment, r * runPieces + 1, Math.min(pieces, (r + 1) * runPieces), x, y);
  }
  return found.distance;
}

export function advanceAlong(segment: Segment, distance: number, speed: number, elapsedS: number) {
  const position = Math.min(segment.lengthM, distance + speed * elapsedS);
  return {
    ...pointAtDistance(segment.polyline, segment.cumulative, position),
    heading: headingAtDistance(segment.polyline, segment.cumulative, position),
  };
}

const isMovement = (segment: Segment): segment is CMovement => 'fromLane' in segment;
const rearAxles = vehicleClasses.map((name) => style.vehicleClasses[name].rearAxleM);

const none: readonly Segment[] = [];

/** The point `at` metres along `segment`, into `out` (`pointAtDistance` without an object made). */
function pointInto(segment: Segment, at: number, out: { x: number; y: number }) {
  const { polyline, cumulative } = segment;
  // Indexed, not `at(-1)`: on a typed array that boxes its number (TASK-523).
  if (at <= 0) ({ x: out.x, y: out.y } = polyline[0]!);
  else if (at >= cumulative[cumulative.length - 1]!)
    ({ x: out.x, y: out.y } = polyline[polyline.length - 1]!);
  else {
    const k = segmentAtDistance(cumulative, at);
    const fraction = (at - cumulative[k]!) / (cumulative[k + 1]! - cumulative[k]!);
    const a = polyline[k]!,
      b = polyline[k + 1]!;
    out.x = a.x + (b.x - a.x) * fraction;
    out.y = a.y + (b.y - a.y) * fraction;
  }
  return out;
}

/** `pointBehind` into `out`, over `driven` from its `first` on (TASK-523: none made in a frame). */
function behindInto(
  city: CompiledCity,
  segment: Segment,
  frontM: number,
  back: number,
  driven: readonly Segment[],
  first: number,
  out: { x: number; y: number },
) {
  let at = frontM - back;
  for (let k = first; at < 0; k++) {
    const previous = driven[k] ?? (isMovement(segment) ? city.lanes[segment.fromLane] : undefined);
    if (!previous) {
      const start = segment.polyline[0]!;
      const heading = headingAtDistance(segment.polyline, segment.cumulative, 0);
      out.x = start.x + Math.cos(heading) * at;
      out.y = start.y + Math.sin(heading) * at;
      return out;
    }
    segment = previous;
    at += segment.lengthM;
  }
  return pointInto(segment, at, out);
}

/** TASK-540: the point `back` metres behind `frontM` on `segment`, along the segments driven before
 * it (the latest first; a movement's own approach lane when none is known), and straight on back
 * from the first segment's start beyond them. */
export function pointBehind(
  city: CompiledCity,
  segment: Segment,
  frontM: number,
  back: number,
  driven: readonly Segment[],
) {
  return behindInto(city, segment, frontM, back, driven, 0, { x: 0, y: 0 });
}

export function laneChangePose(
  lateralM: number,
  widthM: number,
  durationS: number,
  elapsedS: number,
) {
  if (lateralM === 0 || durationS === 0) return { lateral: 0, yaw: 0 };
  const progress = Math.min(1, Math.max(0, 1 - Math.abs(lateralM) / widthM + elapsedS / durationS));
  const smooth = progress * progress * (3 - 2 * progress);
  return {
    lateral: Math.sign(lateralM) * widthM * (1 - smooth),
    yaw: -Math.sign(lateralM) * 0.12 * 4 * progress * (1 - progress),
  };
}

export type PresentationSnapshot = VehicleSnapshot & {
  vehicleHues?: Uint32Array;
  motionLane?: Int32Array;
};

/** TASK-523: how far (m) a drawn car may be from its snapshot place, past its speed times the
 * moment's age: the glide from where it was last drawn (at most 60 m and twice its speed over a
 * 3 s snapshot interval), a correction blended in (at most 15 m), a lane change; also a lorry's
 * shadow and its headlight beam. The renderers neither pose nor draw a car further than this
 * outside their view. */
export const vehicleCullMarginM = 300;

/** The most lanes and movements a car is followed over from one snapshot to the next. */
const maxPathSegments = 9;
const smoothstep = (k: number) => k * k * (3 - 2 * k);

/** Shared motion cache: geometry belongs to the loaded run, even after a live edit.
 *
 * Motion between snapshots (TASK-523): the page shows the run a little behind its newest
 * snapshot (`MotionClock`), so most of the time a car is drawn between two known places. On a
 * snapshot, each car glides from where it was last drawn to where the snapshot has it, along its
 * lanes and movements, arriving at the snapshot's moment at the snapshot's speed (a monotone
 * cubic: never backwards). Past the snapshot's moment it is carried on at its speed, as before.
 * A car with no way to follow (a respawn, a parking manoeuvre, a car drawn ahead of where the
 * snapshot has it) is corrected as before: blended in over `blendMs` of wall time.
 *
 * A renderer starts each frame with `beginFrame` and reads with `at` only the cars it draws (it
 * may cull those far from its view): `at` records where each was drawn, and only the cars drawn
 * in the latest frame glide on the next snapshot; the rest start at their snapshot pose, as a car
 * new to the run does.
 *
 * TASK-540: a vehicle's position is its front bumper on the lane or movement it drives. Its body
 * points from its rear axle, a class's `rearAxleM` back along the path it has driven, to that front:
 * it turns about its rear axle as a car does, the rear wheels tracking inside the front ones. With
 * the path's heading at the front the body turned about its nose and swept its rear out of the turn
 * (a bus by some 2 m). The segments each vehicle drove before its present one are kept by id from
 * snapshot to snapshot, up to the three a bus's 8.65 m reach back over a short lane needs. */
export class VehiclePoses {
  snapshot: PresentationSnapshot | null = null;
  private segments: Segment[] = [];
  private distances = new Float64Array(0);
  private widths = new Float32Array(0);
  private durationS = 0;
  private city: CompiledCity | undefined;
  /** TASK-523: a correction no glide can take is blended in over `blendMs` of wall time. */
  static blendMs = 150;
  /** Per car: the correction (blended, or for a glide the offset it starts from). */
  private offX = new Float32Array(0);
  private offY = new Float32Array(0);
  private offH = new Float32Array(0);
  private blending = false;
  private blendFromMs = -Infinity;
  private blendWeight = 0;
  private lastElapsedS = 0;
  /** The glide: per car, whether it glides; its way (`path` from `pathFirst`, `pathCount`
   * segments, starting `pathStart` metres along it); from `u0` to `u1` metres along the way,
   * leaving at `m0` and arriving at `m1` m/s, from `glideFromS` to `glideToS` (ages: the moment
   * last drawn, and the snapshot's moment or, when that came too soon, a snapshot interval on). */
  private glideFromS = 0;
  private glideToS = 0;
  private glides = new Uint8Array(0);
  private u0 = new Float64Array(0);
  private u1 = new Float64Array(0);
  private m0 = new Float32Array(0);
  private m1 = new Float32Array(0);
  private pathFirst = new Int32Array(0);
  private pathCount = new Uint8Array(0);
  private path: Segment[] = [];
  private pathStart: number[] = [];
  private readonly route: Segment[] = [];
  /** Where each car was last drawn (by `at`), by id; `drawnFrame` the frame it was drawn in. */
  private drawnX = new Float32Array(0);
  private drawnY = new Float32Array(0);
  private drawnH = new Float32Array(0);
  private drawnSegment: (Segment | null)[] = [];
  private drawnAlong = new Float64Array(0);
  private drawnSpeed = new Float32Array(0);
  private drawnFrame = new Uint32Array(0);
  /** The latest frame (`beginFrame`). */
  private frame = 1;
  private readonly scratch: Pose = { x: 0, y: 0, heading: 0 };
  /** Set by `place`: where along which segment the car is, at what speed (m/s of the run). */
  private placedSegment: Segment | null = null;
  private placedAlong = 0;
  private placedSpeed = 0;
  /** By id: the segment each car is on in the latest snapshot, and those it drove before it (up
   * to three), where `stamp` is `generation` (TASK-523, street: two maps made anew for every
   * snapshot's cars, and an array for each, were a third of a snapshot's handling). */
  private currentById: (Segment | undefined)[] = [];
  private drivenById: (readonly Segment[] | undefined)[] = [];
  private stamp = new Uint32Array(0);
  private generation = 1;
  /** The segments car `id` drove before its latest snapshot's. */
  private drivenFor(id: number): readonly Segment[] {
    return (this.stamp[id] === this.generation && this.drivenById[id]) || none;
  }

  setGeometry(city: CompiledCity, durationS = this.durationS) {
    if (city !== this.city) this.generation += 2;
    this.city = city;
    this.durationS = durationS;
  }

  /** The age (against the current snapshot) of the moment last drawn: a renderer that draws on
   * a new snapshot before the next frame draws it there. */
  get drawnAgeS() {
    return this.lastElapsedS;
  }

  /** Starts a frame at `elapsedS`: the cars read with `at` from here on are the ones drawn in it
   * (the next snapshot glides only those on). */
  beginFrame(elapsedS: number) {
    this.frame++;
    this.blendWeight = this.weight();
    this.lastElapsedS = elapsedS;
  }

  /** The segments driven before `segment`, from those before `last`, as one id's snapshots show
   * them: none after a lane change or a jump the city's links do not explain. */
  private drivenBefore(
    last: Segment | undefined,
    segment: Segment,
    before: readonly Segment[],
  ): readonly Segment[] {
    if (!last || last === segment) return before;
    const lanes = this.city!.lanes;
    if (isMovement(segment)) return lanes[segment.fromLane] === last ? [last, ...before] : none;
    if (isMovement(last)) return lanes[last.toLane] === segment ? [last, ...before] : none;
    const movement = last.out.find((m) => this.city!.movements[m]!.toLane === segment.idx);
    return movement === undefined ? none : [this.city!.movements[movement]!, last, ...before];
  }

  /** Takes `snapshot`; with `glide` (playing), the cars drawn in the latest frame glide on to
   * it. Without (paused: a step, a seek), every car is drawn where the snapshot has it. */
  update(snapshot: PresentationSnapshot, glide = true) {
    const previous = this.snapshot;
    const carried = glide && !!previous?.count && !!this.city;
    this.reserveDrawn(snapshot);
    const shownS = previous ? previous.timeS + this.lastElapsedS : snapshot.timeS;
    const intervalS = previous ? Math.min(3, Math.max(0, snapshot.timeS - previous.timeS)) : 0;
    // TASK-523: a snapshot that cannot be placed (no geometry yet) leaves none, not half of one.
    this.snapshot = null;
    if (this.distances.length < snapshot.count) {
      this.distances = new Float64Array(snapshot.count);
      this.widths = new Float32Array(snapshot.count);
    }
    const generation = this.generation + 1;
    for (let i = 0; i < snapshot.count; i++) {
      if ((snapshot.poseLane?.[i] ?? -1) >= 0) {
        this.widths[i] = 0;
        continue;
      }
      const lane = snapshot.motionLane?.[i] ?? snapshot.lane[i]!;
      const segment = lane >= 0 ? this.city!.lanes[lane]! : this.city!.movements[-lane - 1]!;
      const id = snapshot.id[i]!;
      const had = this.stamp[id] === this.generation;
      const driven = this.drivenBefore(
        had ? this.currentById[id] : undefined,
        segment,
        (had && this.drivenById[id]) || none,
      );
      // The arrays are never changed once made: one of three or fewer is kept as it is.
      this.drivenById[id] = driven.length > 3 ? driven.slice(0, 3) : driven;
      this.currentById[id] = segment;
      this.stamp[id] = generation;
      this.segments[i] = segment;
      this.distances[i] = distanceAlong(segment, snapshot.x[i]!, snapshot.y[i]!);
      this.widths[i] = 0;
      if (lane >= 0 && snapshot.lateralM[i] !== 0) {
        const target = this.city!.lanes[lane]!;
        // None beside the kerb lane, where a bus slides into its bay or out (TASK-452).
        const source = this.city!.lanes[snapshot.lateralM[i]! > 0 ? target.right : target.left];
        this.widths[i] = ((source ?? target).widthM + target.widthM) / 2;
      }
    }
    this.segments.length = snapshot.count;
    this.generation = generation;
    this.snapshot = snapshot;
    // The moment last drawn, against this snapshot (before its time while the page shows the run
    // behind its newest snapshot).
    this.lastElapsedS = carried ? shownS - snapshot.timeS : 0;
    this.glideFromS = this.lastElapsedS;
    this.glideToS = Math.max(0, this.glideFromS + intervalS);
    this.planMotion(snapshot, carried);
  }

  /** Room in the drawn poses for every id of `snapshot` (kept: those of the outgoing one). */
  private reserveDrawn(snapshot: PresentationSnapshot) {
    let maxId = 0;
    for (let i = 0; i < snapshot.count; i++) maxId = Math.max(maxId, snapshot.id[i]!);
    if (this.drawnFrame.length > maxId) return;
    const size = Math.max(maxId + 1, this.drawnFrame.length * 2);
    const grow = <T extends Float32Array | Float64Array | Uint32Array>(old: T, next: T) => {
      next.set(old);
      return next;
    };
    this.drawnX = grow(this.drawnX, new Float32Array(size));
    this.drawnY = grow(this.drawnY, new Float32Array(size));
    this.drawnH = grow(this.drawnH, new Float32Array(size));
    this.drawnAlong = grow(this.drawnAlong, new Float64Array(size));
    this.drawnSpeed = grow(this.drawnSpeed, new Float32Array(size));
    this.drawnFrame = grow(this.drawnFrame, new Uint32Array(size));
    this.stamp = grow(this.stamp, new Uint32Array(size));
    // The arrays by id of objects, filled in order (TASK-523, street: written at scattered ids
    // past their end, they were holey, or sparse, and slow).
    for (let id = this.drawnSegment.length; id < size; id++) this.drawnSegment.push(null);
    for (let id = this.currentById.length; id < size; id++) this.currentById.push(undefined);
    for (let id = this.drivenById.length; id < size; id++) this.drivenById.push(undefined);
  }

  private planMotion(snapshot: PresentationSnapshot, carried: boolean) {
    const count = snapshot.count;
    if (this.offX.length < count) {
      this.offX = new Float32Array(count);
      this.offY = new Float32Array(count);
      this.offH = new Float32Array(count);
      this.glides = new Uint8Array(count);
      this.u0 = new Float64Array(count);
      this.u1 = new Float64Array(count);
      this.m0 = new Float32Array(count);
      this.m1 = new Float32Array(count);
      this.pathFirst = new Int32Array(count);
      this.pathCount = new Uint8Array(count);
    }
    this.path.length = this.pathStart.length = 0;
    this.blending = false;
    const pose = this.scratch;
    const ageS = this.lastElapsedS;
    for (let i = 0; i < count; i++) {
      this.offX[i] = this.offY[i] = this.offH[i] = 0;
      this.glides[i] = 0;
      const id = snapshot.id[i]!;
      // Not drawn in the latest frame (culled, or new to the run): from its snapshot pose.
      if (!carried || this.drawnFrame[id] !== this.frame) continue;
      if (this.glide(i, id)) continue;
      this.snapshotPose(i, ageS, pose);
      const dx = this.drawnX[id]! - pose.x,
        dy = this.drawnY[id]! - pose.y;
      // A car moved further than any guess could miss (a respawn, a parking manoeuvre's jump).
      if (dx * dx + dy * dy > 15 * 15) continue;
      const turn = this.drawnH[id]! - pose.heading;
      this.offX[i] = dx;
      this.offY[i] = dy;
      this.offH[i] = Math.atan2(Math.sin(turn), Math.cos(turn));
      if (dx !== 0 || dy !== 0 || this.offH[i] !== 0) this.blending = true;
    }
    this.blendFromMs = performance.now();
    this.blendWeight = this.blending ? 1 : 0;
  }

  /** Plans car `i` (`id`) to glide from where it was drawn to its place in the snapshot; false
   * when it cannot (the fallback blends the correction in). */
  private glide(i: number, id: number): boolean {
    const snapshot = this.snapshot!;
    const spanS = this.glideToS - this.glideFromS;
    const from = this.drawnSegment[id];
    if (!(spanS > 1e-6) || !from || (snapshot.poseLane?.[i] ?? -1) >= 0) return false;
    const to = this.segments[i]!;
    const first = this.path.length;
    let u0 = this.drawnAlong[id]!,
      u1: number;
    if (from === to) {
      this.path.push(to);
      this.pathStart.push(0);
      u1 = this.distances[i]!;
    } else if (
      this.findRoute(
        from,
        to,
        60 + 2 * Math.max(this.drawnSpeed[id]!, snapshot.speed[i]!) * spanS - (from.lengthM - u0),
      )
    ) {
      // Along the lanes and movements it drove, from the one it was drawn on.
      this.path.push(from);
      this.pathStart.push(0);
      let start = from.lengthM;
      for (const segment of this.route) {
        this.path.push(segment);
        this.pathStart.push(start);
        start += segment.lengthM;
      }
      u1 = this.pathStart.at(-1)! + this.distances[i]!;
      // Further than the car could have gone: not its way.
      if (u1 - u0 > 60 + 2 * Math.max(this.drawnSpeed[id]!, snapshot.speed[i]!) * spanS) {
        this.path.length = this.pathStart.length = first;
        return false;
      }
    } else {
      // A lane change (or a way not found): from beside where it was drawn, on its new segment.
      this.path.push(to);
      this.pathStart.push(0);
      u0 = distanceAlong(to, this.drawnX[id]!, this.drawnY[id]!);
      u1 = this.distances[i]!;
    }
    // To where it is when the glide ends (past the snapshot's moment if that came too soon).
    let m1 = Math.max(0, snapshot.speed[i]!);
    if (this.glideToS > 0) {
      const end = this.pathStart.at(-1)! + to.lengthM;
      u1 += m1 * this.glideToS;
      if (u1 >= end) {
        u1 = end;
        m1 = 0;
      }
    }
    // Drawn ahead of where the snapshot has it: no glide backwards.
    if (u1 < u0 - 0.01) {
      this.path.length = this.pathStart.length = first;
      return false;
    }
    u1 = Math.max(u0, u1);
    this.pathFirst[i] = first;
    this.pathCount[i] = this.path.length - first;
    this.u0[i] = u0;
    this.u1[i] = u1;
    // Monotone cubic (Fritsch and Carlson): the speeds at both ends, no faster than three times
    // the mean, so the car never runs back.
    const mean = (u1 - u0) / spanS;
    let m0 = Math.max(0, this.drawnSpeed[id]!);
    if (mean <= 1e-6) m0 = m1 = 0;
    else {
      const a = m0 / mean,
        b = m1 / mean;
      const s = a * a + b * b;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
        m0 *= t;
        m1 *= t;
      }
    }
    this.m0[i] = m0;
    this.m1[i] = m1;
    // The glide starts from the drawn pose: the difference (across the lane, or a lane change's
    // offset) fades out over the glide.
    this.glides[i] = 1;
    const pose = this.scratch;
    this.place(i, this.glideFromS, pose);
    const dx = this.drawnX[id]! - pose.x,
      dy = this.drawnY[id]! - pose.y;
    if (dx * dx + dy * dy > 15 * 15) {
      this.glides[i] = 0;
      this.path.length = this.pathStart.length = first;
      return false;
    }
    const turn = this.drawnH[id]! - pose.heading;
    this.offX[i] = dx;
    this.offY[i] = dy;
    this.offH[i] = Math.atan2(Math.sin(turn), Math.cos(turn));
    return true;
  }

  /** The lanes and movements after `from` up to and with `to` (into `route`), if `to` is a few
   * segments on, those between no longer than `budgetM`. */
  private findRoute(from: Segment, to: Segment, budgetM: number): boolean {
    this.route.length = 0;
    return budgetM > 0 && this.search(from, to, maxPathSegments - 1, budgetM);
  }

  private search(segment: Segment, to: Segment, depth: number, budgetM: number): boolean {
    const city = this.city!;
    const movement = 'fromLane' in segment;
    const count = movement ? 1 : segment.out.length;
    for (let k = 0; k < count; k++) {
      const after: Segment | undefined = movement
        ? city.lanes[segment.toLane]
        : city.movements[segment.out[k]!];
      if (!after) continue;
      this.route.push(after);
      if (after === to) return true;
      if (
        depth > 1 &&
        after.lengthM < budgetM &&
        this.search(after, to, depth - 1, budgetM - after.lengthM)
      )
        return true;
      this.route.pop();
    }
    return false;
  }

  private weight() {
    if (!this.blending) return 0;
    const k = (performance.now() - this.blendFromMs) / VehiclePoses.blendMs;
    if (k >= 1) {
      this.blending = false;
      return 0;
    }
    return 1 - smoothstep(Math.max(0, k));
  }

  /** The pose of vehicle `i` `elapsedS` after the snapshot (before it, while the page shows the
   * run behind its newest snapshot), into `out` (TASK-523: one object for a frame's vehicles,
   * not four per vehicle; past the snapshot, the place of `advanceAlong` and the lane change of
   * `laneChangePose`, to the bit, with TASK-540's heading from the rear axle). */
  at(i: number, elapsedS: number, out: Pose = { x: 0, y: 0, heading: 0 }): Pose {
    // Once a frame (its first car, or a new moment): how much of the last correction is shown.
    if (i === 0 || elapsedS !== this.lastElapsedS) this.blendWeight = this.weight();
    this.lastElapsedS = elapsedS;
    this.place(i, elapsedS, out);
    // Where it was drawn, for the next snapshot's glide (TASK-523; only the cars drawn).
    const id = this.snapshot!.id[i]!;
    this.drawnX[id] = out.x;
    this.drawnY[id] = out.y;
    this.drawnH[id] = out.heading;
    this.drawnSegment[id] = this.placedSegment;
    this.drawnAlong[id] = this.placedAlong;
    this.drawnSpeed[id] = this.placedSpeed;
    this.drawnFrame[id] = this.frame;
    return out;
  }

  /** `at` without the frame's bookkeeping; sets `placed*`. */
  private place(i: number, elapsedS: number, out: Pose): Pose {
    const snapshot = this.snapshot!;
    if (this.glides[i] && elapsedS < this.glideToS) return this.glidePose(i, elapsedS, out);
    this.snapshotPose(i, elapsedS, out);
    if ((snapshot.poseLane?.[i] ?? -1) >= 0) this.placedSegment = null;
    else {
      const segment = this.segments[i]!;
      const along = this.distances[i]! + snapshot.speed[i]! * elapsedS;
      this.placedSegment = segment;
      this.placedAlong = Math.max(0, Math.min(segment.lengthM, along));
      this.placedSpeed = along >= segment.lengthM || along <= 0 ? 0 : snapshot.speed[i]!;
    }
    const w = this.glides[i] ? 0 : this.blendWeight;
    if (w > 0) {
      out.x += this.offX[i]! * w;
      out.y += this.offY[i]! * w;
      out.heading += this.offH[i]! * w;
    }
    return out;
  }

  private glidePose(i: number, elapsedS: number, out: Pose): Pose {
    const spanS = this.glideToS - this.glideFromS;
    const t = Math.max(0, Math.min(1, (elapsedS - this.glideFromS) / spanS));
    const t2 = t * t,
      t3 = t2 * t;
    const u0 = this.u0[i]!,
      u1 = this.u1[i]!,
      d0 = spanS * this.m0[i]!,
      d1 = spanS * this.m1[i]!;
    const u =
      (2 * t3 - 3 * t2 + 1) * u0 + (t3 - 2 * t2 + t) * d0 + (3 * t2 - 2 * t3) * u1 + (t3 - t2) * d1;
    const speed =
      ((6 * t2 - 6 * t) * u0 +
        (3 * t2 - 4 * t + 1) * d0 +
        (6 * t - 6 * t2) * u1 +
        (3 * t2 - 2 * t) * d1) /
      spanS;
    const first = this.pathFirst[i]!,
      last = first + this.pathCount[i]! - 1;
    let k = first;
    while (k < last && u >= this.pathStart[k + 1]!) k++;
    const segment = this.path[k]!;
    const along = Math.max(0, Math.min(segment.lengthM, u - this.pathStart[k]!));
    const { polyline, cumulative } = segment;
    let x: number, y: number;
    if (along <= 0) ({ x, y } = polyline[0]!);
    else if (along >= cumulative[cumulative.length - 1]!)
      ({ x, y } = polyline[polyline.length - 1]!);
    else {
      const j = segmentAtDistance(cumulative, along);
      const fraction = (along - cumulative[j]!) / (cumulative[j + 1]! - cumulative[j]!);
      const a = polyline[j]!,
        b = polyline[j + 1]!;
      x = a.x + (b.x - a.x) * fraction;
      y = a.y + (b.y - a.y) * fraction;
    }
    // TASK-540: the body points from its rear axle, back along the way of the glide and then the
    // segments driven before it, to its front.
    const rear = this.rear;
    const axleM = rearAxles[this.snapshot!.vclass[i]!]!;
    let back = along - axleM,
      j = k;
    while (back < 0 && j > first) back += this.path[--j]!.lengthM;
    if (back >= 0) pointInto(this.path[j]!, back, rear);
    else {
      const start = this.path[first]!;
      const to = this.segments[i]!;
      const driven = this.drivenFor(this.snapshot!.id[i]!);
      const after = start === to ? 0 : driven.indexOf(start) + 1;
      behindInto(
        this.city!,
        start,
        0,
        -back,
        after > 0 || start === to ? driven : none,
        after,
        rear,
      );
    }
    const heading = Math.atan2(y - rear.y, x - rear.x);
    // A lane change runs on the snapshot's lane, back in time.
    let lateral = 0,
      yaw = 0;
    if (k === last) ({ lateral, yaw } = this.laneChange(i, elapsedS));
    const w = 1 - smoothstep(t);
    out.x = x - Math.sin(heading) * lateral + this.offX[i]! * w;
    out.y = y + Math.cos(heading) * lateral + this.offY[i]! * w;
    out.heading = heading + yaw + this.offH[i]! * w;
    this.placedSegment = segment;
    this.placedAlong = along;
    this.placedSpeed = speed;
    return out;
  }

  private readonly rear = { x: 0, y: 0 };
  private readonly lane = { lateral: 0, yaw: 0 };
  private laneChange(i: number, elapsedS: number) {
    const snapshot = this.snapshot!;
    const lateralM = snapshot.lateralM[i]!,
      widthM = this.widths[i]!,
      durationS = this.durationS;
    const lane = this.lane;
    lane.lateral = lane.yaw = 0;
    if (!(lateralM === 0 || durationS === 0)) {
      const progress = Math.min(
        1,
        Math.max(0, 1 - Math.abs(lateralM) / widthM + elapsedS / durationS),
      );
      const smooth = progress * progress * (3 - 2 * progress);
      lane.lateral = Math.sign(lateralM) * widthM * (1 - smooth);
      lane.yaw = -Math.sign(lateralM) * 0.12 * 4 * progress * (1 - progress);
    }
    return lane;
  }

  /** The pose by the snapshot alone, without the correction (as the engine has it), carried on
   * (or back, before the snapshot) along its segment at its speed. */
  snapshotPose(i: number, elapsedS: number, out: Pose): Pose {
    const snapshot = this.snapshot!;
    if ((snapshot.poseLane?.[i] ?? -1) >= 0) {
      out.x = snapshot.x[i]!;
      out.y = snapshot.y[i]!;
      out.heading = snapshot.heading[i]!;
      return out;
    }
    // TASK-540: the front carried on along its segment, the body pointing to it from its rear axle.
    const segment = this.segments[i]!;
    const position = Math.min(segment.lengthM, this.distances[i]! + snapshot.speed[i]! * elapsedS);
    let x: number, y: number;
    if (elapsedS !== 0) ({ x, y } = pointInto(segment, position, this.rear));
    else {
      x = snapshot.x[i]!;
      y = snapshot.y[i]!;
    }
    const rear = behindInto(
      this.city!,
      segment,
      position,
      rearAxles[snapshot.vclass[i]!]!,
      this.drivenFor(snapshot.id[i]!),
      0,
      this.rear,
    );
    const heading = Math.atan2(y - rear.y, x - rear.x);
    const { lateral, yaw } = this.laneChange(i, elapsedS);
    out.x = x - Math.sin(heading) * lateral;
    out.y = y + Math.cos(heading) * lateral;
    out.heading = heading + yaw;
    return out;
  }
}
