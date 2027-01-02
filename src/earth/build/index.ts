import {
  BufferAttribute,
  BufferGeometry,
  MeshBasicMaterial,
  Vector3,
  type InstancedMesh,
} from 'three';
import { balconies } from '../../render3d/balconies';
import { buildingSeed } from '../../render/lighting';
import {
  buildContext,
  facadeKinds,
  type RoofSource,
  type SourceRange,
} from '../../render3d/context';
import { guessedRoofs } from '../../render3d/guessed-roofs';
import { finishes, roofRegion } from '../../render3d/roof-finish';
import { rooftopProps } from '../../render3d/rooftops';
import type { ContextAreaFeature, ContextFeature } from '../../schema/city';
import { smoothFacadeNormals } from '../../render3d/facade-normals';
import { themeExtras, townParts } from '../../render3d/themes/extras';
import type { BuildTile, TileMesh } from '../contract';
import { ruledBuildings } from '../rules/apply';
import type { StreetedTile } from '../tiles/openfreemap';
import { asDrawn, finishColour, hexOf, kindOf, roofColour, shadeOf, wallColour } from './colour';
import { trees } from './trees';
import { looksOf } from './type-looks';
import { drawWindows, gridOf, type Grid } from './windows';
import { Hashes, MeshWriter, facadeAttributes, gridAttributes } from './writer';

/** Short of `full`, what is thinner than this in two directions is left out, metres: the pipes on the
 * roofs, their caps, and the edging of low roofs. In a town of flat roofs they are three triangles in
 * five, and most are under a pixel wide beyond some 300 m. */
const THIN_M = 0.35;
/** The app draws small things on roofs and walls near the camera only; a tile has them all. */
const EVERYWHERE = Infinity;
const middle = { x: 0, y: 0 };
/** The generators ask for the scene's material; the page has its own. */
const unused = new MeshBasicMaterial();

const isBuilding = (f: ContextFeature): f is ContextAreaFeature =>
  f.kind === 'area' && f.class === 'building';

/** The buildings of a tile as the app draws them in its Model city style, on flat ground, and crowns
 * in its woods. The one place that hands the rules to the generator. */
