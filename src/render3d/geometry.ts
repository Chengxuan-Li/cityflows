import { withAllotmentAreas } from '../render/allotments';
import Flatbush from 'flatbush';
import { focusSource, inFocus, nodesNear, roadsNear, type Focus } from '../render/focus';
import { BufferGeometry, Color, Float32BufferAttribute, ShapeUtils, Vector2 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  computeVertexNormalsSteps,
  Floats,
  mergeVerticesSteps,
  type Sink,
  valuesOf,
} from './buffers';
import { areaD, differenceD, FillRule, unionD } from 'clipper2-ts';
import { pointInPolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import { drawnRings, nodeSurface } from '../render/layers/nodes';
import type { CompiledCity, CRoad } from '../network';
import { crossingStripes } from '../render/layers/roads';
import { signalLayout } from './signals';
import { mapPalettes, placeColors, type MapPalette } from '../render/style';
import type { CityGeometry } from '../render/types';
import {
  cityHeights,
  cityHeightsSteps,
  heightAt,
  raisedRoad,
  roadStation,
  roadSurfaceAt,
  type RoadHeight,
} from './heights';
import { buildMarkingsSteps, goreTriangles, triangleHeight } from './markings';
import { paintedGores } from '../render/marking-geometry';
import { buildContextSteps } from './context';
import { asMapped } from './mapped-source';
import { finish } from './steps';
import { roofRegion } from './roof-finish';
import { liftCanopiesSteps } from './footbridges';
import { drape, drapeSteps, indexTerrain, indexTerrainSteps, terrainAreas } from './terrain';
import { paintedCity } from '../render/road-paint';
import { airsideAreas } from '../render/airside-geometry';
import { style } from '../render/style';

type Vertex = [number, number, number];
const vertex = (p: Vec2, z: number): Vertex => [p.x, z, p.y];
const mix = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

function polygon(target: Sink, ring: Vec2[], z: (p: Vec2) => number) {
  const points = ring.map((p) => new Vector2(p.x, p.y));
  for (const triangle of ShapeUtils.triangulateShape(points, [])) {
    // x-east/z-south, y-up: reverse earcut's winding to face the sky.
    for (const i of [triangle[2]!, triangle[1]!, triangle[0]!])
      target.push(...vertex(ring[i]!, z(ring[i]!)));
  }
}

/** Rings with holes (`drawnRings`) as triangles; a single ring stays whole. */
function triangulateRings(rings: Vec2[][]): Vec2[][] {
  if (rings.length <= 1) return rings;
  const outers = rings.filter((ring) => areaD(ring) > 0);
  const holes = rings.filter((ring) => areaD(ring) < 0);
  return outers.flatMap((outer) => {
    const inner = holes.filter((hole) => pointInPolygon(hole[0]!, [...outer, outer[0]!]));
    const points = [outer, ...inner].flat();
    return ShapeUtils.triangulateShape(
      outer.map((p) => new Vector2(p.x, p.y)),
      inner.map((hole) => hole.map((p) => new Vector2(p.x, p.y))),
    ).map((t) => t.map((i) => points[i]!));
  });
}

function quad(target: Sink, a: Vertex, b: Vertex, c: Vertex, d: Vertex) {
  target.push(...a, ...b, ...c, ...a, ...c, ...d);
}

export function buffer(positions: number[] | Floats, smooth = false) {
  return finish(bufferSteps(positions, smooth));
}

/** `buffer` a share at a time (TASK-523, Phase E: a whole focus's road surfaces without terrain,
 * 60 ms in one step). */
function* bufferSteps(positions: number[] | Floats, smooth = false) {
  let geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(valuesOf(positions), 3));
  if (smooth) geometry = yield* mergeVerticesSteps(geometry);
  yield* computeVertexNormalsSteps(geometry);
  return geometry;
}

/** Surface strips keep both edges at exactly the same station. Subdivision on ramps
 * avoids triangulating a long bridge into a single flat chord across its eased profile. */
