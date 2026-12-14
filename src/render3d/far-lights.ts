import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Points,
  ShaderMaterial,
  Vector2,
  Vector4,
  type WebGLRenderer,
} from 'three';
import { cumulativeLengths, pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { lampColors } from '../render/lighting';
import type { ContextFeature } from '../schema';
import { finish, type Steps } from './steps';
import type { Terrain } from './terrain';

/**
 * TASK-523: the street lamps of a whole place built round the camera (render/focus.ts), as cheap
 * stand-ins for the near lamps' pools and halos (lights.ts) wherever the focus draws none: one
 * point each, in one draw. The map's lamps, and lamps along the lit road classes at the spacing
 * the near ones are placed at (render/street.ts `placeStreet`), without its clearance tests: from
 * a kilometre off, a lamp a few metres along is the same few pixels. The same points light the
 * model city's light grid beyond the focus (light-grid.ts).
 */

/** The road classes the near view lights, and its lamp spacing on each. */
const LIT: Record<string, number> = {
  residential: 30,
  service: 30,
  tertiary: 40,
  secondary: 40,
  primary: 40,
};
/** A lamp's pool radius, m: the near one's at a 7 m lamp (street.ts `lampLights`). */
export const FAR_POOL_M = 9.1;

/** x, lamp height, z of every lamp: the map's, then the generated ones. */
export function farLampPoints(...args: Parameters<typeof farLampPointsSteps>): Float32Array {
  return finish(farLampPointsSteps(...args));
}

/** `farLampPoints` a few thousand roads at a time (steps.ts). */
export function* farLampPointsSteps(
  city: CompiledCity,
  features: readonly ContextFeature[],
  terrain: Terrain,
): Steps<Float32Array> {
  // A typed array grown by half, outside the JS heap; trimmed to its lamps at the end.
  let points = new Float32Array(3 << 14),
    n = 0;
  const push = (x: number, y: number, z: number) => {
    if (n + 3 > points.length) {
      const grown = new Float32Array(Math.ceil((points.length * 1.5) / 3) * 3);
      grown.set(points);
      points = grown;
    }
    points[n++] = x;
    points[n++] = y;
    points[n++] = z;
  };
  // The map's lamps, in cells of 25 m: no generated lamp within 25 m of one (as near).
  const mapped = new Map<number, Vec2[]>();
  const cell = (x: number, y: number) => Math.floor(x / 25) * 65536 + Math.floor(y / 25);
  for (const f of features)
    if (f.kind === 'point' && f.class === 'street_lamp') {
      push(f.pos.x, terrain.groundAt(f.pos.x, f.pos.y) + (f.heightM ?? 7), f.pos.y);
      const key = cell(f.pos.x, f.pos.y);
      const list = mapped.get(key);
      if (list) list.push(f.pos);
      else mapped.set(key, [f.pos]);
    }
  const nearMapped = (p: Vec2) => {
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const q of mapped.get(cell(p.x + dx * 25, p.y + dy * 25)) ?? [])
          if (Math.hypot(q.x - p.x, q.y - p.y) < 25) return true;
    return false;
  };
  const width = (lanes: readonly number[]) =>
    lanes.reduce((sum, i) => sum + city.lanes[i]!.widthM, 0);
  const groups = new Map<string, number[]>();
  for (const road of city.roads)
    if (road.streetGroupId !== null) {
      const list = groups.get(road.streetGroupId);
      if (list) list.push(road.idx);
      else groups.set(road.streetGroupId, [road.idx]);
    }
  for (const road of city.roads) {
    if (road.idx % 2048 === 2047) yield;
    const spacing = LIT[road.roadClass];
    if (!spacing || road.grade < 0 || road.surface.length < 4 || road.surface.length % 2) continue;
    // A street of two roads is lit along one curb when narrow, along both when wide (street.ts).
    const paired =
      road.streetGroupId === null
        ? undefined
        : city.roads[groups.get(road.streetGroupId)!.find((i) => i !== road.idx) ?? -1];
    const across = width(road.lanes) + (paired ? width(paired.lanes) : 0);
    if (paired && across < 10 && paired.idx < road.idx) continue;
    // The surface is its left edge, then its right edge reversed.
    const right = road.surface.slice(road.surface.length / 2).reverse();
    const lengths = cumulativeLengths(right);
    const end = lengths.at(-1)! - 12;
    const start = 15 + (paired && paired.idx < road.idx ? spacing / 2 : 0);
    for (let s = start; s < end; s += spacing) {
      const p = pointAtDistance(right, lengths, s);
      if (nearMapped(p)) continue;
      push(p.x, terrain.groundAt(p.x, p.y) + (across >= 10 ? 9 : 7), p.y);
    }
  }
  return points.slice(0, n);
}

