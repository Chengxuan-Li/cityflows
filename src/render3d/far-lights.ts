import { builtUpTest } from '../render/built-up';
import {
  AdditiveBlending,
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector2,
  Vector4,
  type Material,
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

/** Floats a far lamp: x, ground, z, and the lamp's height. */
export const FAR_LAMP_STRIDE = 4;

/** The road classes the near view lights, and its lamp spacing on each. */
const LIT: Record<string, number> = {
  residential: 30,
  service: 30,
  tertiary: 40,
  secondary: 40,
  primary: 40,
};
/** x, ground, z and height of every lamp (FAR_LAMP_STRIDE): the map's, then the generated ones. */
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
  let points = new Float32Array(FAR_LAMP_STRIDE << 14),
    n = 0;
  const push = (x: number, z: number, heightM: number) => {
    if (n + FAR_LAMP_STRIDE > points.length) {
      const grown = new Float32Array(
        Math.ceil((points.length * 1.5) / FAR_LAMP_STRIDE) * FAR_LAMP_STRIDE,
      );
      grown.set(points);
      points = grown;
    }
    points[n++] = x;
    points[n++] = terrain.groundAt(x, z);
    points[n++] = z;
    points[n++] = heightM;
  };
  // The map's lamps, in cells of 25 m: no generated lamp within 25 m of one (as near).
  const mapped = new Map<number, Vec2[]>();
  const cell = (x: number, y: number) => Math.floor(x / 25) * 65536 + Math.floor(y / 25);
  for (const f of features)
    if (f.kind === 'point' && f.class === 'street_lamp') {
      push(f.pos.x, f.pos.y, f.heightM ?? 7);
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
  // Generated lamps only where it is built up (render/built-up.ts), as near (street.ts).
  const builtUp = builtUpTest(features);
  yield;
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
      if (nearMapped(p) || !builtUp(p)) continue;
      push(p.x, p.y, across >= 10 ? 9 : 7);
    }
  }
  return points.slice(0, n);
}

/** The near lamps' meshes (lights.ts `buildPools`, `buildHalos`), whose look the far ones take. */
export interface NearLamps {
  lampPools: Mesh;
  lampHalos: Mesh;
}

/** Each far lamp drawn as a near one is (lights.ts): its pool a quad on the ground under it and its
 * halo a quad facing the camera, both instanced from the points, with the near ones' shaders, sizes
 * and levels, so the two meet without a seam at the focus's edge. A halo smaller than a pixel is
 * drawn a pixel across and dimmer, down to a quarter, so it neither shimmers nor vanishes; none
 * inside `setHole`'s box, where the focus draws its own lamps. */
