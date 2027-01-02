/** What the app puts on the roofs of its drawn city, for a tile of the plain town: the roofs it guesses
 * where the map has none, what stands on roofs (chimneys, dormers, solar panels) and the edges and the
 * plant of flat ones. By the app's own rules and seeds, so that a roof is the same as the full piece comes
 * over it. No DOM: it runs in a worker (plain.ts). */
import { Material, type Group, type InstancedMesh, type Mesh } from 'three';
import type { Vec2 } from '../../geo/vec2';
import { withoutStructureOutlines } from '../../render/structures';
import type { RoofSource, SourceRange } from '../../render3d/context';
import { buildingBase } from '../../render3d/footing';
import { smoothFacadeNormals } from '../../render3d/facade-normals';
import { guessedRoofs } from '../../render3d/guessed-roofs';
import type { RoofRegion } from '../../render3d/roof-finish';
import { rooftopProps } from '../../render3d/rooftops';
import type { Terrain } from '../../render3d/terrain';
import { themeExtras, townParts } from '../../render3d/themes/extras';
import { worksBuildings } from '../../render3d/water-barriers';
import type { ContextFeature } from '../../schema/city';
import { arraysOf, buffersIn, type Arrays } from './arrays';

/** Whose the corners of a mesh are: for each stretch its first corner, how many, and the middle of the
 * building. */
export type Stretches = Float64Array;

/** What stands on the roofs of one block of the tile. */
export interface RoofBlock {
  arrays: Arrays;
  stretches: Stretches;
}
/** Which of the app's styles puts them there: those that guess roofs, on the roofs that stay flat, or the
 * one that leaves all roofs as they are mapped. */
export type PropKit = 'guessed' | 'mapped';
/** Boxes, tanks and their caps on flat roofs, and the slopes of outside stairs: a matrix, a colour and the middle of the building each. */
export interface RoofProps {
  kit: PropKit;
  shape: PropShape;
  matrices: Float32Array;
  colours: Float32Array;
  middles: Float32Array;
}
export const propShapes = ['box', 'tank', 'cap', 'wedge'] as const;
export type PropShape = (typeof propShapes)[number];

export interface RoofDetails {
  blocks: RoofBlock[];
  props: RoofProps[];
}

/** The side of a block, metres: the blocks near what the camera looks at are drawn. */
const BLOCK_M = 400;

/** The guessed roofs, whose corners join the buildings' own, and, where it is to be `fine`, what stands
 * on all roofs. */
export function roofsOf(
  sources: readonly RoofSource[],
  features: readonly ContextFeature[],
  how: {
    region: RoofRegion;
    south: boolean;
    fine: boolean;
    middleOf: MiddleOf;
    /** What the buildings stand on, where the ground has its heights. */
    terrain?: Terrain | undefined;
    /** The middles of the streets, for the fronts of the buildings. */
    streets: readonly (readonly Vec2[])[];
  },
): { roofs?: { arrays: Arrays; ranges: readonly SourceRange[] }; details: RoofDetails } {
  const { region, fine, middleOf, terrain } = how;
  const sun = how.south ? -1 : 1;
  const here = { x: 0, y: 0 };
  const material = new Material();
  const works = worksBuildings(features);
  const guessed = guessedRoofs(
    ...([sources, works, here, Infinity, material, region, sun] as const),
    fine ? Infinity : 0,
  );
  const propsOf = (
    kit: PropKit,
    on: ContextFeature[],
    model?: Parameters<typeof rooftopProps>[5],
  ): RoofProps[] =>
    listed(
      kit,
      rooftopProps(
        fine ? withoutStructureOutlines(on, features) : [],
        (rings) => (terrain ? buildingBase(rings, terrain) : 0),
        ...([here, Infinity, false, model] as const),
      ).group,
    );
  const listed = (kit: PropKit, group: Group): RoofProps[] =>
    // One without copies has no colours either.
    (group.children as InstancedMesh[])
      .filter(({ count }) => count)
      .map((mesh) => {
        const { count } = mesh;
        const middles = new Float32Array(2 * count);
        for (const { ref, start, count } of mesh.userData.sources as SourceRange[])
          for (let i = start; i < start + count; i++) middles.set(middleOf(ref), 2 * i);
        return {
          ...{ kit, shape: shapeOf(mesh) },
          matrices: mesh.instanceMatrix.array as Float32Array,
          colours: mesh.instanceColor!.array as Float32Array,
          middles,
        };
      });
  const details: RoofDetails = {
    blocks: [],
    props: [
      ...propsOf('guessed', guessed.kept, {
        ...{ region, sun, roofs: guessed.roofInfo, kitsM: Infinity },
      }),
      ...propsOf('mapped', works),
      // The balcony lines and the parts of building types, as the page's own tiles have them at `town`.
      ...listed(
        'guessed',
        themeExtras(fine ? sources : [], how.streets, here, Infinity, {
          ...{ region, ...townParts },
        }).group,
      ),
    ],
  };
  const mesh = guessed.group.children[0] as Mesh | undefined;
  if (!mesh) return { details };
  // As the app does with it once it is drawn.
  smoothFacadeNormals(mesh.geometry);
  const all = arraysOf(mesh.geometry);
  // The details follow the roofs in the mesh. They are plain colours: they have no picture on them.
  const { uv, ...plain } = all;
  const total = uv!.array.length / 2;
  const first = total - guessed.accessories * 3;
  const ranges = mesh.userData.sources as SourceRange[];
  details.blocks = blocksOf(
    plain,
    ranges.flatMap((range) => cutRange(range, first, total)),
    middleOf,
  );
  return {
    ...(first && {
      roofs: {
        arrays: pickedOf(all, [{ start: 0, count: first }]),
        ranges: ranges.flatMap((range) => cutRange(range, 0, first)),
      },
    }),
    details,
  };
}
type MiddleOf = (ref: string | undefined) => readonly [number, number];

