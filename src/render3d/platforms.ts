import {
  areaD,
  booleanOpD,
  ClipType,
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
} from 'clipper2-ts';
import Flatbush from 'flatbush';
import {
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  LinearMipMapLinearFilter,
  Mesh,
  MeshLambertMaterial,
  RepeatWrapping,
  ShapeUtils,
  Vector2,
} from 'three';
import {
  boxOf,
  distance,
  nearestOnPolyline,
  pointInPolygon,
  preparePolygon,
} from '../geo/polyline';
import { createRandom } from '../geo/random';
import type { Vec2 } from '../geo/vec2';
import { railHeightAt, type RailGraph, type RailHeights } from '../network/rail';
import { platformServices } from '../render/rail-brands';
import { platformRing, spine, type PlatformSlab } from '../render/station-furniture';
import type { CompiledCity } from '../network';
import { lampColors, platformLights } from '../render/lighting';
import { tramStopSize, type TramStopPlacement } from '../render/tram-stops';
import { style } from '../render/style';
import type { CityGeometry, Pick } from '../render/types';
import { railEnvelope, type cityHeights } from './heights';
import { railTopM, type TrackRise } from './track-rise';

/** The context renderer defaults an untagged roof to 3 m over grade. Keep that
 * headroom over a raised platform, without altering the imported feature. */
export function withPlatformRoofs(city: CityGeometry): CityGeometry {
  if (!city.rail || !city.context) return city;
  const lines = Object.values(city.rail.platforms).flatMap((p) => {
    const r = p.mode === 'rail' && platformRing(p.shape);
    const line = r && spine(r);
    return line ? [{ line: line.line, layer: p.layer }] : [];
  });
  if (!lines.length) return city;
  const features = city.context.features.map((f) => {
    if (
      f.kind !== 'area' ||
      f.class !== 'building' ||
      f.sub !== 'roof' ||
      (f.minHeightM !== undefined && f.minHeightM !== 3)
    )
      return f;
    const ring = f.rings[0]!;
    const inside = preparePolygon(closed(ring));
    const platform = lines.find((l) => l.line.some(inside));
    return platform ? { ...f, minHeightM: Math.max(3, platform.layer * 5 + 5.45) } : f;
  });
  return { ...city, context: { ...city.context, features } };
}
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const cut = (a: Vec2[][], b: Vec2[][], type = ClipType.Intersection) =>
  booleanOpD(type, a, b, FillRule.NonZero, 3);
const closed = (ring: Vec2[]) => [...ring, ring[0]!];
const inset = (rings: Vec2[][], d: number) =>
  inflatePathsD(rings, -d, JoinType.Miter, EndType.Polygon, 2, 3);

/** Cut the complete swept corridor, including bends, switches and stub ends, out of
 * the footprint before making any paving or edge detail. Keep the profile in the tile. */
