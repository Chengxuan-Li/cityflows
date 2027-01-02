/** Whether a model stands on its building, for the command that checks a place file (bench/earth-place.ts):
 * the page takes a model's place as its entry says it. */
import { Vector3 } from 'three';
import { awayOnPolyline, pointInPolygon } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { eachPart, modelMatrix } from './model';
import type { Model } from './types';

const FLOAT = 5126;
/** More corners than any model of a building has: a file that says so is not read through. */
const MOST = 2_000_000;
/** The corners of a model as they stand about the middle of its building's box, x east, y south.
 * Undefined where they are packed in a way that is not read here. */
export function cornersOf(model: Partial<Model>, glb: ArrayBuffer): Vec2[] | undefined {
  const at = modelMatrix(model);
  const corners: Vec2[] = [];
  const view = new DataView(glb);
  const read = eachPart(glb, ({ bufferViews }, accessor, here, binary) => {
    const { bufferView, byteOffset = 0, componentType, count = 0, sparse } = accessor;
    const part = bufferViews?.[bufferView ?? -1];
    if (!part || sparse || componentType !== FLOAT || binary === undefined)
      throw new Error('packed');
    const start = binary + (part.byteOffset ?? 0) + byteOffset;
    const stride = part.byteStride ?? 12;
    // What the file says of itself, before it is gone by.
    if (
      ![count, stride, start - binary, byteOffset].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      stride < 12 ||
      corners.length + count > MOST ||
      (count > 0 && start + (count - 1) * stride + 12 > glb.byteLength)
    )
      throw new Error('not as it says');
    const whole = at.clone().multiply(here);
    for (let i = 0; i < count; i++) {
      const from = start + i * stride;
      const [x, y, z] = [0, 4, 8].map((k) => view.getFloat32(from + k, true)) as [
        ...[number, number, number],
      ];
      const p = new Vector3(x, y, z).applyMatrix4(whole);
      if (!Number.isFinite(p.x + p.z)) throw new Error('no place');
      corners.push({ x: p.x, y: p.z });
    }
  });
  return read && corners.length ? corners : undefined;
}

/** So far a model may be from its outline at a corner: the seven first ones are within 0.6 m. */
const OFF_M = 1.2;
/** And so far a porch or steps may reach over it. */
const PORCH_M = 6;
/** How a model stands on its building's outline (x east, y south, in any frame). `wrong`: it does not
 * stand there; `look`: it may be so, but is worth a look. Neither sees a house turned back to front whose
 * outline is the same both ways. */
export function standsOn(
  model: Partial<Model>,
  glb: ArrayBuffer,
  outline: readonly Vec2[],
): { wrong?: string; look?: string } {
  const corners = cornersOf(model, glb);
  if (!corners) return { look: 'its corners are packed, so where it stands was not checked' };
  const [xs, ys] = [outline.map(({ x }) => x), outline.map(({ y }) => y)];
  const [midX, midY] = [
    (Math.min(...xs) + Math.max(...xs)) / 2,
    (Math.min(...ys) + Math.max(...ys)) / 2,
  ];
  const ring = outline.map(({ x, y }) => ({ x: x - midX, y: y - midY }));
  const [first, last] = [ring[0]!, ring.at(-1)!];
  if (first.x !== last.x || first.y !== last.y) ring.push(first);
  let overM = 0,
    bareM = 0;
  for (const p of corners)
    if (!pointInPolygon(p, ring)) overM = Math.max(overM, awayOnPolyline(ring, p));
  for (const p of ring) {
    let near = Infinity;
    for (const c of corners) near = Math.min(near, Math.hypot(c.x - p.x, c.y - p.y));
    bareM = Math.max(bareM, near);
  }
  const how = `it reaches ${overM.toFixed(1)} m over the outline, and leaves a corner of the outline ${bareM.toFixed(1)} m away`;
  if ((overM > OFF_M && bareM > OFF_M) || overM > PORCH_M)
    return {
      wrong: `it does not stand on its building: ${how}. See to its origin, turn and scale`,
    };
  return bareM > OFF_M ? { look: `${how}: is a part of the building left out?` } : {};
}
