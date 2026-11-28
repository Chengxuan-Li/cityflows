import { FillRule, unionD } from 'clipper2-ts';
import { headingAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CLane } from './types';

const radiusM = 3.5;
const stepM = 0.25;

/** A continuous forward turn between a mirrored aisle pair. A normal two-lane aisle
 * is too narrow for a semicircle: two short countersteers lead into and out of a bulb. */
export function lotTurnaroundPath(from: CLane, to: CLane): Vec2[] | undefined {
  const start = from.polyline.at(-1)!,
    finish = to.polyline[0]!;
  const width = Math.hypot(finish.x - start.x, finish.y - start.y);
  if (width < 1e-6) return undefined;
  const across = { x: (finish.x - start.x) / width, y: (finish.y - start.y) / width };
  const incoming = headingAtDistance(from.polyline, from.cumulative, from.lengthM);
  const outgoing = headingAtDistance(to.polyline, to.cumulative, 0);
  const along = { x: across.y, y: -across.x };
  const dot = (h: number) => Math.cos(h) * along.x + Math.sin(h) * along.y;
  if (dot(incoming) < 0) {
    along.x *= -1;
    along.y *= -1;
  }
  if (dot(incoming) < 0.99 || dot(outgoing) > -0.99) return undefined;
  const line = [start];
  const arc = (x: number, y: number, radius: number, begin: number, end: number) => {
    const count = Math.ceil((Math.abs(end - begin) * radius) / stepM);
    for (let i = 1; i <= count; i++) {
      const a = begin + ((end - begin) * i) / count;
      const u = x + radius * Math.cos(a),
        v = y + radius * Math.sin(a);
      line.push({
        x: start.x + u * along.x + v * across.x,
        y: start.y + u * along.y + v * across.y,
      });
    }
  };
  const half = width / 2;
  if (half >= radiusM) arc(0, half, half, -Math.PI / 2, Math.PI / 2);
  else {
    const depth = Math.sqrt((2 * radiusM) ** 2 - (radiusM + half) ** 2);
    const angle = Math.atan2(radiusM + half, depth);
    arc(0, -radiusM, radiusM, Math.PI / 2, angle);
    arc(depth, half, radiusM, angle - Math.PI, Math.PI - angle);
    arc(0, width + radiusM, radiusM, -angle, -Math.PI / 2);
  }
  line[line.length - 1] = finish;
  return line;
}

/** Front-bumper path, as used by the simulation. Sweep the 4.5 m by 1.8 m design
 * car along each chord, with 0.18 m for yaw and sagitta between arc samples. */
export function lotTurnaroundPad(line: Vec2[]): Vec2[][] {
  const marginM = 0.18;
  return unionD(
    line.slice(1).map((b, i) => {
      const a = line[i]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const dx = (b.x - a.x) / length,
        dy = (b.y - a.y) / length;
      const near = -4.5 - marginM,
        far = length + marginM,
        side = 0.9 + marginM;
      return [
        [near, -side],
        [far, -side],
        [far, side],
        [near, side],
      ].map(([x, y]) => ({ x: a.x + x! * dx - y! * dy, y: a.y + x! * dy + y! * dx }));
    }),
    [],
    FillRule.NonZero,
    3,
  );
}