export function buildFarLamps(points: Float32Array, near: () => NearLamps | undefined) {
  const lamp = new InstancedBufferAttribute(points, FAR_LAMP_STRIDE);
  const count = points.length / FAR_LAMP_STRIDE;
  const instanced = (quad: PlaneGeometry) => {
    const geometry = new InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.getAttribute('position'));
    geometry.setAttribute('lamp', lamp);
    geometry.instanceCount = count;
    return geometry;
  };
  const hole = { value: new Vector4(0, 0, 0, 0) };
  const holeGlsl = `uniform vec4 hole;
    attribute vec4 lamp;
    bool cfInHole() {
      return all(greaterThan(lamp.xz, hole.xy)) && all(lessThan(lamp.xz, hole.zw));
    }`;
  const poolUniforms = {
    ...UniformsUtils.clone(UniformsLib.fog),
    hole,
    poolScale: { value: 1 },
    opacity: { value: 0 },
    colour: { value: new Color(lampColors.street) },
  };
  // The near pool: radialTexture's falloff over max(7 m, 1.3 times the lamp's height).
  const pools = new Mesh(
    instanced(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
    new ShaderMaterial({
      uniforms: poolUniforms,
      vertexShader: `
        ${holeGlsl}
        uniform float poolScale;
        varying vec2 vUv;
        #include <common>
        #include <fog_pars_vertex>
        void main() {
          vUv = position.xz + 0.5;
          if (cfInHole()) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          float r = 2.0 * max(7.0, lamp.w * 1.3) * poolScale;
          vec3 at = vec3(lamp.x + position.x * r, lamp.y + 0.05, lamp.z + position.z * r);
          vec4 mvPosition = modelViewMatrix * vec4(at, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: `
        uniform vec3 colour;
        uniform float opacity;
        varying vec2 vUv;
        #include <common>
        #include <fog_pars_fragment>
        void main() {
          float e = max(0.0, 1.0 - length(vUv - 0.5) * 2.0);
          gl_FragColor = vec4(colour, e * e * (3.0 - 2.0 * e) * opacity);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
      fog: true,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    }),
  );
  const haloUniforms = {
    hole,
    intensity: { value: 0 },
    boost: { value: 1 },
    spread: { value: 1 },
    mist: { value: 0 },
    /** Pixels per metre at one metre's depth: half the drawing buffer's height over tan(fov/2). */
    pxPerM: { value: 1 },
    colour: { value: new Color(lampColors.street) },
  };
  // The near halo (1.3 m, 15 cm under the lamp's height), its shader as lights.ts's.
  const halos = new Mesh(
    instanced(new PlaneGeometry(1, 1)),
    new ShaderMaterial({
      uniforms: haloUniforms,
      vertexShader: `
        ${holeGlsl}
        uniform float spread, pxPerM;
        varying vec2 vUv;
        varying float vGain;
        void main() {
          vUv = position.xy + 0.5;
          vec4 centre = modelViewMatrix * vec4(lamp.x, lamp.y + lamp.w - 0.15, lamp.z, 1.0);
          if (cfInHole() || centre.z > -1.0) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          float r = max(1.3, -centre.z / pxPerM);
          // Its light held, a pixel's worth, but no dimmer than a quarter: the near halo, smaller
          // than a pixel, lights a multisample of one at its full glow (about that on average), and
          // a lamp's head is far brighter than a halo of its glow suggests, so a town kilometres off
          // still glitters.
          vGain = max((1.3 * 1.3) / (r * r), 0.25);
          centre.xy += position.xy * 2.0 * r * spread;
          gl_Position = projectionMatrix * centre;
        }`,
      fragmentShader: `
        uniform float intensity, boost, spread, mist;
        uniform vec3 colour;
        varying vec2 vUv;
        varying float vGain;
        void main() {
          float r = length(vUv - 0.5) * 2.0, d = r * spread;
          float glow = pow(max(0.0, 1.0 - d), 2.5) + 0.6 * pow(max(0.0, 1.0 - d * 2.5), 2.0)
            + mist * pow(max(0.0, 1.0 - r), 3.0);
          gl_FragColor = vec4(colour * glow * vGain * intensity * boost, 1.0);
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    }),
  );
  pools.renderOrder = 5;
  halos.renderOrder = 6;
  const group = new Group();
  group.name = 'far lamps';
  group.visible = false;
  for (const [mesh, name] of [
    [pools, 'far lamp pools'],
    [halos, 'far lamp halos'],
  ] as const) {
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    (mesh.material as Material).userData.lit = true;
    group.add(mesh);
  }
  let level = 0;
  const size = new Vector2();
  // The near lamps' look in the selected style (scene.ts sets theirs), and their level.
  pools.onBeforeRender = () => {
    const lamps = near();
    const material = lamps?.lampPools.material as
      (Material & { color: Color; userData: { poolScale?: { value: number } } }) | undefined;
    poolUniforms.opacity.value = Math.min(1, 0.42 * level);
    poolUniforms.poolScale.value = material?.userData.poolScale?.value ?? 1;
    poolUniforms.colour.value.set(lampColors.street).multiply(material?.color ?? WHITE);
  };
  halos.onBeforeRender = (renderer: WebGLRenderer, _scene, camera) => {
    renderer.getDrawingBufferSize(size);
    const fov = (camera as { fov?: number }).fov ?? 45;
    haloUniforms.pxPerM.value = size.y / 2 / Math.tan((fov * Math.PI) / 360);
    const own = (near()?.lampHalos.material as ShaderMaterial | undefined)?.uniforms;
    haloUniforms.intensity.value = 0.9 * level;
    haloUniforms.boost.value = (own?.boost?.value as number | undefined) ?? 1;
    haloUniforms.spread.value = (own?.spread?.value as number | undefined) ?? 1;
    haloUniforms.mist.value = (own?.mist?.value as number | undefined) ?? 0;
  };
  // The positions stay on the CPU: the light grid takes them again at each refocus.
  return {
    mesh: group,
    count,
    /** The box where the focus draws its own lamps. */
    setHole(box: { minX: number; minY: number; maxX: number; maxY: number } | undefined) {
      hole.value.set(box?.minX ?? 0, box?.minY ?? 0, box?.maxX ?? 0, box?.maxY ?? 0);
    },
    /** The lamps' level (the scene's `light.lamps`), and whether street lights are shown. */
    setLevel(lamps: number, shown: boolean) {
      level = lamps;
      group.visible = lamps > 0 && shown;
    },
    dispose() {
      for (const mesh of [pools, halos]) {
        mesh.geometry.dispose();
        (mesh.material as Material).dispose();
      }
    },
  };
}

const WHITE = new Color(1, 1, 1);
