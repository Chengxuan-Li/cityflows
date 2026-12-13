import { headingAtDistance, pointAtDistance, segmentAtDistance } from '../geo/polyline';
import type { CLane, CMovement, CompiledCity } from '../network';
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

/** Shared motion cache: geometry belongs to the loaded run, even after a live edit. */
export class VehiclePoses {
  snapshot: PresentationSnapshot | null = null;
  private segments: Segment[] = [];
  private distances = new Float64Array(0);
  private widths = new Float32Array(0);
  private durationS = 0;
  private city: CompiledCity | undefined;

  setGeometry(city: CompiledCity, durationS = this.durationS) {
    this.city = city;
    this.durationS = durationS;
  }

  update(snapshot: PresentationSnapshot) {
    // TASK-523: a snapshot that cannot be placed (no geometry yet) leaves none, not half of one.
    this.snapshot = null;
    if (this.distances.length < snapshot.count) {
      this.distances = new Float64Array(snapshot.count);
      this.widths = new Float32Array(snapshot.count);
    }
    for (let i = 0; i < snapshot.count; i++) {
      if ((snapshot.poseLane?.[i] ?? -1) >= 0) {
        this.widths[i] = 0;
        continue;
      }
      const lane = snapshot.motionLane?.[i] ?? snapshot.lane[i]!;
      const segment = lane >= 0 ? this.city!.lanes[lane]! : this.city!.movements[-lane - 1]!;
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
    this.snapshot = snapshot;
  }

  /** The pose of vehicle `i` `elapsedS` after the snapshot, into `out` (TASK-523: one object
   * for a frame's vehicles, not four per vehicle; the same arithmetic as `advanceAlong` and
   * `laneChangePose`, to the bit). */
  at(i: number, elapsedS: number, out: Pose = { x: 0, y: 0, heading: 0 }): Pose {
    const snapshot = this.snapshot!;
    if ((snapshot.poseLane?.[i] ?? -1) >= 0) {
      out.x = snapshot.x[i]!;
      out.y = snapshot.y[i]!;
      out.heading = snapshot.heading[i]!;
      return out;
    }
    let x: number, y: number, heading: number;
    if (elapsedS > 0) {
      const segment = this.segments[i]!;
      const { polyline, cumulative } = segment;
      const position = Math.min(
        segment.lengthM,
        this.distances[i]! + snapshot.speed[i]! * elapsedS,
      );
      // Indexed, not `at(-1)`: on a typed array that boxes its number (117 MB in 20 s, TASK-523).
      if (position <= 0) ({ x, y } = polyline[0]!);
      else if (position >= cumulative[cumulative.length - 1]!)
        ({ x, y } = polyline[polyline.length - 1]!);
      else {
        const k = segmentAtDistance(cumulative, position);
        const fraction = (position - cumulative[k]!) / (cumulative[k + 1]! - cumulative[k]!);
        const a = polyline[k]!,
          b = polyline[k + 1]!;
        x = a.x + (b.x - a.x) * fraction;
        y = a.y + (b.y - a.y) * fraction;
      }
      heading = headingAtDistance(polyline, cumulative, position);
    } else {
      x = snapshot.x[i]!;
      y = snapshot.y[i]!;
      heading = snapshot.heading[i]!;
    }
    const lateralM = snapshot.lateralM[i]!,
      widthM = this.widths[i]!,
      durationS = this.durationS;
    let lateral = 0,
      yaw = 0;
    if (!(lateralM === 0 || durationS === 0)) {
      const progress = Math.min(
        1,
        Math.max(0, 1 - Math.abs(lateralM) / widthM + elapsedS / durationS),
      );
      const smooth = progress * progress * (3 - 2 * progress);
      lateral = Math.sign(lateralM) * widthM * (1 - smooth);
      yaw = -Math.sign(lateralM) * 0.12 * 4 * progress * (1 - progress);
    }
    out.x = x - Math.sin(heading) * lateral;
    out.y = y + Math.cos(heading) * lateral;
    out.heading = heading + yaw;
    return out;
  }
}
