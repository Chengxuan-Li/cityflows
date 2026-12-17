import { MIN_BUILDING_WIDTH_M } from './footprints';
import {
  cleanRing,
  contains,
  dist,
  isSimple,
  lerp,
  minWidth,
  signedArea,
  type Point,
} from './geometry';
import type { Plot } from './types';

/**
 * TASK-558: outlines drawn in a straight plot's own frame. A perimeter plot with a two-point front
 * and back (`parcels.ts`) is a quadrilateral; (s, t) maps to the point a share s across it from
 * its first side and a share t from its front to its back, bilinearly. Lines of constant s or t
 * map to straight segments, so an outline whose edges run along them (an L, a U round a light
 * court, a band) maps to a polygon whose walls stay square to the front where the plot's sides
 * are, and inside the plot, its party walls on the plot's sides.
 */

export interface Frame {
  /** Front and back width, metres. */
  front: number;
  back: number;
  /** Plot depth, metres. */
  depth: number;
  at(s: number, t: number): Point;
}

export function frameOf(plot: Plot): Frame | null {
  if (!plot.front || !plot.back || plot.front.length !== 2 || plot.back.length !== 2) return null;
  const [f0, f1] = plot.front as [Point, Point],
    [b0, b1] = plot.back as [Point, Point];
  const front = dist(f0, f1),
    back = dist(b0, b1);
  if (front < 1 || back < 1 || plot.depth <= 0) return null;
  return {
    front,
    back,
    depth: plot.depth,
    at: (s, t) => lerp(lerp(f0, f1, s), lerp(b0, b1, s), t),
  };
}

/** A share s across the plot that is `m` metres wide at its narrower end. */
export const across = (frame: Frame, m: number) => m / Math.min(frame.front, frame.back);
/** A share t of the depth, `m` metres behind the front. */
export const behind = (frame: Frame, m: number) => Math.min(1, m / frame.depth);

/** The outline of (s, t) corners, counter-clockwise in the frame; null where it is not a clean
 * building inside the plot. */
export function outline(plot: Plot, frame: Frame, st: [number, number][]): Point[] | null {
  const ring = cleanRing(st.map(([s, t]) => frame.at(s, t)));
  const ok =
    ring.length >= 3 &&
    signedArea(ring) >= 15 &&
    isSimple(ring) &&
    minWidth(ring) >= MIN_BUILDING_WIDTH_M &&
    contains(plot.ring, ring);
  return ok ? ring : null;
}

/** The narrowest width in metres of the part of the frame between shares s0 and s1, along the
 * front and back. */
export const widthBetween = (frame: Frame, s0: number, s1: number) =>
  (s1 - s0) * Math.min(frame.front, frame.back);
