import {
  Color,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Float32BufferAttribute,
  Mesh,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector4,
} from 'three';
import { catenaryX0, type PowerWire } from '../render/power-layout';

// The wires of the power lines: one instanced strip for all of them, each instance a wire from A
// to B hanging in its catenary, bent in the vertex shader. A strip is widened across the screen to
// its true width but never under `minPx`, and fades by the ratio (a wire 0.2 px wide draws 1.2 px
// at a sixth of its opacity), so a far wire thins into a faint steady line and never breaks into
// crawling dashes. Within `collapseM` of the camera a bundle shows its sub-conductors; beyond, they
// close onto the bundle's lead and fade. Unlit and transparent: the drawn styles keep its colour.

/** Segments along each wire. */
export const wireSegments = 16;
const minPx = 1.2;
const collapseM = 800;
/** The least opacity of a high-voltage line's wire, however thin it draws; of a line of 110 kV
 * and over, firmer, so it reads from kilometres away. */
const highFloor = 0.25;
const trunkFloor = 0.6;
/** From here to `farToneM` a wire darkens by `farTone`, so a far line holds against the haze. */
const farFromM = 300;
const farToneM = 2500;
const farTone = 0.3;
export const wireColours = { standard: 0x2f3335, white: 0x8a8f94 };
const kinds = { phase: 0, sub: 1, earth: 2 } as const;

/** How opaque a wire `truePx` wide draws: wholly at `minPx` and over, else the ratio. */
export const wireAlpha = (truePx: number) => Math.min(1, truePx / Math.max(truePx, minPx));

/** Each wire's instance attributes: its ends `wa`, `wb` (three's x, y up, z), its catenary, the
 * catenary's x0, its width and flags `wk`, its bundle offset `wo`. */
export interface WireArrays {
  wa: Float32Array;
  wb: Float32Array;
  wk: Float32Array;
  wo: Float32Array;
}

export function buildWires(wires: readonly PowerWire[]) {
  const material = wireMaterial();
  const mesh = wireMesh(wireArrays(wires), material);
  return {
    mesh,
    setWhite(white: boolean) {
      (material.uniforms.colour!.value as Color).set(
        white ? wireColours.white : wireColours.standard,
      );
    },
  };
}

/** The wires' instance attributes. */
export function wireArrays(wires: readonly PowerWire[]): WireArrays {
  const a = new Float32Array(wires.length * 3),
    b = new Float32Array(wires.length * 3),
    k = new Float32Array(wires.length * 4),
    o = new Float32Array(wires.length * 2);
  wires.forEach((w, i) => {
    // Map (x, y, z up) to three's (x, z up, y).
    a.set([w.a[0], w.a[2], w.a[1]], i * 3);
    b.set([w.b[0], w.b[2], w.b[1]], i * 3);
    const length = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
    // The kind, plus 4 for a line of 60 kV or more, 8 for a wire fading out toward B, 16 for a
    // line of 110 kV or more.
    const flag = kinds[w.kind] + (w.high ? 4 : 0) + (w.fade ? 8 : 0) + (w.trunk ? 16 : 0);
    k.set([w.catenary, catenaryX0(length, w.b[2] - w.a[2], w.catenary), w.widthM, flag], i * 4);
    o.set(w.offset, i * 2);
  });
  return { wa: a, wb: b, wk: k, wo: o };
}

