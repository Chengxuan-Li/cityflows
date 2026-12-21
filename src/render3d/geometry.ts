import { withAllotmentAreas } from '../render/allotments';
import { BufferGeometry, Color, Float32BufferAttribute, ShapeUtils, Vector2 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { computeVertexNormals, Floats, mergeVertices, type Sink, valuesOf } from './buffers';
import { areaD } from 'clipper2-ts';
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
  heightAt,
  raisedRoad,
  roadStation,
  roadSurfaceAt,
  type RoadHeight,
} from './heights';
import { buildMarkings, goreTriangles, triangleHeight } from './markings';
import { paintedGores } from '../render/marking-geometry';
import { buildContext } from './context';
import { asMapped } from './mapped-source';
import { roofRegion } from './roof-finish';
import { liftCanopies } from './footbridges';
import { drape, drapeSteps, indexTerrain, terrainAreas } from './terrain';
import { finish } from './steps';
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
  let geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(valuesOf(positions), 3));
  if (smooth) geometry = mergeVertices(geometry);
  computeVertexNormals(geometry);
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

export function buildGeometry(...args: Parameters<typeof buildGeometryParts>) {
  const parts = buildGeometryParts(...args);
  for (;;) {
    const next = parts.next();
    if (next.done) return next.value;
  }
}

/** TASK-529: `buildGeometry`, yielding every 30 roads and junctions and between its layers
 * (`Scene3D.buildCity`). */
export function* buildGeometryParts(
  city: CompiledCity,
  source: CityGeometry,
  omitContextGround = false,
  palette: MapPalette = mapPalettes.light,
) {
  city = paintedCity(city);
  const heights = cityHeights(city, source);
  yield;
  // TASK-523: typed arrays, outside the JS heap (`Floats`).
  const surfaces = new Floats(),
    slabs = new Floats(),
    crossings = new Floats();
  const landSurfaces = new Floats(),
    landCrossings = new Floats();
  const flatAreas: Vec2[][] = [];
  const piers: { x: number; y: number; height: number; base: number }[] = [];
  for (const road of city.roads) {
    if (road.idx % 30 === 29) yield;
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
  for (const node of city.nodes) {
    if (node.idx % 30 === 29) yield;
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
  yield;
  const placeGeometry = yield* buildPlacesSteps(city, source, heights, palette);
  const { heads, supports } = signalLayout(city, heights);
  if (source.terrain)
    for (const part of [...heads, ...supports]) {
      const road = city.roads['road' in part ? part.road : city.lanes[part.lane]!.road]!;
      part.height += heights.roads[road.idx]!.crossfall?.(roadStation(road, part), part) ?? 0;
    }
  // TASK-588: draped a few triangles a step.
  const terrainBuffer = function* (
    flat: Floats,
    land: Floats,
    smooth = false,
    areas?: Vec2[][],
    areaOffset = 0,
  ) {
    if (!source.terrain) return buffer(flat, smooth);
    const a = buffer(flat),
      b = yield* drapeSteps(buffer(land), heights.terrain, 0, true);
    const parts = [a, b];
    if (areas) parts.push(terrainAreas(areas, heights.terrain).translate(0, areaOffset, 0));
    const result = mergeGeometries(parts)!;
    a.dispose();
    b.dispose();
    parts[2]?.dispose();
    return indexTerrain(result);
  };
  yield;
  const context = buildMapContext(city, source, heights, omitContextGround, palette);
  yield;
  const surfaceGeometry = yield* terrainBuffer(surfaces, landSurfaces, true, flatAreas);
  const positions = surfaceGeometry.getAttribute('position');
  const uv = new Float32BufferAttribute(new Float32Array(positions.count * 2), 2);
  for (let i = 0; i < positions.count; i++)
    uv.setXY(i, positions.getX(i) / 2.56, positions.getZ(i) / 2.56);
  surfaceGeometry.setAttribute('uv', uv);
  yield;
  const markings = buildMarkings(city, asMapped(source), heights);
  yield;
  const crossingGeometry = yield* terrainBuffer(crossings, landCrossings);
  return {
    context,
    surfaces: surfaceGeometry,
    slabs: buffer(slabs),
    markings,
    crossings: crossingGeometry,
    places: placeGeometry,
    airside: source.airport ? buildAirside(source, heights) : undefined,
    piers,
    heads,
    supports,
    heights,
  };
}

type Heights = ReturnType<typeof cityHeights>;

/** Place tints. With `buildMapContext`, all the 3D geometry the map palette colours (TASK-166):
 * an appearance change rebuilds just these two (TASK-176). */
export function buildPlaces(
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
  palette: MapPalette,
) {
  return finish(buildPlacesSteps(city, source, heights, palette));
}

/** TASK-588: `buildPlaces`, its tints draped a few triangles a step (`buildGeometryParts`). */
function* buildPlacesSteps(
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
  palette: MapPalette,
) {
  const places = new Floats(),
    colors = new Floats();
  for (const place of city.places) {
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
    // Vertex colours are linear (TASK-166: sRGB bytes read as linear washed the dark tints out).
    const { r, g, b } = new Color(placeColors(place.kind, palette.placeBase).fill);
    for (let i = start; i < places.length; i += 3) colors.push(r, g, b);
  }
  const geometry = buffer(places);
  geometry.setAttribute('color', new Float32BufferAttribute(colors.array(), 3));
  return source.terrain
    ? indexTerrain(yield* drapeSteps(geometry, heights.terrain, -0.02, false, true))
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
export function buildMapContext(
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
  omitContextGround: boolean,
  palette: MapPalette,
) {
  const context = buildContext(
    withAllotmentAreas(
      liftCanopies(city, source, heights, source.context?.features ?? []).filter(
        (f) => !city.rail || (f.class !== 'rail' && f.class !== 'tram'),
      ),
      source,
    ),
    heights.terrain,
    !omitContextGround,
    palette,
    city.walk,
    !!source.airport,
    roofRegion(source.country, source.geo?.origin),
    source.context?.themes === 'tagged',
  );
  if (source.terrain) context.ground = indexTerrain(context.ground);
  return context;
}
