import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Frustum,
  Group,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  MeshLambertMaterial,
  BoxGeometry,
  Vector2,
  Sphere,
  Vector3,
  type PerspectiveCamera,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ContextFeature } from '../schema';
import { rotorOverhangM, towerBaseM } from '../render/layers/turbines';
import { pixelScale, pointHalos } from './airfield-lights';

// Wind turbines (design 2026-12-21): a tapered tower, a nacelle with its spinner and a three-bladed
// rotor, instanced, the rotor facing into the scene's wind and turning at its speed. Blade tips of
// turbines over 100 m carry the German red-white-red marking, and their nacelles the flashing red
// night light ("Feuer W, rot"), synchronised; over 150 m a steady light halfway up the tower too.

/** The wind the rotors face and turn in: m/s at roof height, and the direction it blows from,
 * degrees clockwise from north (effects.ts `Weather`). */
export interface TurbineWind {
  windMs: number;
  windFromDeg: number;
}

/** One turbine as drawn: its tower axis `x`, `z` (world, z south), the ground at the axis and the
 * lowest ground round its base, its hub height and rotor diameter, and its own phase and yaw
 * jitter. */
export interface TurbineSite {
  x: number;
  z: number;
  groundY: number;
  baseY: number;
  hubM: number;
  rotorM: number;
  phase: number;
  jitterRad: number;
}

const TILT = (5 * Math.PI) / 180;
const WHITE = 0xffffff,
  RED = 0xc8102e,
  LIGHT_RED = 0xff2a1a;
/** The blade tips' marking and the night light, on turbines whose tip is higher than this. */
export const markedTipM = 100;
/** A second light halfway up the tower, above this tip height. */
export const towerLightTipM = 150;
/** The tower's reach below the lowest ground round it, so it never floats on a slope. */
const footM = 3;
/** The night lights' glow: 8 m across, and never under 3 px either side of its centre, so a
 * farm's lights read from the horizon. */
const haloM = 8,
  haloPx = 3;
/** A rotor this many pixels across or more counts as turning on screen. */
const turningPx = 15;
/** The blades' mean chord, over the rotor's diameter, for the shadow map's key. */
const bladeChord = 0.04;
/** The narrowest the parts are drawn, in pixels either side of each surface. */
const minPx = 0.45;

/** A position hash in [0, 1), for each turbine's phase and yaw jitter. */
function hash(x: number, z: number, salt: number) {
  const s = Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

/** The turbines among `features`, seated on `groundAt`. */
export function turbineSites(
  features: readonly ContextFeature[],
  groundAt: (x: number, y: number) => number,
): TurbineSite[] {
  return features.flatMap((f) => {
    if (f.kind !== 'point' || f.class !== 'wind_turbine') return [];
    const { x, y } = f.pos;
    const hubM = f.heightM ?? 135,
      rotorM = f.crownM ?? 115;
    const r = towerBaseM(hubM, rotorM) / 2 + 1;
    const groundY = groundAt(x, y);
    const baseY = Math.min(
      groundY,
      groundAt(x + r, y),
      groundAt(x - r, y),
      groundAt(x, y + r),
      groundAt(x, y - r),
    );
    return [
      {
        x,
        z: y,
        groundY,
        baseY,
        hubM,
        rotorM,
        phase: hash(x, y, 1) * 2 * Math.PI,
        jitterRad: ((hash(x, y, 2) * 6 - 3) * Math.PI) / 180,
      },
    ];
  });
}

/** The rotor's speed, rad/s: the wind at the hub by the power law (exponent 0.2 over open land)
 * from roof height (15 m); idling at 0.5 rpm below the 2.5 m/s cut-in, then a tip-speed ratio of
 * 7 up to a 75 m/s tip, and feathered at 0.2 rpm above the 25 m/s cut-out. */
export function rotorSpeed(windMs: number, hubM: number, rotorM: number) {
  const rpm = (n: number) => (n * 2 * Math.PI) / 60;
  const hub = windMs * (hubM / 15) ** 0.2,
    r = rotorM / 2;
  if (hub < 2.5) return rpm(0.5);
  if (hub > 25) return rpm(0.2);
  return Math.min((7 * hub) / r, 75 / r);
}

/** The obstruction light's flash at wall-clock `ms` (UTC): on 1 s, off 0.5 s, on 1 s, off 1.5 s. */
export function flashOn(ms: number) {
  const p = ((ms % 4000) + 4000) % 4000;
  return p < 1000 || (p >= 1500 && p < 2500);
}

const tipM = (s: TurbineSite) => s.hubM + s.rotorM / 2;
const nacelleScale = (s: TurbineSite) => s.rotorM / 100;
/** The nacelle's half height at scale 1 (a 100 m rotor). */
const nacelleHalfM = 2.25;

function coloured(geometry: BufferGeometry, hex: number) {
  const c = new Color(hex);
  const n = geometry.getAttribute('position').count;
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) colors.set([c.r, c.g, c.b], i * 3);
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return geometry;
}