function roadSurface(
  surfaces: Sink,
  slabs: Sink,
  road: CRoad,
  height: RoadHeight,
  wet?: (p: Vec2) => boolean,
) {
  const count = road.surface.length / 2;
  const ramp = height.fromM !== height.deckM || height.toM !== height.deckM || !!height.lift;
  for (let i = 1; i < count; i++) {
    const s0 = road.stations[i - 1]! - road.stations[0]!;
    const s1 = road.stations[i]! - road.stations[0]!;
    const steps = ramp ? Math.max(1, Math.ceil((s1 - s0) / 0.5)) : 1;
    const left0 = road.surface[i - 1]!,
      left1 = road.surface[i]!;
    const right0 = road.surface[2 * count - i]!,
      right1 = road.surface[2 * count - i - 1]!;
    for (let j = 0; j < steps; j++) {
      const t0 = j / steps,
        t1 = (j + 1) / steps;
      const z0 = heightAt(height, s0 + (s1 - s0) * t0);
      const z1 = heightAt(height, s0 + (s1 - s0) * t1);
      const a = mix(left0, left1, t0),
        b = mix(left0, left1, t1);
      const c = mix(right0, right1, t1),
        d = mix(right0, right1, t0);
      // Earcut triangulates the actual compiled surface, with known station heights.
      const zs = new Map([
        [a, z0 + (height.crossfall?.(s0 + (s1 - s0) * t0, a) ?? 0)],
        [b, z1 + (height.crossfall?.(s0 + (s1 - s0) * t1, b) ?? 0)],
        [c, z1 + (height.crossfall?.(s0 + (s1 - s0) * t1, c) ?? 0)],
        [d, z0 + (height.crossfall?.(s0 + (s1 - s0) * t0, d) ?? 0)],
      ]);
      polygon(surfaces, [a, b, c, d], (p) => zs.get(p)!);
      // A bridge on terrain is over the ground under it, not the line it spans.
      // Owner 2026-12-19: so is a deck at the bank's level over the lowered water.
      if (
        height.spans ||
        z0 - (height.ground?.(s0 + (s1 - s0) * t0) ?? 0) > 0 ||
        z1 - (height.ground?.(s0 + (s1 - s0) * t1) ?? 0) > 0 ||
        (road.grade >= 1 && !!wet?.(mix(mix(a, c, 0.5), mix(b, d, 0.5), 0.5)))
      ) {
        quad(slabs, vertex(a, z0), vertex(b, z1), vertex(b, z1 - 0.8), vertex(a, z0 - 0.8));
        quad(slabs, vertex(c, z1), vertex(d, z0), vertex(d, z0 - 0.8), vertex(c, z1 - 0.8));
        quad(
          slabs,
          vertex(a, z0 - 0.8),
          vertex(b, z1 - 0.8),
          vertex(c, z1 - 0.8),
          vertex(d, z0 - 0.8),
        );
      }
    }
  }
  if (raisedRoad(height))
    for (const end of [0, count - 1]) {
      const z = heightAt(height, end === 0 ? 0 : height.lengthM);
      if (z - (height.ground?.(end === 0 ? 0 : height.lengthM) ?? 0) <= 0) continue;
      const a = road.surface[end]!,
        b = road.surface[road.surface.length - end - 1]!;
      quad(slabs, vertex(a, z), vertex(b, z), vertex(b, z - 0.8), vertex(a, z - 0.8));
    }
}

export function buildGeometry(...args: Parameters<typeof buildGeometrySteps>) {
  return finish(buildGeometrySteps(...args));
}

/** `buildGeometry` a few roads, junctions or features at a time (steps.ts): a place built round
 * the camera builds its next focus this way while the last one draws (TASK-523). */