export function platformSlabs(
  graph: RailGraph,
  heights: RailHeights,
  rise: TrackRise,
): PlatformSlab[] {
  const calls = platformServices(graph);
  const index = graph.tracks.length ? new Flatbush(graph.tracks.length) : null;
  for (const t of graph.tracks) {
    const b = boxOf(t.line);
    index!.add(b.minX, b.minY, b.maxX, b.maxY);
  }
  index?.finish();
  const slabs: PlatformSlab[] = [];
  for (const [i, p] of graph.platforms.entries()) {
    if (p.mode !== 'rail') continue;
    const ring = platformRing(p.shape);
    if (!ring) continue;
    const b = boxOf(ring);
    const tracks = (index?.search(b.minX - 8, b.minY - 8, b.maxX + 8, b.maxY + 8) ?? [])
      .map((k) => graph.tracks[k]!)
      .filter((t) => t.layer === p.layer || p.tracks.includes(t.id));
    const served = tracks.filter((t) => p.tracks.includes(t.id));
    const near = served.length ? served : tracks;
    const lines = tracks.map((t) => t.line);
    // Ten millimetres cover the round join's chord error (3 mm) and mm quantisation.
    const buffer = (r: number) =>
      lines.length ? inflatePathsD(lines, r, JoinType.Round, EndType.Round, 2, 3, 0.003) : [];
    const outlines = cut([ring], buffer(railEnvelope.halfM + 0.01), ClipType.Difference);
    const rings = outlines.map(closed);
    const s = spine(ring)?.line;
    const first = s?.[0] ?? ring[0]!,
      last = s?.at(-1) ?? ring[1]!;
    const angle = Math.atan2(last.y - first.y, last.x - first.x);
    const axis = { x: Math.cos(angle), y: Math.sin(angle) };
    const ds = ring.map((v) => dot(v, axis)),
      start = Math.min(...ds),
      length = Math.max(...ds) - start;
    const { sbahn, mainline, metro, tram } = calls.get(p.id)!;
    const height = tram ? 0.3 : sbahn && !mainline && !metro ? 0.96 : 0.76;
    const n = Math.max(1, Math.ceil(length / 3));
    let bed = 0;
    const profile = Array.from({ length: n + 1 }, (_, k) => {
      const v = s?.[Math.round((k * (s.length - 1)) / n)] ?? first;
      let z = p.layer * 5 + railTopM.rail,
        best = Infinity;
      let top = railTopM.rail;
      for (const t of near) {
        const q = nearestOnPolyline(t.line, v);
        if (q.away < best) {
          best = q.away;
          top = rise(t.idx, q.along);
          z = railHeightAt(heights, t, q.along) + top;
        }
      }
      bed = Math.max(bed, top);
      return z + height;
    });
    slabs.push({
      platform: p.id,
      index: i,
      layer: p.layer,
      rings,
      axis,
      start,
      length,
      tunnel: near.length > 0 && near.every((t) => heights.grades[t.idx] === 'tunnel'),
      rise: profile.every((z) => z === profile[0]) ? [profile[0]!] : profile,
      depth: height + bed,
      trackSide: cut(outlines, buffer(5)),
      ramp: length > 32 ? 2.5 : 0,
    });
  }
  return slabs;
}

export function platformLevel(s: PlatformSlab, p: Vec2, ramp = true) {
  const a = Math.max(0, Math.min(s.length, dot(p, s.axis) - s.start));
  const t = (a / Math.max(0.001, s.length)) * (s.rise.length - 1);
  const i = Math.floor(t),
    z = s.rise[i]! + ((s.rise[i + 1] ?? s.rise[i]!) - s.rise[i]!) * (t - i);
  return (
    z -
    (ramp && s.ramp ? Math.max(0, 1 - Math.min(a, s.length - a) / s.ramp) * (s.depth - 0.13) : 0)
  );
}

// A repeating two-metre patch of staggered paving, pale joints and aggregate.
// UVs on the coping and the wall run along the actual edge.
export function paving() {
  const size = 256,
    data = new Uint8Array(size * size * 4),
    rng = createRandom(741);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = (x + 32 * Math.floor(y / 32)) % 64,
        v = y % 32;
      const tile =
        ((Math.floor((x + 32 * Math.floor(y / 32)) / 64) % 4) + Math.floor(y / 32) * 3) % 5;
      const base = u === 0 || v === 0 ? 137 : u === 1 || v === 1 ? 241 : 206 + tile * 6;
      const i = (y * size + x) * 4;
      data.fill(Math.min(255, base + Math.floor(rng.uniform(-20, 20))), i, i + 3);
      data[i + 3] = 255;
    }
  const texture = new DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipMapLinearFilter;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}
