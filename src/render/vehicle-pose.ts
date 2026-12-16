import { headingAtDistance, pointAtDistance } from '../geo/polyline';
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

export function distanceAlong(segment: Segment, x: number, y: number): number {
  let nearest = Infinity;
  let distance = 0;
  for (let i = 1; i < segment.polyline.length; i++) {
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

export function advanceAlong(segment: Segment, distance: number, speed: number, elapsedS: number) {
  const position = Math.min(segment.lengthM, distance + speed * elapsedS);
  return {
    ...pointAtDistance(segment.polyline, segment.cumulative, position),
    heading: headingAtDistance(segment.polyline, segment.cumulative, position),
  };
}

const isMovement = (segment: Segment): segment is CMovement => 'fromLane' in segment;
const rearAxles = vehicleClasses.map((name) => style.vehicleClasses[name].rearAxleM);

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
  let at = frontM - back;
  for (let k = 0; at < 0; k++) {
    const previous = driven[k] ?? (isMovement(segment) ? city.lanes[segment.fromLane] : undefined);
    if (!previous) {
      const start = segment.polyline[0]!;
      const heading = headingAtDistance(segment.polyline, segment.cumulative, 0);
      return { x: start.x + Math.cos(heading) * at, y: start.y + Math.sin(heading) * at };
    }
    segment = previous;
    at += segment.lengthM;
  }
  return pointAtDistance(segment.polyline, segment.cumulative, at);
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

/** Shared motion cache: geometry belongs to the loaded run, even after a live edit.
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
  private driven = new Map<number, Segment[]>();
  private current = new Map<number, Segment>();

  setGeometry(city: CompiledCity, durationS = this.durationS) {
    if (city !== this.city) {
      this.driven.clear();
      this.current.clear();
    }
    this.city = city;
    this.durationS = durationS;
  }

  /** The segments driven before `segment`, from those before `last`, as one id's snapshots show
   * them: none after a lane change or a jump the city's links do not explain. */
  private drivenBefore(last: Segment | undefined, segment: Segment, before: Segment[]) {
    if (!last || last === segment) return before;
    const lanes = this.city!.lanes;
    if (isMovement(segment)) return lanes[segment.fromLane] === last ? [last, ...before] : [];
    if (isMovement(last)) return lanes[last.toLane] === segment ? [last, ...before] : [];
    const movement = last.out.find((m) => this.city!.movements[m]!.toLane === segment.idx);
    return movement === undefined ? [] : [this.city!.movements[movement]!, last, ...before];
  }

  update(snapshot: PresentationSnapshot) {
    this.snapshot = snapshot;
    if (this.distances.length < snapshot.count) {
      this.distances = new Float64Array(snapshot.count);
      this.widths = new Float32Array(snapshot.count);
    }
    const driven = new Map<number, Segment[]>();
    const current = new Map<number, Segment>();
    for (let i = 0; i < snapshot.count; i++) {
      if ((snapshot.poseLane?.[i] ?? -1) >= 0) {
        this.widths[i] = 0;
        continue;
      }
      const lane = snapshot.motionLane?.[i] ?? snapshot.lane[i]!;
      const segment = lane >= 0 ? this.city!.lanes[lane]! : this.city!.movements[-lane - 1]!;
      const id = snapshot.id[i]!;
      driven.set(
        id,
        this.drivenBefore(this.current.get(id), segment, this.driven.get(id) ?? []).slice(0, 3),
      );
      current.set(id, segment);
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
    this.driven = driven;
    this.current = current;
  }

  /** The pose of vehicle `i` `elapsedS` after the snapshot, into `out` (TASK-523: one object
   * for a frame's vehicles). */
  at(i: number, elapsedS: number, out: Pose = { x: 0, y: 0, heading: 0 }): Pose {
    const snapshot = this.snapshot!;
    if ((snapshot.poseLane?.[i] ?? -1) >= 0) {
      out.x = snapshot.x[i]!;
      out.y = snapshot.y[i]!;
      out.heading = snapshot.heading[i]!;
      return out;
    }
    const segment = this.segments[i]!;
    const frontM = Math.min(segment.lengthM, this.distances[i]! + snapshot.speed[i]! * elapsedS);
    const front =
      elapsedS > 0
        ? pointAtDistance(segment.polyline, segment.cumulative, frontM)
        : { x: snapshot.x[i]!, y: snapshot.y[i]! };
    const rear = pointBehind(
      this.city!,
      segment,
      frontM,
      rearAxles[snapshot.vclass[i]!]!,
      this.driven.get(snapshot.id[i]!) ?? [],
    );
    const pose = { ...front, heading: Math.atan2(front.y - rear.y, front.x - rear.x) };
    const { lateral, yaw } = laneChangePose(
      snapshot.lateralM[i]!,
      this.widths[i]!,
      this.durationS,
      elapsedS,
    );
    out.x = pose.x - Math.sin(pose.heading) * lateral;
    out.y = pose.y + Math.cos(pose.heading) * lateral;
    out.heading = pose.heading + yaw;
    return out;
  }
}