export function* buildGeometrySteps(
  city: CompiledCity,
  source: CityGeometry,
  omitContextGround = false,
  palette: MapPalette = mapPalettes.light,
  focus?: Focus,
  built?: ReturnType<typeof cityHeights>,
  /** TASK-523 (tiles): a tile's build (`focus.own`) makes its streets, paint, buildings and piers
   * alone; the place tints, airside and signals, the whole place's, are made once. */
  tile = false,
) {
  city = paintedCity(city);
  let done = 0,
    seen = 0;
  const heights = built ?? (yield* cityHeightsSteps(city, source));
  const whole = source;
  source = focusSource(source, focus);
  // TASK-523: typed arrays, outside the JS heap (`Floats`).
  const surfaces = new Floats(),
    slabs = new Floats(),
    crossings = new Floats();
  const landSurfaces = new Floats(),
    landCrossings = new Floats();
  const flatAreas: Vec2[][] = [];
  const piers: { x: number; y: number; height: number; base: number }[] = [];
  for (const road of roadsNear(city, focus)) {
    // TASK-523: on a large place most lie outside the focus; looking them over takes time too.
    if (++seen % 1024 === 0) yield 'roads';
    if (!inFocus(focus, road.surface)) continue;
    // TASK-523 (Phase E): a few at a time, as the whole focus is built while the view draws.
    if (++done % 2 === 0) yield 'roads';
    const height = heights.roads[road.idx]!;
    const surfaceTarget = height.crossfall ? landSurfaces : surfaces;
    const crossingTarget = height.crossfall ? landCrossings : crossings;
    if (
      height.crossfall &&
      height.fromM === 0 &&
      height.toM === 0 &&
      height.deckM === 0 &&
      !height.lift
    )
      flatAreas.push(road.surface);
    else
      roadSurface(
        surfaceTarget,
        slabs,
        road,
        height,
        (p) => heights.waterAt(p.x, p.y) !== undefined,
      );
    const z = (p: Vec2) => roadSurfaceAt(road, height, p) + 0.02;
    for (const atEnd of [false, true])
      for (const stripe of crossingStripes(city, road, atEnd, source))
        polygon(crossingTarget, stripe, z);
    if (raisedRoad(height)) {
      // Midpoint between the two compiled surface edges, including carriageway shifts.
      const left = road.surface.slice(0, road.surface.length / 2);
      const right = road.surface.slice(road.surface.length / 2).reverse();
      let i = 1;
      for (let s = 15; s < height.lengthM; s += 30) {
        const top = heightAt(height, s) - 0.8;
        if (top <= 0) continue;
        const station = s + road.stations[0]!;
        while (i < road.stations.length - 1 && road.stations[i]! < station) i++;
        const t = (station - road.stations[i - 1]!) / (road.stations[i]! - road.stations[i - 1]!);
        const a = mix(left[i - 1]!, left[i]!, t),
          b = mix(right[i - 1]!, right[i]!, t);
        const x = (a.x + b.x) / 2,
          y = (a.y + b.y) / 2;
        // Into the water where it stands in it (owner 2026-12-19), whatever the look.
        if (top <= heights.terrain.groundAt(x, y)) continue;
        const base = heights.foundationAt(x, y);
        piers.push({ x, y, height: top - base, base });
      }
    }
  }
  const followsGround = (node: number) =>
    !!source.terrain && source.nodes[city.nodes[node]!.id]!.layer === 0;
  for (const node of nodesNear(city, focus)) {
    if (++seen % 1024 === 0) yield 'nodes';
    if (!inFocus(focus, [node.pos])) continue;
    if (++done % 16 === 0) yield 'nodes';
    const z = heights.nodes[node.idx]!;
    const ground = heights.terrain.groundAt(node.pos.x, node.pos.y);
    // TASK-347: a node drawn as road draws its strip, a junction group its one surface at its
    // first member, at its members' heights (inverse-distance weighted) or on the ground; a group
    // whose members do not all follow the ground or all stand free draws each member's own.
    const members = node.group === undefined ? [node.idx] : city.groups![node.group]!.nodes;
    const mixed = members.some((m) => followsGround(m) !== followsGround(node.idx));
    const rings = mixed ? [nodeSurface(city, node)] : drawnRings(city, node);
    const height = (p: Vec2) => {
      if (members.length === 1 || mixed) return z;
      let weight = 0,
        total = 0;
      for (const m of members) {
        const w =
          1 /
          Math.max(1e-6, Math.hypot(p.x - city.nodes[m]!.pos.x, p.y - city.nodes[m]!.pos.y) ** 2);
        weight += w;
        total += w * heights.nodes[m]!;
      }
      return total / weight;
    };
    for (const piece of triangulateRings(rings.filter((ring) => ring.length >= 3)))
      if (followsGround(node.idx)) flatAreas.push(piece);
      else polygon(surfaces, piece, height);
    for (const gore of paintedGores(city, node))
      for (const triangle of goreTriangles(city, heights, gore))
        polygon(surfaces, triangle.points, (p) => triangleHeight(triangle, p));
    if (z - ground > 0)
      for (const ring of rings)
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]!,
            b = ring[(i + 1) % ring.length]!;
          const [za, zb] = [height(a), height(b)];
          quad(slabs, vertex(a, za), vertex(b, zb), vertex(b, zb - 0.8), vertex(a, za - 0.8));
        }
  }
  const placeGeometry = tile
    ? new BufferGeometry()
    : yield* buildPlacesSteps(city, source, heights, palette);
  yield 'places-end';
  const { heads, supports } = tile ? { heads: [], supports: [] } : signalLayout(city, heights);
  yield 'signals';
  if (source.terrain)
    for (const part of [...heads, ...supports]) {
      const road = city.roads['road' in part ? part.road : city.lanes[part.lane]!.road]!;
      part.height += heights.roads[road.idx]!.crossfall?.(roadStation(road, part), part) ?? 0;
    }
  const terrainBuffer = (
    flat: Floats,
    land: Floats,
    smooth = false,
    areas?: Vec2[][],
    areaOffset = 0,
  ) => {
    if (!source.terrain) return buffer(flat, smooth);
    const a = buffer(flat),
      b = drape(buffer(land), heights.terrain, 0, true);
    const parts = [a, b];
    if (areas) parts.push(terrainAreas(areas, heights.terrain).translate(0, areaOffset, 0));
    const result = mergeGeometries(parts)!;
    a.dispose();
    b.dispose();
    parts[2]?.dispose();
    return indexTerrain(result);
  };
  // TASK-523 (Phase E): `terrainBuffer` a part a step, for the road surfaces of a whole focus.
  function* terrainBufferSteps(
    flat: Floats,
    land: Floats,
    smooth: boolean,
    areas: Vec2[][],
  ): Generator<string | undefined, BufferGeometry, unknown> {
    if (!source.terrain) return yield* bufferSteps(flat, smooth);
    const a = buffer(flat);
    yield 'surfaces flat';
    const landGeometry = buffer(land);
    yield 'surfaces land';
    const b = yield* drapeSteps(landGeometry, heights.terrain, 0, true);
    yield 'surfaces drape';
    const c = terrainAreas(areas, heights.terrain);
    yield 'surfaces areas';
    const result = mergeGeometries([a, b, c])!;
    a.dispose();
    b.dispose();
    c.dispose();
    yield 'surfaces merge';
    return yield* indexTerrainSteps(result);
  }
  const context = yield* buildMapContextSteps(
    city,
    source,
    heights,
    omitContextGround,
    palette,
    whole,
    focus?.own && ((points) => inFocus(focus, points)),
  );
  yield 'context-end';
  const surfaceGeometry = yield* terrainBufferSteps(surfaces, landSurfaces, true, flatAreas);
  yield 'surfaces normals';
  const positions = surfaceGeometry.getAttribute('position');
  const uv = new Float32BufferAttribute(new Float32Array(positions.count * 2), 2);
  for (let i = 0; i < positions.count; i++)
    uv.setXY(i, positions.getX(i) / 2.56, positions.getZ(i) / 2.56);
  surfaceGeometry.setAttribute('uv', uv);
  yield 'surfaces uv';
  // In the order the object these went into made them (the geometries' ids).
  // TASK-523 (Phase E): its normals in shares (a whole focus's slabs: 90 ms in one step).
  const slabGeometry = yield* bufferSteps(slabs);
  yield 'slabs';
  const markings = yield* buildMarkingsSteps(
    city,
    tile ? { ...source, airport: undefined } : asMapped(source),
    heights,
    focus,
  );
  yield 'markings-end';
  const crossingGeometry = terrainBuffer(crossings, landCrossings);
  const airside = source.airport && !tile ? buildAirside(source, heights) : undefined;
  return {
    context,
    surfaces: surfaceGeometry,
    slabs: slabGeometry,
    markings,
    crossings: crossingGeometry,
    places: placeGeometry,
    airside,
    piers,
    heads,
    supports,
    heights,
  };
}