type Ground = ReturnType<typeof cityHeights>['terrain']['groundAt'];
class Paving {
  positions: number[] = [];
  colors: number[] = [];
  uv: number[] = [];
  spans: { index: number; start: number; end: number }[] = [];
  add(s: PlatformSlab, ground: Ground) {
    const start = this.colors.length;
    const { axis, rings } = s;
    const across = { x: -axis.y, y: axis.x };
    const color = new Color();
    const level = (v: Vec2) => ground(v.x, v.y) + platformLevel(s, v);
    const vertex = (p: Vec2, z: number, u: number, v: number) => {
      this.positions.push(p.x, z, p.y);
      this.uv.push(u, v);
      this.colors.push(color.r, color.g, color.b);
    };
    const point = (a: number, b: number) => ({
      x: a * axis.x + b * across.x,
      y: a * axis.y + b * across.y,
    });
    const ds = rings.flat().map((v) => dot(v, across));
    const min = Math.min(...ds) - 1,
      max = Math.max(...ds) + 1;
    const cuts = [s.start - 1, s.start + s.length + 1];
    if (s.ramp) cuts.push(s.start + s.ramp, s.start + s.length - s.ramp);
    const v0 = rings[0]![0]!;
    const datum = ground(v0.x, v0.y);
    const slices =
      s.rise.length > 1
        ? s.rise.length - 1
        : rings.some((r) => r.some((v) => ground(v.x, v.y) !== datum))
          ? Math.ceil(s.length / 3)
          : 1;
    for (let k = 1; k < slices; k++) cuts.push(s.start + (k * s.length) / slices);
    cuts.sort((a, b) => a - b);
    const patches = cuts.slice(1).map((hi, k) => {
      const lo = cuts[k]!;
      return [point(lo, min), point(hi, min), point(hi, max), point(lo, max)];
    });
    const surface = (paths: Vec2[][], hex: number, lift: number) => {
      color.setHex(hex);
      for (const patch of patches) {
        const pieces = cut(paths, [patch]);
        for (const outer of pieces.filter((p) => areaD(p) > 0)) {
          const holes = pieces.filter((p) => areaD(p) < 0 && pointInPolygon(p[0]!, closed(outer)));
          const vec = (r: Vec2[]) => r.map((p) => new Vector2(p.x, p.y));
          const pts = [outer, ...holes].flat();
          for (const tri of ShapeUtils.triangulateShape(vec(outer), holes.map(vec)))
            for (const i of tri.reverse()) {
              const v = pts[i]!;
              vertex(v, level(v) + lift, dot(v, axis) / 2, dot(v, across) / 2);
            }
        }
      }
    };
    surface(rings, 0xb1aba1, 0);
    const strip = (from: number, to: number, hex: number, lift: number, track = true) => {
      const band = cut(from ? inset(rings, from) : rings, inset(rings, to), ClipType.Difference);
      surface(track ? cut(band, s.trackSide) : band, hex, lift);
    };
    strip(0, 0.35, 0xe5e1d5, 0.006, false);
    strip(0.55, 0.68, 0xfdfbf2, 0.009);
    strip(0.74, 1.13, 0x77736e, 0.008);
    strip(0.78, 1.09, 0xf7f3e7, 0.011);
    for (let k = 0; k < 5; k++) strip(0.81 + k * 0.056, 0.824 + k * 0.056, 0xc0b9aa, 0.014);
    const outlines: Vec2[][] = [];
    for (const ring of rings) {
      const outline = [ring[0]!];
      outlines.push(outline);
      for (let k = 1; k < ring.length; k++) {
        const a = ring[k - 1]!,
          b = ring[k]!,
          len = distance(a, b);
        const t0 = dot(a, axis),
          t1 = dot(b, axis);
        const ts = [
          0,
          1,
          ...cuts.map((d) => (d - t0) / (t1 - t0)).filter((t) => t > 0 && t < 1),
        ].sort((u, v) => u - v);
        const at = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        for (let j = 1; j < ts.length; j++) {
          outline.push(at(ts[j]!));
          const wall = (lo: number, hi: number, hex: number) => {
            color.setHex(hex);
            for (const [t, h] of [
              [ts[j - 1]!, lo],
              [ts[j]!, lo],
              [ts[j]!, hi],
              [ts[j - 1]!, lo],
              [ts[j]!, hi],
              [ts[j - 1]!, hi],
            ] as const) {
              const p = at(t);
              const top = level(p),
                bottom = ground(p.x, p.y) + platformLevel(s, p, false) - s.depth;
              vertex(
                p,
                h === -Infinity ? Math.min(top - 0.23, bottom) : top + h,
                (t * len) / 5,
                h === -Infinity ? 0.5 : -h / 3,
              );
            }
          };
          wall(-Infinity, -0.22, 0x807d76);
          wall(-0.22, -0.15, 0x494b49);
          wall(-0.15, 0.006, 0xdedace);
        }
      }
    }
    this.spans.push({ index: s.index, start, end: this.colors.length });
    return outlines;
  }
  mesh(map: DataTexture) {
    const geometry = new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(this.positions, 3))
      .setAttribute('color', new Float32BufferAttribute(this.colors, 3))
      .setAttribute('uv', new Float32BufferAttribute(this.uv, 2));
    geometry.computeVertexNormals();
    const mesh = new Mesh(
      geometry,
      new MeshLambertMaterial({ vertexColors: true, side: DoubleSide, map }),
    );
    mesh.receiveShadow = true;
    return mesh;
  }
}