export const buildTile: BuildTile = (tile, rules, { detail = 'town' } = {}) => {
  // At `light` the walls have plain windows, and the roofs nothing on them (materials.ts, windows.ts).
  const light = detail === 'light';
  // In the order of their refs, so that the order the tile came in says nothing.
  const buildings = ruledBuildings(
    tile.features
      .filter(isBuilding)
      .sort((a, b) => (a.ref! < b.ref! ? -1 : a.ref! > b.ref! ? 1 : 0)),
    rules,
    tile.roofShapeUnmapped,
  );
  const land = tile.features.filter((f) => f.class === 'landuse');
  const ids = buildings.map(({ ref }) => ref!);
  const place = new Map(ids.map((id, i) => [id, i]));
  const drawn = new Uint32Array(ids.length);
  const hashes = new Hashes(drawn);
  const meshes = {
    facades: new MeshWriter('facades', hashes, 0x40000000, facadeAttributes),
    walls: new MeshWriter('walls', hashes, 0x10000000, gridAttributes),
    roofs: new MeshWriter('roofs', hashes, 0x20000000),
    glass: new MeshWriter('glass', hashes, 0x30000000),
  };

  const region = roofRegion(tile.country?.toLowerCase(), tile.frame);
  const sun = tile.frame.lat < 0 ? -1 : 1;
  const context = buildContext(
    [...land, ...buildings],
    // Themed: a building that names a design theme in `architecture` is drawn as that theme.
    ...([undefined, false, undefined, undefined, false, region, true, false] as const),
    looksOf(rules),
  );
  /** By the generator's own seed, the building pieces that are drawn otherwise. */
  const others = new Map(
    (context.roofs as RoofSource[])
      .map((source) => [buildingSeed(source.piece), asDrawn(source)] as const)
      .filter(([own, { seed, stone }]) => stone || own !== seed),
  );
  /** Whose each stretch of a generator's mesh is. */
  const each = (ranges: readonly SourceRange[], write: (from: number, to: number) => void) => {
    for (const { ref, start, count } of ranges) {
      const owner = ref === undefined ? undefined : place.get(ref);
      if (owner === undefined) continue;
      for (const mesh of Object.values(meshes)) mesh.of(owner);
      write(start, start + count);
    }
  };
  const surfaces = (geometry: BufferGeometry, ranges: readonly SourceRange[]) => {
    if (ranges.length) each(ranges, surfaceWriter(geometry, meshes, light, others));
  };
  const props = (group: { children: unknown[] }, standing: boolean) => {
    for (const mesh of (group.children as InstancedMesh[]).filter(({ count }) => count))
      each(
        mesh.userData.sources as SourceRange[],
        instanceWriter(mesh, meshes.roofs, standing, detail === 'full' ? 0 : THIN_M),
      );
  };

  surfaces(context.detailedBuildings, context.sources.detailed);
  for (const source of light ? (context.roofs as RoofSource[]) : []) {
    const owner = place.get(source.outline.ref!)!;
    meshes.glass.of(owner);
    meshes.roofs.of(owner);
    drawWindows(source, meshes.glass, meshes.roofs);
  }
  const guessed = guessedRoofs(
    context.roofs,
    buildings,
    middle,
    EVERYWHERE,
    unused,
    region,
    sun,
    light ? 0 : EVERYWHERE,
  );
  for (const mesh of guessed.group.children as InstancedMesh[])
    surfaces(mesh.geometry, mesh.userData.sources as SourceRange[]);
  if (!light)
    props(
      rooftopProps(guessed.kept, () => 0, middle, EVERYWHERE, false, {
        ...{ region, sun, roofs: guessed.roofInfo, kitsM: EVERYWHERE },
      }).group,
      true,
    );
  if (detail === 'full')
    props(balconies(context.roofs, middle, EVERYWHERE, region, sun).group, false);
  // The balcony lines and the parts of building types (docs/building-types.md).
  if (!light) {
    const { streets = [] } = tile as StreetedTile;
    const how =
      detail === 'full'
        ? { detailM: EVERYWHERE, typesOnly: true }
        : { ...townParts, seenOnly: true };
    props(themeExtras(context.roofs, streets, middle, EVERYWHERE, { region, ...how }).group, false);
  }

  const areas = tile.features.filter((f): f is ContextAreaFeature => f.kind === 'area');
  const made: TileMesh[] = [
    ...Object.values(meshes).map((mesh) => mesh.mesh()),
    trees(tile.frame, areas, buildings, detail),
  ].filter((mesh) => mesh !== undefined);
  const transfer = [
    drawn,
    ...made.flatMap(({ positions, normals, colours, index, owner, attributes = {} }) => [
      ...[positions, normals, colours!, index, ...(owner ? [owner] : [])],
      ...Object.values(attributes).map(({ array }) => array),
    ]),
  ].map((array) => array.buffer as ArrayBuffer);
  return {
    ...{
      tile: tile.tile,
      frame: tile.frame,
      rules: rules.version,
      detail,
      meshes: made,
      ids,
      drawn,
    },
    bytes: transfer.reduce((sum, { byteLength }) => sum + byteLength, 0),
    transfer,
  };
};

type Meshes = Record<'facades' | 'walls' | 'roofs' | 'glass', MeshWriter>;

/** Writes the triangles of a mesh with the building material's attributes (context.ts
 * `windowInfo`): with those attributes, for the facades' shader (materials.ts), a building's curved
 * walls with smooth normals as the Model city's; or `plain`, each to the mesh and in the colour that
 * the shader would give it from far off. */
