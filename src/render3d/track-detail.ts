import {
  BoxGeometry,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
  type Material,
  type PerspectiveCamera,
} from 'three';
import { pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { railHeightAt, type RailGraph, type RailHeights } from '../network/rail';
import { style } from '../render/style';
import type { Pick } from '../render/types';
import type { cityHeights } from './heights';
import type { TrackRise } from './track-rise';

type Track = RailGraph['tracks'][number];

/**
 * Real 3D track near the camera: heavy rail on a ballast bed with a trapezoid profile, sleepers
 * and two raised rails with a worn running surface; trams' grooved rails flush in the street, and
 * rails standing a little proud of a grass or paved bed. Built per 100 m chunk when the camera
 * first comes within `trackLod.rangeM` of it, shown only within that range; beyond it the flat
 * rail paint (`rail.ts`) is all there is, so a whole-city view costs what it did. The paint that
 * the detail replaces (tram rails, sleepers and grooves, rails across a road) is discarded within
 * `trackLod.sleeperRangeM` (`fadePaint`); heavy rail's paint lies under the ballast.
 *
 * Heights stand on the rail top (`track-rise.ts`) the trains run on: a heavy-rail rail is 0.16 m
 * tall on a sleeper 0.14 m deep, bedded 0.06 m in ballast whose shoulder lies 1.6 m out and whose
 * toe meets the formation (the rail height the structures and the paint lie on) 2 m out. Switches
 * and crossings overlap their tracks' beds and rails; platforms stay flat paint.
 */
export const trackLod = { chunkM: 100, rangeM: 240, sleeperRangeM: 100, stepM: 4 };

const gauge = 1.435;
const rail = {
  head: 0.072,
  /** Lateral center of each rail, half the gauge plus half a head. */
  at: (gauge + 0.072) / 2,
};
const heavy = {
  railM: 0.16,
  sleeper: { length: 2.6, width: 0.26, depth: 0.14, spacing: 0.6 },
  ballast: { shoulder: 1.6, toe: 2.0, belowSleeperTop: 0.06 },
};
const tram = {
  /** The rail's height above its bed's top (TASK-135: bed 0.12 m, rail top 0.17 m). */
  railM: 0.07,
  sleeper: {
    length: style.tram.sleeperLengthM,
    width: style.tram.sleeperWidthM,
    depth: 0.08,
    spacing: style.tram.sleeperSpacingM,
  },
  /** A grooved rail flush in the street: running head, groove and check lip, gauge side in. */
  groove: { head: 0.055, groove: 0.035, lip: 0.02, lift: 0.008 },
};
const colors = {
  ballast: 0x8e8a83,
  worn: 0xd8dadb,
  steel: 0x8a8885,
  rust: 0x6c5f53,
  groove: 0x2f3234,
  concrete: 0xbab6ad,
  timber: 0x6b5644,
};

/** One face of a profile swept along the track: from (u0, v0) to (u1, v1), `u` to the left of
 * travel, `v` up from the rail top (`top`) or the formation. Its outward normal is (-dv, du). */
interface Face {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  top0: boolean;
  top1: boolean;
  /** At (u0, v0), and at (u1, v1). */
  color: number;
  color1: number;
  gravel: number;
}
const face = (
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  color: number,
  top0 = true,
  top1 = top0,
  gravel = 0,
  color1 = color,
): Face => ({ u0, v0, u1, v1, top0, top1, color, color1, gravel });

/** A rail at lateral `c`, `depth` tall below the rail top: its sides rusty at the foot and
 * steel at the head, its running surface worn bright. Three faces: the I-section's web and foot
 * are below what shows at the distances the detail is drawn. */
function railFaces(c: number, depth: number): Face[] {
  const h = rail.head / 2;
  return [
    face(c - h, -depth, c - h, 0, colors.rust, true, true, 0, colors.steel),
    face(c - h, 0, c + h, 0, colors.worn),
    face(c + h, 0, c + h, -depth, colors.steel, true, true, 0, colors.rust),
  ];
}
const heavyFaces: Face[] = [
  face(
    -heavy.ballast.toe,
    -0.02,
    -heavy.ballast.shoulder,
    -heavy.railM - heavy.ballast.belowSleeperTop,
    colors.ballast,
    false,
    true,
    1,
  ),
  face(
    -heavy.ballast.shoulder,
    -heavy.railM - heavy.ballast.belowSleeperTop,
    heavy.ballast.shoulder,
    -heavy.railM - heavy.ballast.belowSleeperTop,
    colors.ballast,
    true,
    true,
    1,
  ),
  face(
    heavy.ballast.shoulder,
    -heavy.railM - heavy.ballast.belowSleeperTop,
    heavy.ballast.toe,
    -0.02,
    colors.ballast,
    true,
    false,
    1,
  ),
  ...railFaces(rail.at, heavy.railM),
  ...railFaces(-rail.at, heavy.railM),
];
const bedFaces = [...railFaces(rail.at, tram.railM), ...railFaces(-rail.at, tram.railM)];
const grooveFaces = [1, -1].flatMap((side) => {
  const { head, groove, lip, lift } = tram.groove;
  const gaugeFace = gauge / 2;
  const strip = (a: number, b: number, color: number) =>
    face(Math.min(side * a, side * b), lift, Math.max(side * a, side * b), lift, color);
  return [
    strip(gaugeFace, gaugeFace + head, colors.worn),
    strip(gaugeFace - groove, gaugeFace, colors.groove),
    strip(gaugeFace - groove - lip, gaugeFace - groove, colors.steel),
  ];
});

/** Below this rail top a track lies flush in a road: grooved rails, no sleepers. */
const flushM = 0.1;

type Kind = 'heavy' | 'street' | 'bed' | 'ballastBed';
const kindOf = (t: Track): Kind =>
  t.kind !== 'tram'
    ? 'heavy'
    : (t.form ?? 'embedded') === 'embedded'
      ? 'street'
      : t.form === 'ballast'
        ? 'ballastBed'
        : 'bed';

interface Piece {
  track: Track;
  s0: number;
  s1: number;
}
interface Chunk {
  pieces: Piece[];
  min: Vector3;
  max: Vector3;
  group?: Group;
  sleepers?: InstancedMesh;
  /** Vertex ranges of each track in the chunk's mesh, for the selection. */
  spans?: Map<number, [number, number][]>;
}

/** Ballast gravel, concrete grain: a value noise in world space, faded out where a pixel spans
 * several stones. `gravel` per vertex, or one amount for the whole material. */
export function grain(material: MeshLambertMaterial, key: string, amount?: number) {
  material.onBeforeCompile = (shader) => {
    const perVertex = amount === undefined;
    shader.vertexShader = shader.vertexShader
      .replace(
        'void main() {',
        `${perVertex ? 'attribute float gravel;\n' : ''}varying float vGrain;\nvarying vec3 vGrainPos;\nvoid main() {`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vGrain = ${perVertex ? 'gravel' : amount.toFixed(3)};
        vec4 grainPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          grainPos = instanceMatrix * grainPos;
        #endif
        vGrainPos = (modelMatrix * grainPos).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `varying float vGrain;
        varying vec3 vGrainPos;
        float grainHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float grainNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(grainHash(i), grainHash(i + vec2(1.0, 0.0)), f.x),
            mix(grainHash(i + vec2(0.0, 1.0)), grainHash(i + vec2(1.0)), f.x), f.y);
        }
        void main() {`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 q = vGrainPos.xz + vec2(0.37, 0.71) * vGrainPos.y;
          float stones = grainNoise(q * 16.0), coarse = grainNoise(q * 4.3);
          float fine = 1.0 - smoothstep(0.02, 0.09, length(fwidth(q)));
          float g = mix(0.5, stones, fine) * 0.65 + coarse * 0.35;
          diffuseColor.rgb *= 1.0 + vGrain * (g - 0.5) * 0.7;
        }`,
      );
  };
  material.customProgramCacheKey = () => key;
  return material;
}

/** A unit box without its bottom face, which lies in the ballast. */
export function sleeperBox() {
  const box = new BoxGeometry(1, 1, 1);
  const index = box.getIndex()!;
  // BoxGeometry's faces: +x, -x, +y, -y, +z, -z, six indices each.
  const kept = Array.from(index.array).filter((_, i) => Math.floor(i / 6) !== 3);
  return box.setIndex(kept);
}

export class TrackDetail3D {
  readonly group = new Group();
  /** A chunk's two meshes, empty and hidden, standing for the chunks built as the camera comes
   * near; added beside `group`, a drawn style compiles their programs with the rest of the scene,
   * so the first chunk does not compile them on its first draw
   * (docs/findings/2026-12-11-camera-stall). */
  readonly samples: Group;
  /** Within this distance of the camera the rail paint the detail replaces is discarded. */
  readonly radius = { value: 0 };
  /** Whether a chunk stands in range, as of the last `update`. */
  shown = false;
  private readonly chunks: Chunk[] = [];
  private readonly material = grain(
    new MeshLambertMaterial({ vertexColors: true }),
    'track-detail',
  );
  private readonly sleeperMaterial = grain(new MeshLambertMaterial(), 'track-sleepers', 0.35);
  private readonly sleeperBox = sleeperBox();
  private selected: number | null = null;
  /** Time spent building chunks, and the longest one, in ms. */
  private readonly built = { totalMs: 0, maxMs: 0 };

  constructor(
    city: CompiledCity,
    private readonly heights: ReturnType<typeof cityHeights>,
    private readonly rails: RailHeights,
    private readonly rise: TrackRise,
  ) {
    this.group.name = 'track-detail';
    this.samples = this.makeSamples();
    const graph = city.rail;
    if (!graph) return;
    const byKey = new Map<number, Chunk>();
    const { chunkM, stepM } = trackLod;
    for (const t of graph.tracks) {
      const grade = rails.grades[t.idx];
      if (grade === 'tunnel' || grade === 'covered') continue;
      const n = Math.max(1, Math.ceil(t.lengthM / stepM));
      let piece: Piece | undefined,
        pieceKey = NaN;
      for (let i = 0; i < n; i++) {
        const s0 = (i * t.lengthM) / n,
          s1 = ((i + 1) * t.lengthM) / n;
        const m = pointAtDistance(t.line, t.cumulative, (s0 + s1) / 2);
        const key = (Math.floor(m.x / chunkM) + 32768) * 65536 + Math.floor(m.y / chunkM) + 32768;
        if (piece && key === pieceKey) piece.s1 = s1;
        else {
          let chunk = byKey.get(key);
          if (!chunk)
            byKey.set(
              key,
              (chunk = {
                pieces: [],
                min: new Vector3(Infinity, Infinity, Infinity),
                max: new Vector3(-Infinity, -Infinity, -Infinity),
              }),
            );
          chunk.pieces.push((piece = { track: t, s0, s1 }));
          pieceKey = key;
        }
        const chunk = byKey.get(key)!;
        const z = this.formation(t, m, (s0 + s1) / 2);
        chunk.min.min(new Vector3(m.x - stepM - 2.5, z - 1, m.y - stepM - 2.5));
        chunk.max.max(new Vector3(m.x + stepM + 2.5, z + 1, m.y + stepM + 2.5));
      }
    }
    this.chunks = [...byKey.values()];
  }

  private makeSamples() {
    const empty = () => new Float32BufferAttribute([], 3);
    const geometry = new BufferGeometry()
      .setAttribute('position', empty())
      .setAttribute('normal', empty())
      .setAttribute('color', empty())
      .setAttribute('gravel', new Float32BufferAttribute([], 1));
    const mesh = new Mesh(geometry, this.material);
    mesh.receiveShadow = true;
    const sleepers = new InstancedMesh(this.sleeperBox, this.sleeperMaterial, 1);
    sleepers.setColorAt(0, new Color());
    sleepers.count = 0;
    sleepers.receiveShadow = true;
    const group = new Group().add(mesh, sleepers);
    group.name = 'track-detail-samples';
    group.visible = false;
    return group;
  }

  private formation(t: Track, p: Vec2, s: number) {
    return this.heights.terrain.groundAt(p.x, p.y) + railHeightAt(this.rails, t, s);
  }

  /** Shows the chunks in range, building those not built yet within `budgetMs`. True while some
   * in range wait to be built. */
  update(camera: PerspectiveCamera, budgetMs = 8) {
    const eye = camera.position;
    const box = new Vector3();
    const start = performance.now();
    let radius = trackLod.rangeM,
      pending = false;
    this.shown = false;
    const near = this.chunks
      .map((chunk) => ({ chunk, d: box.copy(eye).clamp(chunk.min, chunk.max).distanceTo(eye) }))
      .sort((a, b) => a.d - b.d);
    for (const { chunk, d } of near) {
      const inRange = d < trackLod.rangeM;
      if (inRange && !chunk.group && performance.now() - start < budgetMs) {
        const before = performance.now();
        this.build(chunk);
        const ms = performance.now() - before;
        this.built.totalMs += ms;
        this.built.maxMs = Math.max(this.built.maxMs, ms);
      }
      if (inRange && !chunk.group) {
        pending = true;
        radius = Math.min(radius, d);
      }
      if (chunk.group) {
        chunk.group.visible = inRange;
        this.shown ||= inRange;
        chunk.sleepers!.visible = d < trackLod.sleeperRangeM;
      }
    }
    // Tram sleepers' paint gives way only where the detail's sleepers stand.
    this.radius.value = Math.min(radius, trackLod.sleeperRangeM);
    return pending;
  }

  /** Tints the selected track's ballast and rails as its paint is. */
  select(pick: Pick | null) {
    const track = pick?.kind === 'track' ? pick.track : null;
    if (track === this.selected) return;
    const previous = this.selected;
    this.selected = track;
    for (const chunk of this.chunks)
      for (const t of [previous, track])
        if (t !== null && chunk.spans?.has(t)) this.paint(chunk, t, t === track);
  }

  private paint(chunk: Chunk, track: number, selected: boolean) {
    const geometry = (chunk.group!.children[0] as Mesh).geometry;
    const color = geometry.getAttribute('color'),
      base = geometry.userData.base as Float32Array;
    const accent = new Color(style.selection);
    for (const [from, to] of chunk.spans!.get(track)!)
      for (let i = from; i < to; i++)
        if (selected)
          color.setXYZ(
            i,
            base[i * 3]! * 0.4 + accent.r * 0.6,
            base[i * 3 + 1]! * 0.4 + accent.g * 0.6,
            base[i * 3 + 2]! * 0.4 + accent.b * 0.6,
          );
        else color.setXYZ(i, base[i * 3]!, base[i * 3 + 1]!, base[i * 3 + 2]!);
    color.needsUpdate = true;
  }

  private build(chunk: Chunk) {
    const positions: number[] = [],
      normals: number[] = [],
      vertexColors: number[] = [],
      gravel: number[] = [];
    const sleepers: { m: Matrix4; color: number }[] = [];
    const spans = new Map<number, [number, number][]>();
    const color = new Color();
    const ground = (x: number, y: number) => this.heights.terrain.groundAt(x, y);
    for (const { track: t, s0, s1 } of chunk.pieces) {
      const kind = kindOf(t);
      const from = positions.length / 3;
      // Stations: the piece's ends and the line's vertices, at most `stepM` apart.
      const at = [s0];
      for (const v of t.cumulative) if (v > s0 + 0.01 && v < s1 - 0.01) at.push(v);
      at.push(s1);
      const stations: number[] = [s0];
      for (let i = 1; i < at.length; i++) {
        const n = Math.ceil((at[i]! - at[i - 1]!) / trackLod.stepM);
        for (let k = 1; k <= n; k++) stations.push(at[i - 1]! + ((at[i]! - at[i - 1]!) * k) / n);
      }
      const frames = stations.map((s) => {
        const p = pointAtDistance(t.line, t.cumulative, s);
        const a = pointAtDistance(t.line, t.cumulative, Math.max(0, s - 0.75)),
          b = pointAtDistance(t.line, t.cumulative, Math.min(t.lengthM, s + 0.75));
        const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        // Left of travel in the map frame (x east, y south).
        return {
          p,
          ux: (b.x - a.x) / d,
          uy: (b.y - a.y) / d,
          lx: (b.y - a.y) / d,
          ly: -(b.x - a.x) / d,
          h: railHeightAt(this.rails, t, s),
          rise: this.rise(t.idx, s),
        };
      });
      for (let i = 1; i < frames.length; i++) {
        const fa = frames[i - 1]!,
          fb = frames[i]!;
        const flush = (fa.rise + fb.rise) / 2 < flushM;
        const faces =
          kind === 'heavy' ? heavyFaces : kind === 'street' || flush ? grooveFaces : bedFaces;
        for (const f of faces) {
          const corner = (fr: typeof fa, u: number, v: number, top: boolean) => {
            const x = fr.p.x + fr.lx * u,
              y = fr.p.y + fr.ly * u;
            return [x, ground(x, y) + fr.h + (top ? fr.rise : 0) + v, y];
          };
          const quad = [
            corner(fa, f.u0, f.v0, f.top0),
            corner(fb, f.u0, f.v0, f.top0),
            corner(fb, f.u1, f.v1, f.top1),
            corner(fa, f.u1, f.v1, f.top1),
          ];
          // The outward normal (-dv, du) in the profile, turned into the world at each end.
          const du = f.u1 - f.u0,
            dv = f.v1 - f.v0,
            len = Math.hypot(du, dv) || 1;
          const nu = -dv / len,
            nv = du / len;
          const normal = (fr: typeof fa) => [fr.lx * nu, nv, fr.ly * nu];
          const n = [normal(fa), normal(fb), normal(fb), normal(fa)];
          for (const k of [0, 1, 2, 0, 2, 3]) {
            positions.push(...quad[k]!);
            normals.push(...n[k]!);
            color.setHex(k < 2 ? f.color : f.color1);
            vertexColors.push(color.r, color.g, color.b);
            gravel.push(f.gravel);
          }
        }
      }
      const to = positions.length / 3;
      if (to > from) {
        const list = spans.get(t.idx) ?? [];
        list.push([from, to]);
        spans.set(t.idx, list);
      }
      // Sleepers, at their spacing from the track's start.
      if (kind === 'heavy' || kind === 'ballastBed') {
        const size = kind === 'heavy' ? heavy.sleeper : tram.sleeper;
        // A heavy-rail sleeper under the rails, a tram's 2 cm proud of its 0.12 m bed.
        const top = kind === 'heavy' ? -heavy.railM : -0.03;
        const first = Math.ceil((s0 - size.spacing / 2) / size.spacing);
        for (let k = first; (k + 0.5) * size.spacing < s1; k++) {
          const s = (k + 0.5) * size.spacing;
          // None where the track lies flush across a road.
          if (s < s0 || this.rise(t.idx, s) < flushM) continue;
          const p = pointAtDistance(t.line, t.cumulative, s);
          const a = pointAtDistance(t.line, t.cumulative, Math.max(0, s - 0.75)),
            b = pointAtDistance(t.line, t.cumulative, Math.min(t.lengthM, s + 0.75));
          const z = this.formation(t, p, s) + this.rise(t.idx, s);
          sleepers.push({
            m: new Matrix4().compose(
              new Vector3(p.x, z + top - size.depth / 2, p.y),
              new Quaternion().setFromAxisAngle(
                new Vector3(0, 1, 0),
                -Math.atan2(b.y - a.y, b.x - a.x),
              ),
              new Vector3(size.width, size.depth, size.length),
            ),
            color: t.service && kind === 'heavy' ? colors.timber : colors.concrete,
          });
        }
      }
    }
    const geometry = new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(positions, 3))
      .setAttribute('normal', new Float32BufferAttribute(normals, 3))
      .setAttribute('color', new Float32BufferAttribute(vertexColors, 3))
      .setAttribute('gravel', new Float32BufferAttribute(gravel, 1));
    geometry.userData.base = Float32Array.from(vertexColors);
    const mesh = new Mesh(geometry, this.material);
    mesh.name = 'track-detail-chunk';
    mesh.receiveShadow = true;
    const instanced = new InstancedMesh(this.sleeperBox, this.sleeperMaterial, sleepers.length);
    instanced.name = 'track-sleepers';
    instanced.receiveShadow = true;
    sleepers.forEach(({ m, color: hex }, i) => {
      instanced.setMatrixAt(i, m);
      instanced.setColorAt(i, color.setHex(hex));
    });
    instanced.computeBoundingSphere();
    chunk.group = new Group().add(mesh, instanced);
    chunk.sleepers = instanced;
    chunk.spans = spans;
    this.group.add(chunk.group);
    if (this.selected !== null && spans.has(this.selected)) this.paint(chunk, this.selected, true);
  }

  /** Counts for tests and the canvas dataset: chunks built and shown, and their build time. */
  counts() {
    return {
      buildMs: Math.round(this.built.totalMs),
      maxBuildMs: Math.round(this.built.maxMs),
      chunks: this.chunks.length,
      built: this.chunks.filter((c) => c.group).length,
      shown: this.chunks.filter((c) => c.group?.visible).length,
    };
  }
}

/**
 * Discards the paint the detail replaces (vertices flagged `replaced`) within `radius` of the
 * camera, where the detail stands instead.
 */
export function fadePaint(material: Material, radius: { value: number }) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.trackDetailRadius = radius;
    shader.vertexShader = shader.vertexShader
      .replace(
        'void main() {',
        'attribute float replaced;\nvarying float vReplaced;\nvarying vec3 vPaintPos;\nvoid main() {',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvReplaced = replaced;\nvPaintPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader.replace(
      'void main() {',
      `uniform float trackDetailRadius;
      varying float vReplaced;
      varying vec3 vPaintPos;
      void main() {
        if (vReplaced > 0.5 && distance(vPaintPos, cameraPosition) < trackDetailRadius) discard;`,
    );
  };
  material.customProgramCacheKey = () => 'rail-paint-fade';
}