/** A tower of unit height from y 0, base diameter 1, the top `ratio` of it; open ends (the base is
 * underground, the top in the nacelle). */
const towerGeometry = (ratio: number) =>
  coloured(new CylinderGeometry(0.5 * ratio, 0.5, 1, 16, 1, true).translate(0, 0.5, 0), WHITE);

/** The nacelle and spinner for a 100 m rotor, the hub at the origin, upwind along +x. */
function nacelleGeometry() {
  const body = new BoxGeometry(13, 4.5, 4.5).translate(-2.5, 0, 0);
  // The spinner: a rounded cone, its widest 3.6 m round the rotor plane (6 m upwind).
  const spinner = new LatheGeometry(
    [
      new Vector2(3.0, 0),
      new Vector2(3.6, 1.2),
      new Vector2(3.1, 2.8),
      new Vector2(1.6, 4.3),
      new Vector2(0.01, 5),
    ],
    12,
  )
    .rotateZ(-Math.PI / 2)
    .translate(4.8, 0, 0);
  const merged = mergeGeometries([
    coloured(body.toNonIndexed(), WHITE),
    coloured(spinner.toNonIndexed(), WHITE),
  ])!;
  body.dispose();
  spinner.dispose();
  return merged;
}

/** Radial stations along a blade (of a unit radius), each band edge twice. */
const stations = [0.04, 0.1, 0.2, 0.35, 0.5, 0.7, 0.7, 0.8, 0.8, 0.9, 0.9, 1];
const bandOf = (i: number) => (i < 6 ? 0 : Math.floor((i - 6) / 2) + 1);
const chordOf = (u: number) =>
  u <= 0.1 ? 0.045 : u <= 0.2 ? 0.045 + (u - 0.1) * 0.3 : 0.075 - ((u - 0.2) / 0.8) * 0.063;
const thicknessOf = (u: number) =>
  u <= 0.1
    ? 0.045
    : u <= 0.2
      ? 0.045 + ((u - 0.1) / 0.1) * (0.25 * 0.075 - 0.045)
      : chordOf(u) * (0.25 - ((u - 0.2) / 0.8) * 0.15);

/** Three flat blades of unit radius in the rotor plane (y-z), the axis along +x; `banded`: the
 * outer 0.3 of each in red, white and red bands. */