function surfaceWriter(
  geometry: BufferGeometry,
  meshes: Meshes,
  plain: boolean,
  others: ReadonlyMap<number, ReturnType<typeof asDrawn>>,
) {
  const array = (name: string) => geometry.getAttribute(name).array as Float32Array;
  const position = array('position'),
    normal = array('normal'),
    painted = array('color'),
    info = array('windowInfo'),
    seeds = array('windowSeed').slice(),
    facade = array('facade').slice(),
    style = array('uv');
  if (others.size)
    seeds.forEach((own, i) => {
      const other = others.get(own);
      if (!other) return;
      seeds[i] = other.seed;
      if (other.stone && kindOf(facade[i * 4]!).kind === facadeKinds.curtain)
        facade[i * 4]! += facadeKinds.stone - facadeKinds.curtain;
    });
  /** The windows of the wall that `colourAt` saw last. */
  let grid: Grid | undefined;
  const colourAt = (i: number): [MeshWriter, number] => {
    const pitch = info[i * 3 + 2]!,
      up = normal[i * 3 + 1]!,
      code = style[i * 2 + 1]!,
      x = facade[i * 4]!;
    const finish = pitch <= 0 && code < 0.5 ? Math.round(facade[i * 4 + 1]!) : 0;
    if (finish) {
      const glazed = finish === finishes.glass || finish === finishes.solar;
      return [glazed ? meshes.glass : meshes.roofs, finishColour(finish, facade[i * 4 + 2]!)];
    }
    // An elevator's shaft.
    if (pitch < 0) return [meshes.glass, 0x9fb1b8];
    const shade = shadeOf(seeds[i]!);
    if (up > 0.12 || (Math.floor(x + 0.01) >= 4 && pitch <= 0 && up > 0.025))
      return [meshes.roofs, roofColour(x, shade, up, painted[i * 3]! - painted[i * 3 + 2]!)];
    const look = style[i * 2]!,
      runL = facade[i * 4 + 3]!;
    const colour = wallColour(x, shade, look, code, !pitch && runL > 0);
    const wall = { heightM: facade[i * 4 + 1]!, pitchM: pitch, runL, colour };
    grid = gridOf(x, shade, [look, code], wall);
    // A wall of one colour needs no numbers: many a tile is of houses too low for a storey's windows.
    if (!grid) return [meshes.roofs, colour];
    const { glass, wide, street, based, sill, head, storeys, streetH, pitch: storeyM } = grid;
    if (!storeys && !streetH && (!based || wall.heightM <= storeyM)) return [meshes.roofs, street];
    const rgb = (hex: number) => [hex >> 16, (hex >> 8) & 255, hex & 255].map((c) => c / 255);
    meshes.walls.next.set(
      [...rgb(glass), wide, ...rgb(street), +based, sill, head, storeys / 255],
      2,
    );
    return [meshes.walls, colour];
  };
  return (from: number, to: number) => {
    const smooth = plain ? normal.subarray(from * 3, to * 3) : smoothed(position, normal, from, to);
    const { next } = meshes.facades;
    let was = -1,
      mesh = meshes.walls,
      colour = 0;
    for (let i = from; i < to; i += 3) {
      // Neighbouring triangles are mostly of one surface.
      if (was < 0 || !sameSurface(was, i))
        [mesh, colour] = plain
          ? colourAt(i)
          : // The shader has its own colours; it tiles a roof without a finish by how warm this is.
            [meshes.facades, hexOf(painted[i * 3]!, painted[i * 3 + 1]!, painted[i * 3 + 2]!)];
      was = i;
      for (let v = i; v < i + 3; v++) {
        if (!plain) {
          next.set(info.subarray(v * 3, v * 3 + 3));
          next[3] = seeds[v]!;
          next.set(facade.subarray(v * 4, v * 4 + 4), 4);
          next.set(style.subarray(v * 2, v * 2 + 2), 8);
        }
        const k = v * 3,
          n = k - from * 3;
        if (mesh === meshes.walls && grid) {
          mesh.next[0] = ((info[k]! - facade[v * 4 + 2]!) / facade[v * 4 + 3]!) * grid.bays;
          mesh.next[1] = (info[k + 1]! - grid.streetH) / grid.pitch;
        }
        mesh.corner(
          ...([position[k]!, position[k + 1]!, position[k + 2]!] as const),
          ...([smooth[n]!, smooth[n + 1]!, smooth[n + 2]!, colour] as const),
        );
      }
    }
  };
  function sameSurface(a: number, b: number) {
    for (let k = 0; k < 4; k++) if (facade[a * 4 + k] !== facade[b * 4 + k]) return false;
    return (
      normal[a * 3 + 1] === normal[b * 3 + 1] &&
      info[a * 3 + 2] === info[b * 3 + 2] &&
      seeds[a] === seeds[b] &&
      style[a * 2] === style[b * 2] &&
      style[a * 2 + 1] === style[b * 2 + 1]
    );
  }
}