/** The lamps as one point each: a warm pool a far lamp throws on the street, and its head. Each is
 * drawn at its size in metres down to a pixel, then dimmer rather than smaller, so it neither
 * shimmers nor vanishes; none inside `setHole`'s box, where the focus draws its own lamps. */
export function buildFarLamps(points: Float32Array) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(points, 3));
  const uniforms = {
    intensity: { value: 0 },
    hole: { value: new Vector4(0, 0, 0, 0) },
    /** Pixels per metre at one metre's depth: half the drawing buffer's height over tan(fov/2). */
    pxPerM: { value: 1 },
    poolM: { value: FAR_POOL_M },
    colour: { value: new Color(lampColors.street) },
  };
  const material = new ShaderMaterial({
    uniforms,
    vertexShader: `
      uniform float intensity, pxPerM, poolM;
      uniform vec4 hole;
      varying float vGain, vCore;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vec4 view = viewMatrix * world;
        bool inHole = all(greaterThan(world.xz, hole.xy)) && all(lessThan(world.xz, hole.zw));
        if (inHole || view.z > -1.0) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = 0.0;
          return;
        }
        float px = pxPerM / -view.z;
        float pool = 2.0 * poolM * px;
        float size = clamp(pool, 2.0, 48.0);
        gl_PointSize = size;
        // Below its size, the same light over fewer pixels; and a little dimmer far off, as the
        // air takes it.
        vGain = intensity * min(1.0, (pool * pool) / (size * size)) * mix(1.0, 0.35, smoothstep(4000.0, 16000.0, -view.z));
        // The head's halo (1.3 m, lights.ts) as a share of the sprite, at least a pixel.
        vCore = max(2.6 * px, 1.2) / size;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `
      uniform vec3 colour;
      varying float vGain, vCore;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        if (r > 1.0) discard;
        float pool = (1.0 - r) * (1.0 - r) * 0.42;
        float core = exp(-r * r / max(vCore * vCore, 1e-4)) * 0.9;
        gl_FragColor = vec4(colour * vGain * (pool + core), 1.0);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  material.userData.lit = true;
  const mesh = new Points(geometry, material);
  mesh.name = 'far lamps';
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.visible = false;
  mesh.raycast = () => {};
  const size = new Vector2();
  mesh.onBeforeRender = (renderer: WebGLRenderer, _scene, camera) => {
    renderer.getDrawingBufferSize(size);
    const fov = (camera as { fov?: number }).fov ?? 45;
    uniforms.pxPerM.value = size.y / 2 / Math.tan((fov * Math.PI) / 360);
  };
  // The positions stay on the CPU: the light grid takes them again at each refocus.
  return {
    mesh,
    count: points.length / 3,
    /** The box where the focus draws its own lamps. */
    setHole(box: { minX: number; minY: number; maxX: number; maxY: number } | undefined) {
      uniforms.hole.value.set(box?.minX ?? 0, box?.minY ?? 0, box?.maxX ?? 0, box?.maxY ?? 0);
    },
    /** The lamps' level (the scene's `light.lamps`), and whether street lights are shown. */
    setLevel(level: number, shown: boolean) {
      uniforms.intensity.value = 0.9 * level;
      mesh.visible = level > 0 && shown;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
