import {
  serviceDwellS,
  trainDefaults,
  type TrainKind,
  type TrainRoute,
} from '../../network/trains';

/** Metres along the path of the train's centre: a terminal route runs on past its turnaround. */
export interface Piece {
  fromM: number;
  toM: number;
  /** Squared speed at `fromM`, and its slope over distance (twice the acceleration). */
  w: number;
  slope: number;
  /** The timetable's time at `fromM` after the departure, and the dwell time in it. */
  timeS: number;
  dwellS: number;
}
export interface PathStop {
  atM: number;
  dwellS: number;
  /** Timetable arrival after the departure. */
  arrivalS: number;
  /** Index in `TrainRoute.stops`, or -1 at a turnaround without a platform stop. */
  stop: number;
}
export interface Motion {
  halfM: number;
  accelerationMps2: number;
  startM: number;
  endM: number;
  /** Centre position of the turnaround, or Infinity. */
  turnM: number;
  pieces: Piece[];
  stops: PathStop[];
}

export const serviceAccelerationMps2 = (kind: TrainKind) =>
  kind === 'tram' ? 1 : trainDefaults.accelerationMps2;

/** The timetable's phases as squared speed over path distance: the fastest lawful run, so every
 * feasible run lies on or under it. */
export function routeMotion(route: TrainRoute): Motion {
  const startM = route.phases[0]!.positionM;
  const pieces: Piece[] = [],
    stops: PathStop[] = [];
  const returnS =
    route.turnaroundS === undefined ? Infinity : route.turnaroundS + serviceDwellS(route.kind);
  let atM = startM,
    turnM = Infinity,
    dwellS = 0;
  for (const p of route.phases) {
    if (p.speedMps === 0 && p.acceleration === 0) {
      if (p.timeS === route.turnaroundS) turnM = atM;
      stops.push({
        atM,
        dwellS: p.durationS,
        arrivalS: p.timeS,
        stop: route.stops.findIndex((s) => Math.abs(s.arrivalS - p.timeS) < 1e-6),
      });
      dwellS += p.durationS;
      continue;
    }
    const rate = p.timeS >= returnS - 1e-9 ? -p.acceleration : p.acceleration;
    const speed = Math.abs(p.speedMps);
    const toM = atM + speed * p.durationS + (rate * p.durationS ** 2) / 2;
    pieces.push({ fromM: atM, toM, w: speed ** 2, slope: 2 * rate, timeS: p.timeS, dwellS });
    atM = toM;
  }
  return {
    halfM: trainDefaults[route.kind].lengthM / 2,
    accelerationMps2: serviceAccelerationMps2(route.kind),
    startM,
    endM: atM,
    turnM,
    pieces,
    stops,
  };
}

/** Route position (the old table's coordinate) of a path position. */
export const routePosition = (motion: Motion, atM: number) =>
  atM <= motion.turnM ? atM : 2 * motion.turnM - atM;

export interface Body {
  atM: number;
  /** Squared speed. */
  w: number;
  piece: number;
}
/** Rounding allowance on squared speed. */
const W_EPS = 1e-6;
/** Rounding allowance at a stop. */
const SNAP_M = 1e-5;
/** Moves `body` for at most `leftS` along its motion, under `limitM` (the centre position it must
 * be able to stop at) and the timetable's speed scaled by `scale` (on squared speed; a train
 * keeping its margin). Ends at `untilM` (the next stop, or the path's end); returns the time left. */
export function advance(
  motion: Motion,
  body: Body,
  leftS: number,
  limitM: number,
  untilM: number,
  scale: number,
): number {
  const brake = 2 * motion.accelerationMps2;
  while (leftS > 1e-12 && body.atM < untilM) {
    let piece = motion.pieces[body.piece]!;
    while (body.atM >= piece.toM - 1e-9 && body.piece < motion.pieces.length - 1)
      piece = motion.pieces[++body.piece]!;
    // In (distance, squared speed) every line is straight: the timetable's, the braking line to
    // the authority's end, and the train's own.
    const slope = piece.slope * scale;
    const top = Math.max(0, (piece.w + piece.slope * (body.atM - piece.fromM)) * scale);
    const free = Math.max(0, brake * (limitM - body.atM));
    const k =
      body.w > top + W_EPS || body.w >= free - W_EPS
        ? -brake
        : body.w >= top - W_EPS
          ? slope
          : brake;
    let reach = Math.min(piece.toM, untilM) - body.atM;
    if (body.w < top - W_EPS && k > slope) reach = Math.min(reach, (top - body.w) / (k - slope));
    if (body.w > top + W_EPS && k < slope) reach = Math.min(reach, (body.w - top) / (slope - k));
    if (body.w < free - W_EPS && k > -brake) reach = Math.min(reach, (free - body.w) / (k + brake));
    if (k < 0) reach = Math.min(reach, body.w / -k);
    const u = Math.sqrt(body.w);
    const v = Math.sqrt(Math.max(0, body.w + k * reach));
    // Standing at the end of its authority.
    if (u + v < 1e-6 && free < W_EPS) {
      body.w = 0;
      return 0;
    }
    if (u + v === 0) throw new Error('A train stands on an open line');
    const needS = (2 * reach) / (u + v);
    if (needS >= leftS) {
      const speed = Math.max(0, u + (k / 2) * leftS);
      body.atM = Math.min(body.atM + ((u + speed) / 2) * leftS, untilM);
      body.w = speed ** 2;
      return 0;
    }
    body.atM += reach;
    body.w = Math.max(0, body.w + k * reach);
    leftS -= needS;
    if (untilM - body.atM < SNAP_M) body.atM = untilM;
  }
  return leftS;
}

function pieceAt(motion: Motion, atM: number) {
  let low = 0,
    high = motion.pieces.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (motion.pieces[mid]!.fromM < atM - 1e-7) low = mid;
    else high = mid - 1;
  }
  return motion.pieces[low]!;
}
/** The timetable's squared speed at a path position. */
export function speedSquaredAt(motion: Motion, atM: number) {
  const piece = pieceAt(motion, atM);
  const along = Math.max(0, Math.min(atM, piece.toM) - piece.fromM);
  return Math.max(0, piece.w + piece.slope * along);
}

/** The timetable's time at a path position, after the departure; `marginShare` stretches running
 * time and leaves dwell. At a stop, the time of arrival. */
export function timeAtPath(motion: Motion, atM: number, marginShare = 0) {
  const piece = pieceAt(motion, atM);
  const along = Math.max(0, Math.min(atM, piece.toM) - piece.fromM);
  const speeds = Math.sqrt(piece.w) + Math.sqrt(Math.max(0, piece.w + piece.slope * along));
  const t = piece.timeS + (speeds > 0 ? (2 * along) / speeds : 0);
  return (t - piece.dwellS) * (1 + marginShare) + piece.dwellS;
}