/** The normals of the vertices `from` to `to`, one building's, smooth round its curves; of a
 * building alone, so that a neighbour changes nothing in it. */
function smoothed(position: Float32Array, normal: Float32Array, from: number, to: number) {
  const part = new BufferGeometry()
    .setAttribute('position', new BufferAttribute(position.subarray(from * 3, to * 3), 3))
    .setAttribute('normal', new BufferAttribute(normal.subarray(from * 3, to * 3), 3));
  smoothFacadeNormals(part);
  return part.getAttribute('smoothNormal').array;
}

/** Writes the copies of an instanced mesh out, each in its own colour. `standing`: they stand on
 * something, so what faces down is left out. Those that are thinner than `thinM` in two directions
 * are not drawn. */
function instanceWriter(copies: InstancedMesh, mesh: MeshWriter, standing: boolean, thinM: number) {
  copies.geometry.computeBoundingBox();
  const size = copies.geometry.boundingBox!.getSize(new Vector3()).toArray();
  const position = copies.geometry.getAttribute('position').array,
    normal = copies.geometry.getAttribute('normal').array;
  const index: number[] = [];
  const given = copies.geometry.index!.array;
  for (let i = 0; i < given.length; i += 3)
    if (!standing || normal[given[i]! * 3 + 1]! > -0.99) index.push(...given.slice(i, i + 3));
  // The corners that are left, numbered anew.
  const kept = [...new Set(index)];
  const triangles = index.map((v) => kept.indexOf(v));
  const at = new Float32Array(kept.length * 3),
    facing = new Float32Array(kept.length * 3);
  const matrices = copies.instanceMatrix.array as Float32Array,
    colours = copies.instanceColor!.array;
  return (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const m = matrices.subarray(i * 16, i * 16 + 16);
      const thin = size.filter((s, k) => s * Math.hypot(...m.subarray(k * 4, k * 4 + 3)) < thinM);
      if (thin.length > 1) continue;
      // A normal goes by the inverse transpose: each axis over the square of its length.
      const over = [0, 4, 8].map((k) => 1 / (m[k]! ** 2 + m[k + 1]! ** 2 + m[k + 2]! ** 2));
      kept.forEach((v, k) => {
        const [x, y, z] = [position[v * 3]!, position[v * 3 + 1]!, position[v * 3 + 2]!];
        const [a, b, c] = [
          normal[v * 3]! * over[0]!,
          normal[v * 3 + 1]! * over[1]!,
          normal[v * 3 + 2]! * over[2]!,
        ];
        let square = 0;
        for (let j = 0; j < 3; j++) {
          at[k * 3 + j] = m[j]! * x + m[4 + j]! * y + m[8 + j]! * z + m[12 + j]!;
          const n = m[j]! * a + m[4 + j]! * b + m[8 + j]! * c;
          facing[k * 3 + j] = n;
          square += n * n;
        }
        const length = Math.sqrt(square);
        for (let j = 0; j < 3; j++) facing[k * 3 + j]! /= length;
      });
      const colour = hexOf(colours[i * 3]!, colours[i * 3 + 1]!, colours[i * 3 + 2]!);
      mesh.solid(at, facing, triangles, colour, m);
    }
  };
}
