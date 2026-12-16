import type { Vec2 } from '../../geo/vec2';
import type { LabBuilding, LabTown } from './town';

// TASK-553: the Building lab's street camera. A pedestrian on the far side of the street looks
// along it, up at the lab's own building (Single) or at a stretch of a stock's row (Stock), from
// as near as still shows them whole, so the buildings are judged as a street shows them: beside
// their neighbours, over the street's width, from eye height.

/** A pedestrian's eye, m above the ground. */
export const eyeHeightM = 1.7;
/** The 3D view's vertical field of view, degrees (render3d/scene.ts). */
export const viewFovDeg = 45;
/** The share of the frame's half width and half height the buildings may fill. */
const fill = 0.9;
/** The look's angle to the street, degrees, at most: nearer the buildings than this the view
 *  would face them rather than look along the street. */
const steepestDeg = 40;
/** Where the eye stands across the street: the share of the way from its middle to the plots. */
const pavement = 0.75;
/** A building closer than this to the west of the framed ones hides their west face, m. */
const besideM = 4;
/** Stock: the buildings of the row framed whole, round its middle. */
export const stretch = 3;

type Box = { minX: number; minY: number; maxX: number; maxY: number };
export type Point3 = { x: number; y: number; h: number };

export interface StreetView {
  /** Where the pedestrian stands, and how high their eye is. */
  eye: Vec2;
  eyeHeightM: number;
  /** The point looked at, on the way to the framed buildings' street front, and its height. */
  target: Vec2;
  targetHeightM: number;
  /** The middle of the framed buildings' street front. */
  aim: Vec2;
  /** The street (its y) and the buildings framed whole. */
  streetY: number;
  framed: LabBuilding[];
}

const boxOf = (points: readonly Vec2[]): Box => ({
  minX: Math.min(...points.map((p) => p.x)),
  minY: Math.min(...points.map((p) => p.y)),
  maxX: Math.max(...points.map((p) => p.x)),
  maxY: Math.max(...points.map((p) => p.y)),
});

/** A building's height as the 3D view raises its walls (`height`, else 3 m a storey, else
 *  10 m), and room for a roof over its middle: 0.4 of its box's narrower side, 6 m at most. */
export function heightsM(b: LabBuilding) {
  const tag = (key: string) => Number(b.tags.find(([k]) => k === key)?.[1]);
  const walls =
    tag('height') > 0
      ? tag('height')
      : tag('building:levels') > 0
        ? 3 * tag('building:levels')
        : 10;
  const box = boxOf(b.outline.outer);
  return { walls, roof: Math.min(6, 0.4 * Math.min(box.maxX - box.minX, box.maxY - box.minY)) };
}

/** The points of a building the street view frames from `eye`: the corners of its box's face on
 *  the street (north -1, south 1) and, with `west` and the eye beyond its west end, of its west
 *  face, at the ground and the wall top, and a roof's ridge over the box's middle, which a
 *  pedestrian sees set back. The faces behind are hidden from the street. */
export function framePoints(b: LabBuilding, side: -1 | 1, eye: Vec2, west = true): Point3[] {
  const r = boxOf(b.outline.outer),
    { walls, roof } = heightsM(b);
  const front = side < 0 ? r.maxY : r.minY,
    rear = side < 0 ? r.minY : r.maxY;
  const corners = [
    { x: r.minX, y: front },
    { x: r.maxX, y: front },
    ...(west && eye.x < r.minX ? [{ x: r.minX, y: rear }] : []),
  ];
  return [
    ...corners.flatMap((c) => [0, walls].map((h) => ({ ...c, h }))),
    { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2, h: walls + roof },
  ];
}

/** Where `p` shows from `eye` looking at `target`: x and y from -1 to 1 across the frame of
 *  `aspect` (width over height), z the distance ahead. */
export function project(
  eye: Point3,
  target: Point3,
  p: Point3,
  aspect: number,
  fovDeg = viewFovDeg,
) {
  const sub = (a: Point3, b: Point3) => ({ x: a.x - b.x, y: a.y - b.y, h: a.h - b.h });
  const dot = (a: Point3, b: Point3) => a.x * b.x + a.y * b.y + a.h * b.h;
  const unit = (a: Point3) => {
    const l = Math.hypot(a.x, a.y, a.h);
    return { x: a.x / l, y: a.y / l, h: a.h / l };
  };
  const ahead = unit(sub(target, eye));
  // Right: ahead × up; up on screen: right × ahead.
  const right = unit({ x: ahead.y, y: -ahead.x, h: 0 });
  const up = {
    x: right.y * ahead.h - right.h * ahead.y,
    y: right.h * ahead.x - right.x * ahead.h,
    h: right.x * ahead.y - right.y * ahead.x,
  };
  const v = sub(p, eye);
  const z = dot(v, ahead);
  const t = Math.tan((fovDeg * Math.PI) / 360);
  return { x: dot(v, right) / (z * t * aspect), y: dot(v, up) / (z * t), z };
}

/** The town's east–west streets: their y. */
const streetsOf = (town: LabTown) =>
  town.roads.filter((line) => line.every((p) => p.y === line[0]!.y)).map((line) => line[0]!.y);

/** The own buildings that front the street at `y` on its north side (-1) or south side (1): their
 *  plot reaches to within 10 m of it. */
const fronting = (town: LabTown, y: number, side: -1 | 1) =>
  town.buildings.filter((b) => {
    const gap = side < 0 ? y - b.plot.maxY : b.plot.minY - y;
    return !b.neighbour && gap >= 0 && gap <= 10;
  });