const shapes: Record<string, PropShape> = {
  ...{ BoxGeometry: 'box', ConeGeometry: 'cap', WedgeGeometry: 'wedge' },
};
const shapeOf = ({ geometry: { type } }: InstancedMesh): PropShape => shapes[type] ?? 'tank';

function cutRange({ ref, start, count }: SourceRange, from: number, to: number): SourceRange[] {
  const a = Math.max(start, from),
    b = Math.min(start + count, to);
  return b > a ? [{ ...(ref && { ref }), start: a, count: b - a }] : [];
}

function blocksOf(arrays: Arrays, ranges: readonly SourceRange[], middleOf: MiddleOf): RoofBlock[] {
  const blocks = new Map<string, SourceRange[]>();
  for (const range of ranges) {
    const key = middleOf(range.ref)
      .map((n) => Math.floor(n / BLOCK_M))
      .join();
    const block = blocks.get(key);
    if (block) block.push(range);
    else blocks.set(key, [range]);
  }
  return [...blocks.values()].map((own) => {
    let at = 0;
    return {
      arrays: pickedOf(arrays, own),
      stretches: new Float64Array(
        own.flatMap(({ ref, count }) => {
          at += count;
          return [at - count, count, ...middleOf(ref)];
        }),
      ),
    };
  });
}

/** Some of the corners of a mesh. */
function pickedOf(arrays: Arrays, ranges: readonly { start: number; count: number }[]): Arrays {
  const total = ranges.reduce((sum, { count }) => sum + count, 0);
  return Object.fromEntries(
    Object.entries(arrays).map(([name, { array, itemSize, ...rest }]) => {
      const to = new Float32Array(total * itemSize);
      let at = 0;
      for (const { start, count } of ranges) {
        to.set(array.subarray(start * itemSize, (start + count) * itemSize), at);
        at += count * itemSize;
      }
      return [name, { array: to, itemSize, ...rest }];
    }),
  );
}

/** Two meshes' corners as one's; what only one of them has is nought in the other. */
export function joinedArrays(a: Arrays, b: Arrays): Arrays {
  const cornersOf = ({ position }: Arrays) => (position ? position.array.length / 3 : 0);
  const [m, n] = [cornersOf(a), cornersOf(b)];
  return Object.fromEntries(
    [...new Set([...Object.keys(a), ...Object.keys(b)])].map((name) => {
      const { itemSize } = (a[name] ?? b[name])!;
      const array = new Float32Array((m + n) * itemSize);
      if (a[name]) array.set(a[name].array);
      if (b[name]) array.set(b[name].array, m * itemSize);
      return [name, { array, itemSize }];
    }),
  );
}

export const roofBuffers = ({ blocks, props }: RoofDetails) => [
  ...blocks.flatMap(({ arrays, stretches }) => [
    ...buffersIn(arrays),
    stretches.buffer as ArrayBuffer,
  ]),
  ...props.flatMap(({ matrices, colours, middles }) =>
    [matrices, colours, middles].map(({ buffer }) => buffer as ArrayBuffer),
  ),
];

/** The middle of a building's outline, by its ref; far off without one. */
export function middlesOf(buildings: readonly { ref?: string; rings: Vec2[][] }[]): MiddleOf {
  const middles = new Map(
    buildings.map(({ ref, rings: [outline] }) => {
      const xs = outline!.map(({ x }) => x),
        ys = outline!.map(({ y }) => y);
      return [
        ref,
        [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2] as const,
      ];
    }),
  );
  return (ref) => middles.get(ref) ?? [1e9, 1e9];
}