type Heights = ReturnType<typeof cityHeights>;

/** Place tints. With `buildMapContext`, all the 3D geometry the map palette colours (TASK-166):
 * an appearance change rebuilds just these two (TASK-176). */
export function buildPlaces(...args: Parameters<typeof buildPlacesSteps>) {
  return finish(buildPlacesSteps(...args));
}

const cleanAreas = new WeakMap<
  CityGeometry['places'],
  { kind: CompiledCity['places'][number]['kind']; triangles: number[] }[]
>();

/** TASK-523: a large import's place outlines, drawable. Several places (homes, work, shops) share
 * one land-use outline, which draws once with the first one's tint; street blocks traced round
 * dead ends and unjoined crossings touch or cross themselves, which earcut filled with fans
 * outside the block, so each is cleaned (Clipper's union); and a block round a street network
 * it does not join covers that network's blocks, so each loses the smaller ones it overlaps.
 * Flat triangles (x, y pairs, sky side up as `polygon`'s), cached per city. */
/** TASK-523: drops `source`'s cached place areas (the 3D view in 2D; a refocus makes them again). */
export function forgetPlaceAreas(source: CityGeometry): void {
  cleanAreas.delete(source.places);
}

function* cleanPlaceAreas(city: CompiledCity, source: CityGeometry) {
  let areas = cleanAreas.get(source.places);
  if (!areas) cleanAreas.set(source.places, (areas = yield* placeAreas(city, source)));
  return areas;
}