/** The wires' material (one may serve several meshes: each sets its viewport as it draws). */
export function wireMaterial() {
  return new ShaderMaterial({
    uniforms: UniformsUtils.merge([
      UniformsLib.fog,
      {
        colour: { value: new Color(wireColours.standard) },
        viewport: { value: new Vector4(0, 0, 1, 1) },
        minPx: { value: minPx },
        collapseM: { value: collapseM },
        highFloor: { value: highFloor },
        trunkFloor: { value: trunkFloor },
        // The tiled region's: wires fade out over the last fifth of this distance (m).
        reachM: { value: 1e9 },
      },
    ]),
    vertexShader: `
      uniform vec4 viewport;
      uniform float minPx;
      uniform float collapseM;
      uniform float highFloor;
      uniform float trunkFloor;
      uniform float reachM;
      attribute vec3 wa;
      attribute vec3 wb;
      attribute vec4 wk;
      attribute vec2 wo;
      varying float vAlpha;
      varying float vFar;
      #include <fog_pars_vertex>
      void main() {
        float t = position.x;
        vec2 d = wb.xz - wa.xz;
        float len = max(length(d), 0.001);
        float a = wk.x, x0 = wk.y, x = t * len;
        // The catenary's drop from A, a cosh((x - x0)/a) - a cosh(x0/a), as a product of sinh,
        // which keeps its precision for a taut wire's large a.
        float z = wa.y + 2.0 * a * sinh((x - 2.0 * x0) / (2.0 * a)) * sinh(x / (2.0 * a));
        vec3 p = vec3(wa.x + d.x * t, z, wa.z + d.y * t);
        vec3 tangent = normalize(vec3(d.x / len, sinh((x - x0) / a), d.y / len));
        vec3 across = vec3(-d.y, 0.0, d.x) / len;
        float dist = distance((modelMatrix * vec4(p, 1.0)).xyz, cameraPosition);
        float open = 1.0 - smoothstep(collapseM * 0.75, collapseM, dist);
        p += (across * wo.x + vec3(0.0, wo.y, 0.0)) * open;
        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        vec4 clip = projectionMatrix * mvPosition;
        // The step along the wire grows with distance, so its screen direction stays exact.
        vec4 ahead = projectionMatrix * (modelViewMatrix * vec4(p + tangent * 0.05 * max(clip.w, 1.0), 1.0));
        vec2 screen = viewport.zw * 0.5;
        // The camera's near distance: a vertex nearer (or behind) is not widened, so a wire
        // passing by the camera does not blow up across the screen.
        float near = projectionMatrix[3][2] / (projectionMatrix[2][2] - 1.0);
        bool widen = -mvPosition.z > near && ahead.w > near;
        vec2 along = widen ? (ahead.xy / ahead.w - clip.xy / clip.w) * screen : vec2(1.0, 0.0);
        vec2 normal = length(along) > 1e-6 ? normalize(vec2(-along.y, along.x)) : vec2(0.0, 1.0);
        float truePx = wk.z * projectionMatrix[1][1] * screen.y / max(clip.w, 1e-3);
        float drawn = max(truePx, minPx);
        if (widen) clip.xy += normal * position.y * drawn * 0.5 / screen * clip.w;
        // A high-voltage line's wires keep a trace of opacity however far, so the line still
        // reads from kilometres away; a bundle's other sub-conductors fade as they close.
        float kind = mod(wk.w, 4.0);
        bool trunk = wk.w >= 16.0;
        float least = kind == 1.0 ? 0.0 : trunk ? trunkFloor : mod(wk.w, 8.0) >= 4.0 ? highFloor : 0.0;
        vFar = smoothstep(${farFromM.toFixed(1)}, ${farToneM.toFixed(1)}, dist) * ${farTone.toFixed(2)};
        vAlpha = max(min(1.0, truePx / drawn), least) * (kind == 1.0 ? open : 1.0);
        vAlpha *= 1.0 - smoothstep(reachM * 0.8, reachM, dist);
        // A wire the import cut fades out along its span.
        if (mod(wk.w, 16.0) >= 8.0) vAlpha *= 1.0 - smoothstep(0.15, 0.95, t);
        // A closed bundle's other sub-conductors: nothing to draw, so no fragments either.
        if (kind == 1.0 && open <= 0.0) clip = vec4(2.0, 2.0, 2.0, 1.0);
        gl_Position = clip;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform vec3 colour;
      varying float vAlpha;
      varying float vFar;
      #include <fog_pars_fragment>
      void main() {
        if (vAlpha < 0.004) discard;
        gl_FragColor = vec4(colour * (1.0 - vFar), vAlpha);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    // The strip turns to face the screen; either winding.
    side: DoubleSide,
    fog: true,
  });
}

/** One instanced strip for the wires of `arrays`, in `material` (wireMaterial). */
export function wireMesh(arrays: WireArrays, material: ShaderMaterial) {
  const base: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= wireSegments; i++) {
    base.push(i / wireSegments, -1, 0, i / wireSegments, 1, 0);
    if (i < wireSegments) {
      const k = i * 2;
      index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(base, 3));
  geometry.setIndex(index);
  geometry.setAttribute('wa', new InstancedBufferAttribute(arrays.wa, 3));
  geometry.setAttribute('wb', new InstancedBufferAttribute(arrays.wb, 3));
  geometry.setAttribute('wk', new InstancedBufferAttribute(arrays.wk, 4));
  geometry.setAttribute('wo', new InstancedBufferAttribute(arrays.wo, 2));
  geometry.instanceCount = arrays.wa.length / 3;
  const mesh = new Mesh(geometry, material);
  mesh.name = 'power wires';
  mesh.frustumCulled = false;
  // Its geometry is the unit strip the shader bends: nothing to pick.
  mesh.raycast = () => {};
  // The viewport of the target being drawn (the canvas, or a style's or effect's own target).
  mesh.onBeforeRender = (renderer) => {
    renderer.getCurrentViewport(material.uniforms.viewport!.value as Vector4);
  };
  return mesh;
}