export class Platforms3D {
  readonly group = new Group();
  readonly byId = new Map<string, PlatformSlab>();
  readonly outlines = new Map<string, Vec2[][]>();
  private readonly batches: { mesh: Mesh; spans: Paving['spans']; colors: Float32Array }[] = [];
  private readonly index: Flatbush | null;
  private readonly contains;
  constructor(
    readonly slabs: PlatformSlab[],
    private readonly ground: Ground,
  ) {
    const builders = [new Paving(), new Paving()];
    this.index = slabs.length ? new Flatbush(slabs.length) : null;
    this.contains = slabs.map((s) => {
      this.byId.set(s.platform, s);
      const b = boxOf(s.rings.flat());
      if (s.rings.length) this.index!.add(b.minX, b.minY, b.maxX, b.maxY);
      else this.index!.add(0, 0, 0, 0);
      if (s.rings.length) this.outlines.set(s.platform, builders[Number(s.tunnel)]!.add(s, ground));
      return s.rings.map((r) => preparePolygon(r));
    });
    this.index?.finish();
    const texture = slabs.length ? paving() : null;
    for (const [i, b] of builders.entries())
      if (b.positions.length) {
        const mesh = b.mesh(texture!);
        mesh.name = i ? 'tunnel platforms' : 'platforms';
        mesh.visible = !i;
        this.batches.push({ mesh, spans: b.spans, colors: new Float32Array(b.colors) });
        this.group.add(mesh);
      }
  }
  at(p: Vec2, layer?: number) {
    for (const i of this.index?.search(p.x, p.y, p.x, p.y) ?? []) {
      const s = this.slabs[i]!;
      if (layer !== undefined && s.layer !== layer) continue;
      if (this.contains[i]!.reduce((inside, test) => test(p) !== inside, false)) return s;
    }
  }
  lights(city: CompiledCity, stops: readonly TramStopPlacement[]) {
    return platformLights(city, stops).flatMap((p) => {
      const slab = this.at(p, p.layer);
      if (!p.island && !slab) return [];
      const top = slab ? platformLevel(slab, p) : p.layer * 5 + tramStopSize.islandM;
      return [{ ...p, z: this.ground(p.x, p.y) + top + 0.035, color: lampColors.platform }];
    });
  }
  select(pick: Pick | null) {
    const c = new Color(style.selection);
    for (const { mesh, spans, colors } of this.batches) {
      const attr = mesh.geometry.getAttribute('color');
      attr.array.set(colors);
      for (const span of spans)
        if (pick?.kind === 'platform' && span.index === pick.platform)
          for (let k = span.start; k < span.end; k += 3) attr.setXYZ(k / 3, c.r, c.g, c.b);
      attr.needsUpdate = true;
    }
  }
}