export function rotorGeometry(banded: boolean) {
  const positions: number[] = [],
    normals: number[] = [],
    colors: number[] = [],
    index: number[] = [];
  const red = new Color(RED),
    white = new Color(WHITE);
  const sides = 6;
  for (let blade = 0; blade < 3; blade++) {
    const a = (blade * 2 * Math.PI) / 3;
    const radial = [0, Math.cos(a), Math.sin(a)],
      tangent = [0, -Math.sin(a), Math.cos(a)];
    const first = positions.length / 3;
    stations.forEach((u, i) => {
      const chord = chordOf(u),
        thick = thicknessOf(u);
      const c = banded && bandOf(i) % 2 === 1 ? red : white;
      for (let k = 0; k < sides; k++) {
        const t = (k * 2 * Math.PI) / sides;
        const along = (Math.cos(t) * chord) / 2,
          across = (Math.sin(t) * thick) / 2;
        // The ellipse's normal.
        const nt = Math.cos(t) / chord,
          nx = Math.sin(t) / thick;
        const nl = Math.hypot(nt, nx);
        positions.push(
          across,
          radial[1]! * u + tangent[1]! * along,
          radial[2]! * u + tangent[2]! * along,
        );
        normals.push(nx / nl, (tangent[1]! * nt) / nl, (tangent[2]! * nt) / nl);
        colors.push(c.r, c.g, c.b);
      }
    });
    for (let i = 0; i + 1 < stations.length; i++) {
      if (stations[i] === stations[i + 1]) continue;
      // A band edge: the ring after the duplicated one, so each band keeps its own colour.
      const from = first + i * sides,
        to = first + (i + 1) * sides;
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides;
        index.push(from + k, to + k, to + k1, from + k, to + k1, from + k1);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setIndex(index);
  // Spinning leaves an instance's bounds as they are: the unit disc's sphere.
  geometry.boundingSphere = new Sphere(new Vector3(), 1);
  return geometry;
}

/** The turbines' shared material: near-white (RAL 7035), shaded, and never thinner than `minPx`
 * either side, so a tower and its blades stay a hairline from the horizon. */
export function turbineMaterial() {
  const scale = { value: 0.001 };
  const material = new MeshLambertMaterial({ color: 0xdfe2df, vertexColors: true });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.turbinePixelScale = scale;
    shader.vertexShader =
      'uniform float turbinePixelScale;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        mvPosition.xyz += normalize(transformedNormal) * ${minPx.toFixed(2)} * turbinePixelScale * -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  material.customProgramCacheKey = () => 'turbine';
  return { material, scale };
}

/** The turbines' shapes and material, for several `Turbines3D` to share (the tiled region's
 * tiles): towers (low, tall), nacelle, rotors (plain, banded). */
export interface TurbineParts {
  material: ReturnType<typeof turbineMaterial>;
  towers: [BufferGeometry, BufferGeometry];
  nacelle: BufferGeometry;
  rotors: [BufferGeometry, BufferGeometry];
}

export function turbineParts(): TurbineParts {
  return {
    material: turbineMaterial(),
    towers: [towerGeometry(0.6), towerGeometry(0.45)],
    nacelle: nacelleGeometry(),
    rotors: [rotorGeometry(false), rotorGeometry(true)],
  };
}

const m = new Matrix4(),
  spin = new Matrix4(),
  tilt = new Matrix4().makeRotationZ(TILT),
  yaw = new Matrix4(),
  sphere = new Sphere(),
  frustum = new Frustum(),
  projScreen = new Matrix4();

/** The turbines among a city's (or a tile's) context features: one instanced mesh per part. */
export class Turbines3D {
  readonly group = new Group();
  readonly sites: TurbineSite[];
  private readonly material: ReturnType<typeof turbineMaterial>;
  /** Its shapes and material are shared (`parts`): another's to dispose. */
  private readonly shared: boolean;
  private readonly towers: InstancedMesh[];
  private readonly nacelles: InstancedMesh;
  private readonly rotors: InstancedMesh[];
  /** Each rotor mesh's turbines, by index into `sites`. */
  private readonly rotorSites: number[][];
  private readonly lights: ReturnType<typeof pointHalos>;
  private readonly towerLights: ReturnType<typeof pointHalos>;
  private wind: TurbineWind = { windMs: 3, windFromDeg: 250 };
  /** Each turbine's blade angle, carried on across changes of wind. */
  private readonly angles: Float64Array;
  /** The wall-clock second the angles were last turned to; NaN while they stand at their phase. */
  private turnedS = NaN;
  private frameMs = -Infinity;
  private light = 0;
  private flash = true;
  /** Bumped each time the rotors move, for the scene's shadow map. */
  frame = 0;

  /** The turbines of `features` on `groundAt`; or `sites` as given (a tile's, the tiled region's),
   * drawn with `parts` shared with other tiles. */
  constructor(
    features: readonly ContextFeature[],
    groundAt: (x: number, y: number) => number,
    parts?: TurbineParts,
    sites = turbineSites(features, groundAt),
  ) {
    this.material = parts?.material ?? turbineMaterial();
    this.shared = !!parts;
    this.group.name = 'wind-turbines';
    this.group.matrixAutoUpdate = false;
    this.sites = sites;
    const { material } = this.material;
    const mesh = (geometry: BufferGeometry, count: number, name: string) => {
      const out = new InstancedMesh(geometry, material, count);
      out.name = name;
      out.castShadow = true;
      out.receiveShadow = true;
      out.matrixAutoUpdate = false;
      this.group.add(out);
      return out;
    };
    // Towers: a slimmer taper for the tall ones.
    const tall = sites.map((s) => s.hubM >= 100);
    this.towers = [false, true].map((t) => {
      const own = sites.filter((_, i) => tall[i] === t);
      const towers = mesh(
        parts?.towers[t ? 1 : 0] ?? towerGeometry(t ? 0.45 : 0.6),
        own.length,
        `turbine-towers-${t ? 'tall' : 'low'}`,
      );
      own.forEach((s, i) => {
        const b = towerBaseM(s.hubM, s.rotorM);
        const top = s.groundY + s.hubM - nacelleHalfM * nacelleScale(s);
        const bottom = s.baseY - footM;
        towers.setMatrixAt(i, m.makeScale(b, top - bottom, b).setPosition(s.x, bottom, s.z));
      });
      return towers;
    });
    this.nacelles = mesh(parts?.nacelle ?? nacelleGeometry(), sites.length, 'turbine-nacelles');
    const banded = sites.map((s) => tipM(s) > markedTipM);
    this.rotorSites = [false, true].map((b) =>
      sites.flatMap((_, i) => (banded[i] === b ? [i] : [])),
    );
    this.rotors = [false, true].map((b, k) =>
      mesh(
        parts?.rotors[k] ?? rotorGeometry(b),
        this.rotorSites[k]!.length,
        `turbine-rotors-${b ? 'banded' : 'plain'}`,
      ),
    );
    for (const rotor of this.rotors) rotor.receiveShadow = false;
    const lit = sites.filter((s) => tipM(s) > markedTipM);
    const towerLit = sites.filter((s) => tipM(s) > towerLightTipM);
    this.lights = pointHalos(Math.max(1, lit.length), haloPx, 4);
    this.towerLights = pointHalos(Math.max(1, towerLit.length), haloPx, 4);
    const red = new Color(LIGHT_RED);
    const place = (
      halos: typeof this.lights,
      list: TurbineSite[],
      y: (s: TurbineSite) => number,
      name: string,
    ) => {
      list.forEach((s, i) => {
        halos.centres.setXYZW(i, s.x, y(s), s.z, haloM);
        halos.tints.setXYZ(i, red.r, red.g, red.b);
      });
      halos.geometry.instanceCount = list.length;
      halos.mesh.name = name;
      this.group.add(halos.mesh);
    };
    place(this.lights, lit, (s) => s.groundY + s.hubM + 0.03 * s.rotorM + 2, 'turbine-lights');
    place(this.towerLights, towerLit, (s) => s.groundY + s.hubM / 2, 'turbine-tower-lights');
    this.angles = Float64Array.from(sites, (s) => s.phase);
    this.poseNacelles();
    this.setLight(0);
  }

  /** The direction the rotors face: upwind, `(sin f, 0, -cos f)` in the world (z south). */
  setWind(wind: TurbineWind) {
    if (wind.windMs === this.wind.windMs && wind.windFromDeg === this.wind.windFromDeg) return;
    this.wind = { windMs: wind.windMs, windFromDeg: wind.windFromDeg };
    this.poseNacelles();
  }

  /** `on`: the scene's airfield-light level, 0 by day. */
  setLight(on: number) {
    this.light = on;
    this.applyLight();
  }

  private applyLight() {
    const { lights, towerLights, light } = this;
    lights.mesh.visible = light > 0 && lights.geometry.instanceCount > 0;
    towerLights.mesh.visible = light > 0 && towerLights.geometry.instanceCount > 0;
    lights.material.uniforms.intensity!.value = 2 * light * (this.flash ? 1 : 0);
    towerLights.material.uniforms.intensity!.value = 2 * light;
  }

  private yawOf(s: TurbineSite) {
    return Math.PI / 2 - (this.wind.windFromDeg * Math.PI) / 180 + s.jitterRad;
  }

  /** Yaws the nacelles into the wind, and the rotors with them. */
  private poseNacelles() {
    this.sites.forEach((s, i) => {
      const k = nacelleScale(s);
      m.makeScale(k, k, k)
        .premultiply(yaw.makeRotationY(this.yawOf(s)))
        .setPosition(s.x, s.groundY + s.hubM, s.z);
      this.nacelles.setMatrixAt(i, m);
    });
    this.nacelles.instanceMatrix.needsUpdate = true;
    this.nacelles.computeBoundingSphere();
    this.poseRotors();
    for (const rotor of this.rotors) rotor.computeBoundingSphere();
  }

  /** The rotors at their blade angles, upwind of the tower on the nacelle's heading. */
  private poseRotors() {
    this.rotorSites.forEach((list, k) => {
      const rotor = this.rotors[k]!;
      list.forEach((i, j) => {
        const s = this.sites[i]!;
        const psi = this.yawOf(s);
        const r = s.rotorM / 2,
          o = rotorOverhangM(s.rotorM);
        m.makeScale(r, r, r)
          .premultiply(spin.makeRotationX(this.angles[i]!))
          .premultiply(tilt)
          .premultiply(yaw.makeRotationY(psi))
          .setPosition(s.x + Math.cos(psi) * o, s.groundY + s.hubM, s.z - Math.sin(psi) * o);
        rotor.setMatrixAt(j, m);
      });
      rotor.instanceMatrix.needsUpdate = true;
    });
    this.frame++;
  }

  /** Turns the blades on to wall-clock `timeS` at the wind's speed: clockwise seen from upwind, a
   * negative turn about the upwind axis. */
  private turn(timeS: number) {
    if (Number.isFinite(this.turnedS)) {
      const dt = timeS - this.turnedS;
      this.sites.forEach((s, i) => {
        this.angles[i] =
          (this.angles[i]! - rotorSpeed(this.wind.windMs, s.hubM, s.rotorM) * dt) % (2 * Math.PI);
      });
    }
    this.turnedS = timeS;
    this.poseRotors();
  }

  /** Each frame: the parts' minimum width for the view, the rotors at `nowMs` (wall clock; at their
   * phase without `clock`), the night light's flash. True when a frame is wanted: a rotor at least
   * `turningPx` across in view, as often as its tips move half a pixel (at most 30 frames a
   * second), or the light switching on a lit turbine in view. */
  update(nowMs: number, camera: PerspectiveCamera, heightPx: number, clock: boolean) {
    if (!this.group.visible) return false;
    const scale = pixelScale(camera, heightPx);
    this.material.scale.value = scale;
    this.lights.material.uniforms.pixelScale!.value = scale;
    this.towerLights.material.uniforms.pixelScale!.value = scale;
    const view = this.inView(camera, scale);
    let wanted = false;
    const flash = !clock || flashOn(Date.now());
    if (flash !== this.flash) {
      this.flash = flash;
      this.applyLight();
      wanted = this.light > 0 && view.lit;
    }
    if (!clock) {
      if (Number.isFinite(this.turnedS)) {
        this.sites.forEach((s, i) => (this.angles[i] = s.phase));
        this.turnedS = NaN;
        this.poseRotors();
        return true;
      }
      return wanted;
    }
    if (view.tipPxPerS > 0) {
      const intervalMs = 1000 * Math.max(1 / 30, 0.5 / view.tipPxPerS);
      if (nowMs - this.frameMs >= intervalMs) {
        this.turn(nowMs / 1000);
        this.frameMs = nowMs;
        return true;
      }
    }
    return wanted;
  }

  /** What of the turbines is in view: the fastest blade tip, px/s, of the rotors at least
   * `turningPx` across (0 when none), and whether a lit turbine is in the frustum. */
  private inView(camera: PerspectiveCamera, scale: number) {
    projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
    let tipPxPerS = 0,
      lit = false;
    for (const s of this.sites) {
      sphere.center.set(s.x, s.groundY + s.hubM, s.z);
      sphere.radius = s.rotorM / 2;
      if (!frustum.intersectsSphere(sphere)) continue;
      lit ||= tipM(s) > markedTipM;
      const px = s.rotorM / (Math.max(sphere.center.distanceTo(camera.position), 1) * scale);
      if (px >= turningPx)
        tipPxPerS = Math.max(tipPxPerS, (rotorSpeed(this.wind.windMs, s.hubM, s.rotorM) * px) / 2);
    }
    return { tipPxPerS, lit };
  }

  /** A key for the scene's cached shadow map: changing with every fourth rotor pose while a
   * turbine within `extent` of `target` has blades whose chord covers 2 texels of the shadow map
   * (`mapSize` texels over `2 * extent`), else empty. */
  shadowKey(target: { x: number; z: number }, extent: number, mapSize: number) {
    const texel = (2 * extent) / mapSize;
    const seen = this.sites.some(
      (s) =>
        bladeChord * s.rotorM >= 2 * texel &&
        Math.hypot(s.x - target.x, s.z - target.z) < extent + s.rotorM,
    );
    return seen ? String(Math.floor(this.frame / 4)) : '';
  }

  /** Counts for tests and the canvas dataset. */
  counts() {
    return {
      turbines: this.sites.length,
      banded: this.rotorSites[1]!.length,
      lights: this.lights.geometry.instanceCount,
      towerLights: this.towerLights.geometry.instanceCount,
    };
  }

  /** The instanced parts, for tests: towers (low, tall), nacelles, rotors (plain, banded). */
  get meshes() {
    return { towers: this.towers, nacelles: this.nacelles, rotors: this.rotors };
  }

  dispose() {
    for (const o of [...this.towers, this.nacelles, ...this.rotors]) {
      if (!this.shared) o.geometry.dispose();
      o.dispose();
    }
    for (const h of [this.lights, this.towerLights]) {
      h.geometry.dispose();
      h.material.dispose();
    }
    if (!this.shared) this.material.material.dispose();
  }
}