/** The street view of the town, for a frame of `aspect` (width over height). Single: the street
 *  in front of the building. Stock: the street with the most buildings on both sides (of those
 *  that tie, the one nearest the town's middle); the row on its north side (or the side with more
 *  buildings), the middle `stretch` of it framed whole. The eye stands west of them on the far
 *  pavement, looks at the middle of what it frames, up or down, and steps back along the street
 *  until all of it fits. */
export function streetView(town: LabTown, aspect: number, fovDeg = viewFovDeg): StreetView {
  const own = town.buildings.filter((b) => !b.neighbour);
  const all = boxOf(own.flatMap((b) => b.outline.outer));
  const middleY = (all.minY + all.maxY) / 2;
  const candidates = streetsOf(town).map((y) => {
    const north = fronting(town, y, -1),
      south = fronting(town, y, 1);
    return {
      y,
      north,
      south,
      score: [Math.min(north.length, south.length), north.length + south.length],
    };
  });
  candidates.sort(
    (a, b) =>
      b.score[0]! - a.score[0]! ||
      b.score[1]! - a.score[1]! ||
      Math.abs(a.y - middleY) - Math.abs(b.y - middleY),
  );
  const street = candidates[0];
  if (!street || street.north.length + street.south.length === 0)
    throw new Error('The town has no street in front of its buildings.');
  const side: -1 | 1 = street.north.length >= street.south.length ? -1 : 1;
  const row = (side < 0 ? street.north : street.south).toSorted(
    (a, b) => a.plot.minX + a.plot.maxX - b.plot.minX - b.plot.maxX,
  );
  const start = Math.max(0, Math.floor((row.length - stretch) / 2));
  const framed = row.slice(start, start + stretch);
  const box = boxOf(framed.flatMap((b) => b.outline.outer));
  // The street front: the framed buildings' face nearest the street, and the plots' edge.
  const front = side < 0 ? box.maxY : box.minY;
  const plotEdge =
    side < 0
      ? Math.max(...framed.map((b) => b.plot.maxY))
      : Math.min(...framed.map((b) => b.plot.minY));
  // On the far pavement: three quarters of the way from the street's middle to the far plots.
  const eyeY = street.y - side * pavement * Math.abs(street.y - plotEdge);
  const aim = { x: (box.minX + box.maxX) / 2, y: front };
  const rad = Math.PI / 180;
  // The first building's west face, unless a building stands close beside it (dense neighbours).
  const first = boxOf(framed[0]!.outline.outer);
  const westOpen = !town.buildings.some((b) => {
    const o = boxOf(b.outline.outer);
    return (
      !framed.includes(b) &&
      o.maxX <= first.minX &&
      o.maxX > first.minX - besideM &&
      o.minY < first.maxY &&
      o.maxY > first.minY
    );
  });
  const pointsFrom = (eye: Point3) =>
    framed.flatMap((b, i) => framePoints(b, side, eye, i === 0 && westOpen));
  // The look from `eye`: to the middle of the points' bearings and of their elevations.
  const look = (eye: Point3) => {
    const corners = pointsFrom(eye);
    const bearings = corners.map((p) => Math.atan2(p.y - eye.y, p.x - eye.x));
    const elevations = corners.map((p) =>
      Math.atan2(p.h - eye.h, Math.hypot(p.x - eye.x, p.y - eye.y)),
    );
    const bearing = (Math.min(...bearings) + Math.max(...bearings)) / 2,
      elevation = (Math.min(...elevations) + Math.max(...elevations)) / 2;
    return {
      x: Math.cos(elevation) * Math.cos(bearing),
      y: Math.cos(elevation) * Math.sin(bearing),
      h: Math.sin(elevation),
    };
  };
  const across = Math.abs(eyeY - front);
  let back = across / Math.tan(steepestDeg * rad);
  let eye: Point3 = { x: aim.x - back, y: eyeY, h: eyeHeightM };
  for (; back < 2000; back += 0.5) {
    eye = { x: aim.x - back, y: eyeY, h: eyeHeightM };
    const d = look(eye);
    const ahead = { x: eye.x + d.x, y: eye.y + d.y, h: eye.h + d.h };
    const fits = pointsFrom(eye).every((p) => {
      const s = project(eye, ahead, p, aspect, fovDeg);
      return s.z > 0 && Math.abs(s.x) <= fill && Math.abs(s.y) <= fill;
    });
    if (fits) break;
  }
  // The target: as far along the look as the aim, but no farther than keeps the street's near
  // ground in view, which the 3D view clips nearer than a tenth of the target's distance.
  const d = look(eye);
  const elevation = Math.asin(d.h);
  let reach = Math.hypot(aim.x - eye.x, aim.y - eye.y) / Math.cos(elevation);
  const below = (fovDeg / 2) * rad - elevation;
  if (below > 0) {
    // Where the frame's lower edge meets the ground, as deep along the look as it lies.
    const depth = (eyeHeightM / Math.sin(below)) * Math.cos((fovDeg / 2) * rad);
    reach = Math.min(reach, 8 * depth);
  }
  return {
    eye: { x: eye.x, y: eye.y },
    eyeHeightM,
    target: { x: eye.x + reach * d.x, y: eye.y + reach * d.y },
    targetHeightM: eyeHeightM + reach * d.h,
    aim,
    streetY: street.y,
    framed,
  };
}
