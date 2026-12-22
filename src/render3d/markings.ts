import { cityMarkingTheme } from '../schema/marking-theme';
import { booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import { nearestOnPolyline } from '../geo/polyline';
import {
  BufferGeometry,
  Color,
  CustomBlending,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  MeshLambertMaterial,
  Object3D,
  OneFactor,
  ShapeUtils,
  SphereGeometry,
  Vector2,
  ZeroFactor,
  type Material,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import {
  roadMarkingGeometry,
  transitionMarkings,
  nodeMarkingGeometry,
  movementMarkings,
  markingPolygons,
  zebraBeacons,
  type MarkingShape,
  type GoreSurface,
  type PaintedGore,
} from '../render/marking-geometry';
import { roadStrip } from '../render/layers/nodes';
import { airsideMarkings } from '../render/airside-markings';
import { markingThemes } from '../render/style';
import type { CityGeometry } from '../render/types';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { heightAt, levelRoad, once, roadStation, roadSurfaceAt, type cityHeights } from './heights';
import { drapeSteps } from './terrain';
import { finish, type Steps } from './steps';
import { inFocus, nodesNear, roadsNear, type Focus } from '../render/focus';
import { computeVertexNormals, Floats, mergeVerticesSteps } from './buffers';

export function goreHeight(
  city: CompiledCity,
  heights: ReturnType<typeof cityHeights>,
  surface: GoreSurface,
  p: Vec2,
): number {
  const z = surface.edgeRoads.map((indices) => {
    if (indices.every((i) => levelRoad(heights.roads[i]!))) return 0;
    const road = indices
      .map((i) => city.roads[i]!)
      .reduce((a, b) =>
        nearestOnPolyline(a.reference, p).away < nearestOnPolyline(b.reference, p).away ? a : b,
      );
    return heightAt(heights.roads[road.idx]!, roadStation(road, p));
  });
  if (!z[0] && !z[1]) return 0;
  const distances = surface.edges.map((edge) => nearestOnPolyline(edge, p).away);
  const total = distances[0]! + distances[1]!;
  return total < 1e-6 ? z[0]! : (z[0]! * distances[1]! + z[1]! * distances[0]!) / total;
}

export interface GoreTriangle {
  points: [Vec2, Vec2, Vec2];
  heights: [number, number, number];
}
const meshes = new WeakMap<ReturnType<typeof cityHeights>, Map<PaintedGore, GoreTriangle[]>>();
export function triangleHeight(triangle: GoreTriangle, p: Vec2): number {
  const [a, b, c] = triangle.points;
  const determinant = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
  const u = ((b.y - c.y) * (p.x - c.x) + (c.x - b.x) * (p.y - c.y)) / determinant;
  const v = ((c.y - a.y) * (p.x - c.x) + (a.x - c.x) * (p.y - c.y)) / determinant;
  return u * triangle.heights[0] + v * triangle.heights[1] + (1 - u - v) * triangle.heights[2];
}
/** One tessellated height surface for gore asphalt and its paint, including raised ramps. */
export function goreTriangles(
  city: CompiledCity,
  heights: ReturnType<typeof cityHeights>,
  gore: PaintedGore,
): GoreTriangle[] {
  let cache = meshes.get(heights);
  if (!cache) meshes.set(heights, (cache = new Map()));
  const hit = cache.get(gore);
  if (hit) return hit;
  const result: GoreTriangle[] = [];
  // TASK-514: the 2 m pieces share their corners; on terrain each height is several nearest-point
  // searches, so each distinct point is looked up once.
  const height = once((p: Vec2) => goreHeight(city, heights, gore.surface, p));
  const divide = (points: [Vec2, Vec2, Vec2]) => {
    const lengths = points.map((p, i) =>
      Math.hypot(p.x - points[(i + 1) % 3]!.x, p.y - points[(i + 1) % 3]!.y),
    );
    const edge = lengths.indexOf(Math.max(...lengths));
    if (lengths[edge]! <= 2) {
      result.push({
        points,
        heights: points.map(height) as [number, number, number],
      });
      return;
    }
    const a = points[edge]!,
      b = points[(edge + 1) % 3]!,
      c = points[(edge + 2) % 3]!;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    divide([a, mid, c]);
    divide([mid, b, c]);
  };
  const all = [...gore.ring, ...gore.holes.flat()];
  for (const triangle of ShapeUtils.triangulateShape(
    gore.ring.map((p) => new Vector2(p.x, p.y)),
    gore.holes.map((r) => r.map((p) => new Vector2(p.x, p.y))),
  ))
    divide(triangle.map((i) => all[i]!) as [Vec2, Vec2, Vec2]);
  cache.set(gore, result);
  return result;
}

/** TASK-523: the frame's size in pixels, for `thinPaint` (the scene sets it each frame). */
export const paintUniforms = { paintViewport: { value: new Vector2(1, 1) } };
/** The narrowest a line is drawn, in pixels. */
const PAINT_MIN_PX = 1.5;

/**
 * TASK-523: an airside line (`paintLine`) narrower than `PAINT_MIN_PX` on screen is drawn that wide
 * and covers that much less of each pixel (alpha to coverage over the frame's multisampling), so a
 * taxiway's 15 cm edge line seen from a few hundred metres stays one faint unbroken line rather than
 * breaking into dashes that crawl as the camera moves. Close up, where it is wider than that, it is
 * drawn as it is. The drawn styles keep the width and not the fade (style-pass.ts): their alpha
 * carries the element.
 */
export function thinPaint(material: Material) {
  material.alphaToCoverage = true;
  // Alpha to coverage writes the alpha: keep the canvas's own, as rail-paint-cache.ts does.
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = ZeroFactor;
  material.blendSrcAlpha = ZeroFactor;
  material.blendDstAlpha = OneFactor;
  material.userData.thinPaint = true;
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    Object.assign(shader.uniforms, paintUniforms);
    shader.vertexShader =
      'attribute vec3 paintLine; uniform vec2 paintViewport; varying float vPaintCover;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPaintCover = 1.0;
        if (paintLine.z > 0.0) {
          vec3 cfAcross = vec3(paintLine.x, 0.0, paintLine.y);
          vec4 c0 = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
          vec4 c1 = projectionMatrix * modelViewMatrix * vec4(transformed + cfAcross, 1.0);
          if (c0.w > 0.0 && c1.w > 0.0) {
            float pxPerM = length((c1.xy / c1.w - c0.xy / c0.w) * 0.5 * paintViewport);
            float cfHalf = ${(PAINT_MIN_PX / 2).toFixed(2)} / max(pxPerM, 1e-4);
            if (cfHalf > paintLine.z) {
              transformed += cfAcross * (cfHalf - paintLine.z);
              vPaintCover = paintLine.z / cfHalf;
            }
          }
        }`,
      );
    shader.fragmentShader =
      'varying float vPaintCover;\n' +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.a *= vPaintCover;',
      );
  };
  material.customProgramCacheKey = () => 'thin-paint';
}

/** All paint uses the same shapes as Pixi; only triangulation and height sampling belong here. */
export function buildMarkings(...args: Parameters<typeof buildMarkingsSteps>): BufferGeometry {
  return finish(buildMarkingsSteps(...args));
}

/** `buildMarkings` a few roads or junctions at a time (steps.ts, TASK-523). */
export function* buildMarkingsSteps(
  city: CompiledCity,
  source: CityGeometry,
  heights: ReturnType<typeof cityHeights>,
  focus?: Focus,
): Steps<BufferGeometry> {
  let done = 0;
  const markingTheme = markingThemes[cityMarkingTheme(source)];
  // TASK-105: paint on roads and junctions that follow the terrain is draped over the ground
  // grid (relative heights kept), as their surfaces are; decks, tunnels and gores stay absolute.
  const terrain = heights.terrain.grid ? heights.terrain : undefined;
  // TASK-523: typed arrays, outside the JS heap (`Floats`).
  const raised = { positions: new Floats(), colors: new Floats(), lines: new Floats() };
  const land = { positions: new Floats(), colors: new Floats(), lines: new Floats() };
  let target = raised;
  let airside = false;
  // TASK-523: an airside line's quad (left, left, right, right: `markingPolygons`): each corner's
  // unit step away from its partner across the line, and the line's half width (`paintLine`).
  let across: ((index: number) => readonly [number, number, number]) | undefined;
  const emit = (polygon: Vec2[], color: number, height: (p: Vec2) => number) => {
    const { positions, colors, lines } = target;
    const rgb = airside ? new Color(color) : undefined;
    for (const triangle of ShapeUtils.triangulateShape(
      polygon.map((p) => new Vector2(p.x, p.y)),
      [],
    ))
      for (const index of [triangle[2]!, triangle[1]!, triangle[0]!]) {
        const p = polygon[index]!;
        positions.push(p.x, height(p) + 0.025, p.y);
        if (across && target === raised) lines.push(...across(index));
        else lines.push(0, 0, 0);
        if (rgb) colors.push(rgb.r, rgb.g, rgb.b);
        else
          colors.push(((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255);
      }
  };
  const counts = { line: 0, polygon: 0 };
  const add = (shapes: MarkingShape[], height: (p: Vec2) => number, flat = false) => {
    for (const shape of shapes) {
      counts[shape.kind]++;
      for (const ring of markingPolygons(shape)) {
        const color = shape.color ?? markingTheme.colors[shape.role];
        if (shape.gore) {
          // Gore paint follows its own pavement triangles, never the draped ground.
          const saved = target;
          target = raised;
          const xs = ring.map((p) => p.x),
            ys = ring.map((p) => p.y);
          const minX = Math.min(...xs),
            maxX = Math.max(...xs),
            minY = Math.min(...ys),
            maxY = Math.max(...ys);
          for (const triangle of goreTriangles(city, heights, shape.gore)) {
            if (
              triangle.points.every((p) => p.x < minX) ||
              triangle.points.every((p) => p.x > maxX) ||
              triangle.points.every((p) => p.y < minY) ||
              triangle.points.every((p) => p.y > maxY)
            )
              continue;
            for (const part of booleanOpD(
              ClipType.Intersection,
              [ring],
              [triangle.points],
              FillRule.NonZero,
              5,
            ))
              emit(part, color, (p) => triangleHeight(triangle, p));
          }
          target = saved;
        } else if (shape.kind === 'line' && !flat) {
          const [a, b, c, d] = ring as [Vec2, Vec2, Vec2, Vec2];
          const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5));
          const at = (u: Vec2, v: Vec2, t: number) => ({
            x: u.x + (v.x - u.x) * t,
            y: u.y + (v.y - u.y) * t,
          });
          for (let i = 0; i < steps; i++)
            emit(
              [
                at(a, b, i / steps),
                at(a, b, (i + 1) / steps),
                at(d, c, (i + 1) / steps),
                at(d, c, i / steps),
              ],
              color,
              height,
            );
        } else {
          across =
            airside && shape.kind === 'line' && ring.length === 4
              ? (index) => {
                  const p = ring[index]!,
                    q = ring[3 - index]!;
                  const length = Math.hypot(p.x - q.x, p.y - q.y);
                  return length > 1e-6
                    ? [(p.x - q.x) / length, (p.y - q.y) / length, length / 2]
                    : [0, 0, 0];
                }
              : undefined;
          emit(ring, color, height);
          across = undefined;
        }
      }
    }
  };
  // TASK-523: on a large place most lie outside the focus; looking them over takes time too.
  let seen = 0;
  for (const road of roadsNear(city, focus)) {
    if (++seen % 1024 === 0) yield 'markings';
    if (!inFocus(focus, road.surface)) continue;
    if (++done % 2 === 0) yield 'markings';
    const geometry = roadMarkingGeometry(city, road, source, markingTheme);
    const profile = heights.roads[road.idx]!;
    target = terrain && profile.crossfall ? land : raised;
    add(
      [
        ...geometry.below,
        ...geometry.above,
        ...transitionMarkings(city, road, markingTheme, source),
      ],
      // A line's 0.5 m pieces share their ends.
      once((p) => roadSurfaceAt(road, profile, p)),
      // A level road at grade on terrain lies on the ground's own surface (`surface`), which the
      // drape below follows cell by cell: 0.5 m pieces there only multiplied the paint (15 million
      // vertices, 730 MB, in the City of Ithaca).
      terrain
        ? !!profile.surface
        : profile.fromM === profile.toM && profile.fromM === profile.deckM,
    );
  }
  for (const node of nodesNear(city, focus)) {
    if (++seen % 1024 === 0) yield 'markings';
    if (!inFocus(focus, [node.pos])) continue;
    if (++done % 2 === 0) yield 'markings';
    const z = heights.nodes[node.idx]!;
    const followsGround = terrain && source.nodes[node.id]?.layer === 0;
    const ground = followsGround ? terrain.groundAt(node.pos.x, node.pos.y) : 0;
    const nodeZ = (p: Vec2) => (followsGround ? z + terrain.surfaceAt(p.x, p.y) - ground : z);
    target = followsGround ? land : raised;
    add(nodeMarkingGeometry(city, node, markingTheme), nodeZ, true);
    if (node.outline.length && !roadStrip(city, node))
      for (const index of node.movements) {
        const movement = city.movements[index]!;
        // Pixi draws movement paths before the junction fill; retain that occlusion in 3D.
        if (!movement.neverGreen)
          add(movementMarkings(movement, markingTheme), (p) => nodeZ(p) - 0.05, true);
      }
  }
  if (source.airport) {
    // Between TASK-295's runway surface (-10 mm) and ground-level service roads.
    airside = true;
    target = terrain ? land : raised;
    // TASK-523 (Phase E): some shapes a step (an airport's paint held a whole focus's step).
    const shapes = airsideMarkings(source.airport);
    yield 'airside';
    for (let i = 0; i < shapes.length; i += 64) {
      add(shapes.slice(i, i + 64), () => -0.027, true);
      yield 'airside';
    }
  }
  const buffer = ({ positions, colors, lines }: typeof raised) => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions.array(), 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors.array(), 3));
    geometry.setAttribute('paintLine', new Float32BufferAttribute(lines.array(), 3));
    return geometry;
  };
  yield 'markings';
  let geometry = buffer(raised);
  if (terrain && land.positions.length) {
    const flat = geometry,
      draped = yield* drapeSteps(buffer(land), terrain, 0, true);
    yield 'draped';
    draped.deleteAttribute('normal');
    const lines = draped.index ? draped.toNonIndexed() : draped;
    // Draped paint keeps its width (`paintLine` none).
    lines.setAttribute(
      'paintLine',
      new Float32BufferAttribute(new Float32Array(lines.getAttribute('position').count * 3), 3),
    );
    const soup = mergeGeometries([flat, lines])!;
    flat.dispose();
    draped.dispose();
    // The drape cuts paint into fans that repeat their corners: shared, the City of Ithaca's
    // paint keeps 2 of its 6.4 million vertices (305 MB to 122 MB, and as much on the GPU).
    geometry = yield* mergeVerticesSteps(soup);
    soup.dispose();
  }
  yield 'merged';
  geometry.userData.markingCounts = counts;
  computeVertexNormals(geometry);
  return geometry;
}

/** TASK-269 (D16): the UK theme's Belisha beacons at its zebras (`zebraBeacons`): a 2.4 m pole in
 * black and white bands of 0.3 m and an amber globe, standing on the road's surface height. */
export function buildBeacons(
  city: CompiledCity,
  source: CityGeometry,
  heights: ReturnType<typeof cityHeights>,
): Group {
  const beacons = zebraBeacons(city, source, markingThemes[cityMarkingTheme(source)]);
  const group = new Group();
  group.name = 'beacons';
  if (!beacons.length) return group;
  const band = new CylinderGeometry(0.06, 0.06, 0.3, 10);
  const bands = [0x1c1c1c, 0xf4f4f0].map(
    (color) => new InstancedMesh(band, new MeshLambertMaterial({ color }), beacons.length * 4),
  );
  const globes = new InstancedMesh(
    new SphereGeometry(0.18, 16, 12),
    new MeshLambertMaterial({ color: 0xf5a623, emissive: 0xf5a623, emissiveIntensity: 0.6 }),
    beacons.length,
  );
  const transform = new Object3D();
  beacons.forEach(({ pos, road }, i) => {
    const base = roadSurfaceAt(city.roads[road]!, heights.roads[road]!, pos);
    for (let k = 0; k < 8; k++) {
      transform.position.set(pos.x, base + 0.15 + k * 0.3, pos.y);
      transform.updateMatrix();
      bands[k % 2]!.setMatrixAt(i * 4 + Math.floor(k / 2), transform.matrix);
    }
    transform.position.set(pos.x, base + 2.4 + 0.15, pos.y);
    transform.updateMatrix();
    globes.setMatrixAt(i, transform.matrix);
  });
  for (const mesh of [...bands, globes]) mesh.castShadow = true;
  group.add(...bands, globes);
  return group;
}