function* placeAreas(city: CompiledCity, source: CityGeometry) {
  const outlines = new Map<
    string,
    { ring: Vec2[]; kind: CompiledCity['places'][number]['kind'] }
  >();
  for (const place of city.places) {
    const { shape, station } = source.places[place.id]!;
    if (station?.platforms.length) continue;
    const ring =
      shape.kind === 'polygon'
        ? shape.ring
        : Array.from({ length: 24 }, (_, i) => ({
            x: shape.pos.x + 6 * Math.cos((i * Math.PI) / 12),
            y: shape.pos.y + 6 * Math.sin((i * Math.PI) / 12),
          }));
    const mid = ring[ring.length >> 1]!;
    let sx = 0,
      sy = 0;
    for (const p of ring) [sx, sy] = [sx + p.x, sy + p.y];
    const key = `${ring.length} ${ring[0]!.x},${ring[0]!.y} ${mid.x},${mid.y} ${sx},${sy}`;
    if (!outlines.has(key)) outlines.set(key, { ring, kind: place.kind });
  }
  yield;
  return yield* drawableAreasSteps([...outlines.values()]);
}

/** Outlines as flat triangles (x, y pairs) that neither cross themselves nor overlap: each loses
 * the smaller ones it overlaps (`cleanPlaceAreas`). */
export function drawableAreas<K>(outlines: readonly { ring: Vec2[]; kind: K }[]) {
  return finish(drawableAreasSteps(outlines));
}

/** `drawableAreas` a few outlines at a time (steps.ts), the smaller outlines under each found
 * through an index of their boxes, in the same order (TASK-523). */
function* drawableAreasSteps<K>(outlines: readonly { ring: Vec2[]; kind: K }[]) {
  const items = outlines
    .map((item) => {
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const { x, y } of item.ring) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
      return { ...item, area: Math.abs(areaD(item.ring)), box: { minX, minY, maxX, maxY } };
    })
    .sort((a, b) => a.area - b.area);
  yield;
  const index = new Flatbush(Math.max(1, items.length));
  for (const { box } of items) index.add(box.minX, box.minY, box.maxX, box.maxY);
  if (!items.length) index.add(0, 0, 0, 0);
  index.finish();
  const result: { kind: K; triangles: number[] }[] = [];
  for (const [at, item] of items.entries()) {
    if (at % 32 === 31) yield;
    const { box } = item;
    const under = index
      .search(box.minX, box.minY, box.maxX, box.maxY)
      .filter((i) => i < at)
      .sort((a, b) => a - b)
      .map((i) => items[i]!)
      .filter(
        (other) =>
          other.box.minX < box.maxX &&
          other.box.maxX > box.minX &&
          other.box.minY < box.maxY &&
          other.box.maxY > box.minY,
      );
    const pieces = under.length
      ? differenceD(
          [item.ring],
          under.map((other) => other.ring),
          FillRule.NonZero,
        )
      : unionD([item.ring], FillRule.NonZero);
    const flat: number[] = [];
    // A single ring stays whole (`triangulateRings`).
    for (const ring of triangulateRings(pieces)) polygon(flat, ring, () => 0);
    const triangles: number[] = [];
    for (let i = 0; i < flat.length; i += 3) triangles.push(flat[i]!, flat[i + 2]!);
    result.push({ kind: item.kind, triangles });
  }
  return result;
}

