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
  /** TASK-523: a new snapshot corrects each car a little (the motion between snapshots is a
   * guess); the correction is blended in over `blendMs` of wall time, not drawn as a jump. */
  static blendMs = 150;
  private offX = new Float32Array(0);
  private offY = new Float32Array(0);
  private offH = new Float32Array(0);
  private blending = false;
  private blendFromMs = -Infinity;
  private blendWeight = 0;
  private lastElapsedS = 0;
  private drawnX = new Float32Array(0);
  private drawnY = new Float32Array(0);
  private drawnH = new Float32Array(0);
  private drawnStamp = new Uint32Array(0);
  private stamp = 0;
  private readonly scratch: Pose = { x: 0, y: 0, heading: 0 };

  setGeometry(city: CompiledCity, durationS = this.durationS) {
    this.city = city;
    this.durationS = durationS;
  }

  update(snapshot: PresentationSnapshot) {
    const carried = this.recordDrawn(snapshot);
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
    this.carryOffsets(snapshot, carried);
  }

  /** Where each car of the outgoing snapshot was last drawn, by id. */
  private recordDrawn(next: PresentationSnapshot): boolean {
    const previous = this.snapshot;
    if (!previous?.count || !this.city) return false;
    let maxId = 0;
    for (let j = 0; j < previous.count; j++) maxId = Math.max(maxId, previous.id[j]!);
    for (let i = 0; i < next.count; i++) maxId = Math.max(maxId, next.id[i]!);
    if (this.drawnStamp.length <= maxId) {
      const size = Math.max(maxId + 1, this.drawnStamp.length * 2);
      this.drawnX = new Float32Array(size);
      this.drawnY = new Float32Array(size);
      this.drawnH = new Float32Array(size);
      this.drawnStamp = new Uint32Array(size);
      this.stamp = 0;
    }
    this.stamp = (this.stamp + 1) >>> 0 || 1;
    if (this.stamp === 1) this.drawnStamp.fill(0);
    const elapsedS = this.lastElapsedS;
    const pose = this.scratch;
    for (let j = 0; j < previous.count; j++) {
      this.at(j, elapsedS, pose);
      const id = previous.id[j]!;
      this.drawnX[id] = pose.x;
      this.drawnY[id] = pose.y;
      this.drawnH[id] = pose.heading;
      this.drawnStamp[id] = this.stamp;
    }
    return true;
  }

  private carryOffsets(snapshot: PresentationSnapshot, carried: boolean) {
    if (this.offX.length < snapshot.count) {
      this.offX = new Float32Array(snapshot.count);
      this.offY = new Float32Array(snapshot.count);
      this.offH = new Float32Array(snapshot.count);
    }
    this.blending = false;
    const pose = this.scratch;
    for (let i = 0; i < snapshot.count; i++) {
      this.offX[i] = this.offY[i] = this.offH[i] = 0;
      const id = snapshot.id[i]!;
      if (!carried || this.drawnStamp[id] !== this.stamp) continue;
      this.snapshotPose(i, 0, pose);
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

  /** The share of the last correction still shown: 1 at the snapshot, 0 `blendMs` later. */
  private weight() {
    if (!this.blending) return 0;
    const k = (performance.now() - this.blendFromMs) / VehiclePoses.blendMs;
    if (k >= 1) {
      this.blending = false;
      return 0;
    }
    const s = Math.max(0, k);
    return 1 - s * s * (3 - 2 * s);
  }

  /** The pose of vehicle `i` `elapsedS` after the snapshot, into `out` (TASK-523: one object
   * for a frame's vehicles, not four per vehicle; the same arithmetic as `advanceAlong` and
   * `laneChangePose`, to the bit). */
  at(i: number, elapsedS: number, out: Pose = { x: 0, y: 0, heading: 0 }): Pose {
    // Once a frame (its first car): how much of the last correction is still shown.
    if (i === 0 || elapsedS !== this.lastElapsedS) this.blendWeight = this.weight();
    this.lastElapsedS = elapsedS;
    this.snapshotPose(i, elapsedS, out);
    const w = this.blendWeight;
    if (w > 0) {
      out.x += this.offX[i]! * w;
      out.y += this.offY[i]! * w;
      out.heading += this.offH[i]! * w;
    }
    return out;
  }

  /** The pose by the snapshot alone, without the blended correction (as the engine has it). */
  snapshotPose(i: number, elapsedS: number, out: Pose): Pose {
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
