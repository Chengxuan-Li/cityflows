import type { SimParams } from '../schema';

export function idmAcceleration(
  params: SimParams['idm'],
  speed: number,
  desiredSpeed: number,
  leaderSpeed: number,
  bumperGap: number,
): number {
  const { aMps2, bMps2, minGapM, headwayS } = params;
  const closing = (speed * (speed - leaderSpeed)) / (2 * Math.sqrt(aMps2 * bMps2));
  const desiredGap = minGapM + Math.max(0, speed * headwayS + closing);
  // TASK-540: above its desired speed (onto a slower road) a driver slows at no more than bMps2,
  // the free-road term of Treiber and Kesting's improved IDM; IDM's own braked at up to 10 m/s².
  const free =
    speed > desiredSpeed
      ? -bMps2 * (1 - (desiredSpeed / speed) ** ((4 * aMps2) / bMps2))
      : aMps2 * (1 - (speed / desiredSpeed) ** 4);
  return free - aMps2 * (desiredGap / Math.max(0.01, bumperGap)) ** 2;
}

/** TASK-443: the acceleration that stands at a line `distance` ahead, reaching it along constant
 * braking at `bMps2`, harder only when that no longer suffices. Unlike IDM's approach to a standing
 * leader it keeps no time headway, which a line does not need. */
export function stopAcceleration(
  speed: number,
  distance: number,
  bMps2: number,
  dtS: number,
): number {
  if (distance <= 0) return -speed / dtS;
  const b = Math.max(bMps2, (speed * speed) / (2 * distance));
  return (Math.sqrt((b * dtS) ** 2 + 2 * b * distance) - b * dtS - speed) / dtS;
}