function* buildPlacesSteps(
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
  palette: MapPalette,
) {
  let done = 0;
  const places = new Floats(),
    colors = new Floats();
  const tint = (kind: CompiledCity['places'][number]['kind'], start: number) => {
    // Vertex colours are linear (TASK-166: sRGB bytes read as linear washed the dark tints out).
    const { r, g, b } = new Color(placeColors(kind, palette.placeBase).fill);
    for (let i = start; i < places.length; i += 3) colors.push(r, g, b);
  };
  const clean = city.detail ? yield* cleanPlaceAreas(city, source) : undefined;
  yield 'clean';
  for (const [n, area] of (clean ?? []).entries()) {
    if (n % 512 === 511) yield 'clean-tints';
    const start = places.length;
    for (let i = 0; i < area.triangles.length; i += 2)
      places.push(area.triangles[i]!, -0.02, area.triangles[i + 1]!);
    tint(area.kind, start);
  }
  yield 'clean-tints';
  for (const place of clean ? [] : city.places) {
    if (++done % 32 === 0) yield 'places-loop';
    if (source.places[place.id]!.station?.platforms.length) continue;
    const shape = source.places[place.id]!.shape;
    const ring =
      shape.kind === 'polygon'
        ? shape.ring
        : Array.from({ length: 24 }, (_, i) => ({
            x: shape.pos.x + 6 * Math.cos((i * Math.PI) / 12),
            y: shape.pos.y + 6 * Math.sin((i * Math.PI) / 12),
          }));
    const start = places.length;
    polygon(places, ring, () => -0.02);
    tint(place.kind, start);
  }
  const geometry = buffer(places);
  geometry.setAttribute('color', new Float32BufferAttribute(colors.array(), 3));
  return source.terrain
    ? indexTerrain(drape(geometry, heights.terrain, -0.02, false, true))
    : geometry;
}

/** TASK-295: the airside's paving (`airsideAreas`) over the place tints, under the roads: a
 * geometry for each kind that has any, drawn as a mesh of its own (each on its own ground tier,
 * ground-depth.ts). */
export function buildAirside(source: CityGeometry, heights: Heights) {
  // Overlapping kinds a few millimetres apart, so a runway never fights its taxiways for depth.
  const lift = { apron: -0.016, taxiway: -0.013, runway: -0.01 };
  const areas = airsideAreas(source.airport!);
  const parts = (['apron', 'taxiway', 'runway'] as const).map((kind) => {
    const positions: number[] = [];
    for (const area of areas) {
      if (area.kind !== kind) continue;
      const vectors = area.rings.map((ring) => ring.map((p) => new Vector2(p.x, p.y)));
      const points = area.rings.flat();
      for (const triangle of ShapeUtils.triangulateShape(vectors[0]!, vectors.slice(1)))
        for (const i of [triangle[2]!, triangle[1]!, triangle[0]!])
          positions.push(...vertex(points[i]!, lift[kind]));
    }
    const geometry = buffer(positions);
    const { r, g, b } = new Color(style.airside[kind]);
    const colors = new Float32Array(positions.length);
    for (let i = 0; i < colors.length; i += 3) {
      colors[i] = r;
      colors[i + 1] = g;
      colors[i + 2] = b;
    }
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    return {
      kind,
      geometry: source.terrain
        ? indexTerrain(drape(geometry, heights.terrain, lift[kind], false, true))
        : geometry,
    };
  });
  for (const part of parts)
    if (!part.geometry.getAttribute('position').count) part.geometry.dispose();
  return parts.filter((part) => part.geometry.getAttribute('position').count);
}

/** Buildings and the context ground (land use, water, green), in the map palette. */
export function buildMapContext(...args: Parameters<typeof buildMapContextSteps>) {
  return finish(buildMapContextSteps(...args));
}

function* buildMapContextSteps(
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
  omitContextGround: boolean,
  palette: MapPalette,
  /** TASK-523: the place's whole source, round the camera: the footbridge model (canopies) is
   * made and cached on it, not on each focus's. */
  whole = source,
  owns?: (points: readonly Vec2[]) => boolean,
) {
  // A stage is named by its first label (scene.ts `stagedSteps`): this one, before the work.
  yield 'canopies';
  const lifted = yield* liftCanopiesSteps(city, whole, heights, source.context?.features ?? []);
  const features = withAllotmentAreas(
    lifted.filter((f) => !city.rail || (f.class !== 'rail' && f.class !== 'tram')),
    source,
  );
  const context = yield* buildContextSteps(
    features,
    heights.terrain,
    !omitContextGround,
    palette,
    city.walk,
    !!source.airport,
    roofRegion(source.country, source.geo?.origin),
    source.context?.themes === 'tagged',
    true,
    owns,
  );
  if (source.terrain) context.ground = indexTerrain(context.ground);
  return context;
}
