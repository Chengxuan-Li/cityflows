import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshDepthMaterial,
  MeshLambertMaterial,
  RGBADepthPacking,
  type Material,
  type Object3D,
} from 'three';
import type { Vec2 } from '../../../geo/vec2';
import type { Tree } from '../../../render/vegetation';
import { looks } from '../../../render3d/style-looks';
import { crownTwins, type CrownTwins } from '../../../render3d/crowns';
import { CROP_FADE_M, cropPlantsSteps, type Crops } from '../../../render3d/crops';
import { reflect } from '../../../render3d/reflection';
import { shrubGeometry, type ShrubShape } from '../../../render3d/shrubs';
import { advance, type Steps } from '../../../render3d/steps';
import { buildVegetation, deciduous, treeDetailM, treeTones } from '../../../render3d/vegetation';
import type { TreeKit } from '../../../render/lighting';
import type { ContextFeature } from '../../../schema';
import type { LayerFrame, LayerTile, LayerView, LayerViewContext, LayerViewModule } from '../types';
import {
  blooming,
  packTones,
  seasonalBlooms,
  seasonalGround,
  seasonalShrubs,
  seasonalTrees,
  seasons,
  SEASONS,
  seasonUniforms,
  type TreeKind,
} from '../../season';
import { CROP_REACH, SHRUB_SHAPES, treeLook } from './look';
import { forestTrees, groveTrees, type Forest } from './forest';
import { countOf, groundOver, placedMesh, unpackTrees, unpackTreesLite } from './pack';
import {
  bloomMesh,
  COVER_M,
  COVER_MOVE_M,
  nearestTufts,
  tuftMesh,
  type TileTufts,
  type TuftGrid,
} from './tufts';

/**
 * Tiled region, phase D: the vegetation layers' views. A tile's trees are built in the page by
 * the app's own `buildVegetation` and `crownTwins` from the placements the tile carries (the
 * season's tones, kits and puffy or branched crowns as the 3D view makes them); its shrubs, beds,
 * tufts and flowers from their instances with the app's prototypes. Each frame does what the
 * scene's render does for them: the trees' near and far level (`update(distance)`), the model
 * city's crowns shown and branched round the target, and the crops grown round the target from the
 * fields of the tiles in (scene.ts `updateCrops`).
 */

type Style = LayerViewContext['look']['style'];
const extrasOf = (style: Style) => (style === 'standard' ? undefined : looks[style].extras);

/** Calls `drop` once the host lets the tile go: it disposes every geometry under its roots, an
 * empty one of ours among them (never drawn). */
function onDrop(root: Object3D, drop: () => void) {
  const geometry = new BufferGeometry();
  geometry.addEventListener('dispose', drop);
  const sentinel = new Mesh(geometry);
  sentinel.visible = false;
  sentinel.name = 'vegetation-drop';
  root.add(sentinel);
}

/** A root tagged as the drawn styles' `role` (style-pass.ts `StyleParts`), holding `content`,
 * whose visibility the view keeps (the host sets the root's own as the tile is wanted). */
function rooted(content: Object3D, role: string) {
  const root = new Group().add(content);
  root.userData.styleRole = role;
  root.matrixAutoUpdate = false;
  return root;
}

/** Each kind's prototype, made once from the app's builders and kept (the host disposes a
 * tile's geometries when it drops it; a kept one is uploaded again when next drawn). */
const prototypes = new Map<string, BufferGeometry>();
function prototype(name: string): BufferGeometry {
  let g = prototypes.get(name);
  if (g) return g;
  // ground-cover.ts and greenery.ts make these inline.
  if (name === 'blooms') g = new IcosahedronGeometry(0.09, 0).translate(0, 0.32, 0);
  else if (name === 'beds') g = new CylinderGeometry(1, 1, 0.35, 8).translate(0, 0.17, 0);
  else g = shrubGeometry(name.replace(/^(shrub|bush)-/, '') as ShrubShape);
  prototypes.set(name, g);
  return g;
}

/** The trees of one set in a tile: built, twinned and kept up each frame. */
interface Trees {
  vegetation: ReturnType<typeof buildVegetation>;
  crowns: CrownTwins;
  /** The tile's square, world x and z. */
  min: Vec2;
  max: Vec2;
  /** The model city's extra (groves), shown only in a drawn style that has it. */
  groves: boolean;
  /** The branched trees' meshes, drawn only when they hold some. */
  details: InstancedMesh[];
  /** Its root in the scene (set once the tile's objects are made). */
  root?: Object3D;
  /** TASK-580: frames left in which its leafed and bare trees are both drawn, whatever the
   * season (their shaders fold away the ones out of season): ANGLE's Direct3D 11 back end makes a
   * program's executable for the meshes' vertex layout at its first draw, not at its compile,
   * which a change of season then waited for (a frame of 130 to 340 ms). */
  warm: number;
}

/** Every vegetation view's trees, for `drawnTreeSquares`. */
const allTrees = new Set<Trees>();

/** Calls `square` with the square (world x and z) of each tile whose trees are drawn: in the scene
 * and shown. The far tier's clumps (clumps/view.ts) give way to the near trees there. */
export function drawnTreeSquares(square: (min: Vec2, max: Vec2) => void) {
  for (const t of allTrees)
    if (t.root?.parent && t.root.visible && t.vegetation.group.visible) square(t.min, t.max);
}

/** The trees of a tile's set and the ground under each: as stored (layer `vegetation`), or from
 * compact records on the view's ground and for `trees` with its forests' (layer
 * `vegetation-lite`: forest.ts). */
export function tileTrees(
  tile: LayerTile,
  name: 'trees' | 'groves',
  terrainAt: (x: number, z: number) => number,
): { trees: Tree[]; groundAt: (p: Vec2) => number } | null {
  const set = tile.instances[name];
  if (set?.p) return countOf(set) ? unpackTrees(set, tile.origin) : null;
  const cellsOf = tile.instances['grove-cells'];
  if (name === 'groves' && cellsOf) {
    const grown = groveTrees(cellsOf.c!.array, cellsOf.f!.array, tile.origin);
    const g = tile.instances['grove-ground']!.g!.array;
    if (g.length !== grown.length)
      throw new Error(
        `vegetation-lite ${tile.key}: ${grown.length} grove trees, ${g.length} grounds`,
      );
    const at = new Map<object, number>();
    grown.forEach((t, i) => at.set(t.pos, terrainAt(t.pos.x, t.pos.y) + groundOver(g[i]!)));
    return grown.length ? { trees: grown, groundAt: (q) => at.get(q) ?? 0 } : null;
  }
  const records = set && unpackTreesLite(set, tile.origin, terrainAt);
  const trees = records?.trees ?? [];
  const ground = records?.ground ?? new Map<object, number>();
  const extra = (tile.extra as { forest?: Omit<Forest, 'cells'> } | undefined)?.forest;
  const cells = tile.instances.forest?.cells?.array;
  if (name === 'trees' && extra && cells) {
    const grown = forestTrees(
      { ...extra, cells: cells as Forest['cells'] },
      tile.origin,
      tile.tileM ?? 500,
    ).trees;
    const g = tile.instances['forest-ground']!.g!.array;
    if (g.length !== grown.length)
      throw new Error(
        `vegetation-lite ${tile.key}: ${grown.length} forest trees, ${g.length} grounds`,
      );
    grown.forEach((t, i) => {
      trees.push(t);
      ground.set(t.pos, terrainAt(t.pos.x, t.pos.y) + groundOver(g[i]!));
    });
  }
  return trees.length ? { trees, groundAt: (q) => ground.get(q) ?? 0 } : null;
}

function buildTrees(
  tile: LayerTile,
  { trees, groundAt }: { trees: Tree[]; groundAt: (p: Vec2) => number },
  style: Style,
  groves: boolean,
): Trees {
  const look = treeLook(style === 'standard' ? 'standard' : 'model');
  // TASK-580: each tree's tone in all four seasons, packed in its instance colour, and the
  // broadleaves leafed with their bare trees beside them (season.ts).
  const toneOf = SEASONS.map((season) => treeTones({ ...look, season }));
  const four = SEASONS.map(() => new Color());
  const packed = new Color();
  const tone = (tree: Tree, kit: TreeKit, i: number) => {
    toneOf.forEach((of, s) => four[s]!.copy(of(tree, kit, i)));
    return packTones(four, packed);
  };
  const vegetation = buildVegetation(trees, groundAt, look, { tone, bareTwins: look.seasonal });
  if (groves) vegetation.group.name = 'groves';
  const crowns = crownTwins(vegetation.group, false, true);
  seasonalTreeMeshes(vegetation.group, look.seasonal);
  // TASK-512: the trees show in the water too.
  reflect(vegetation.group);
  const details: InstancedMesh[] = [];
  vegetation.group.traverse((o) => {
    if (o.name.startsWith('branched-')) details.push(o as InstancedMesh);
  });
  return {
    vegetation,
    crowns,
    min: { x: tile.origin.x, y: tile.origin.z },
    max: { x: tile.origin.x + (tile.tileM ?? 500), y: tile.origin.z + (tile.tileM ?? 500) },
    groves,
    details,
    warm: WARM_FRAMES,
  };
}

/** A tile's first frames, in which all its trees are drawn (`Trees.warm`). */
const WARM_FRAMES = 2;

/** TASK-580: each tree mesh's material (and its own shadow material) drawn in the season, by its
 * kind: a deciduous kit's leafed crowns, its bare trees, the rest (evergreens, far blobs). */
function seasonalTreeMeshes(group: Group, seasonal: boolean) {
  group.traverse((o) => {
    if (!(o instanceof InstancedMesh)) return;
    const bare = o.name.startsWith('bare-') || o.name.startsWith('branched-bare-');
    const kit = o.name.replace(/^(tree|crowns|branched)-/, '') as TreeKit;
    const kind: TreeKind = bare
      ? 'bare'
      : seasonal && kit !== o.name && deciduous(kit)
        ? 'leafy'
        : 'evergreen';
    seasonalTrees(o.material as Material, kind);
    if (kind === 'leafy' && o.customDepthMaterial) seasonalTrees(o.customDepthMaterial, kind, true);
    // Shown and hidden as the season fades (a tile's own material each, so a pool of its own):
    // kept out of the instance pools, which a change of members makes again.
    o.userData.unpooled = true;
  });
}

/** TASK-580: a leafy shrub beside a tile's winter twigs (`twigs`, the shrubs baked bare), on
 * their instances, which grows in as the leaves come (season.ts `seasonalShrubs`: the twigs fold
 * away once no shrub is bare). Both stay shown, so the instance pools holding them stay as they
 * are through a change of season. */
function twigTwin(twigs: InstancedMesh, material: Material, depth: Material) {
  const leaves = new InstancedMesh(prototype('shrub-cluster'), material, twigs.count);
  leaves.instanceMatrix = twigs.instanceMatrix;
  leaves.instanceColor = twigs.instanceColor;
  leaves.boundingSphere = twigs.boundingSphere;
  leaves.frustumCulled = twigs.frustumCulled;
  leaves.castShadow = twigs.castShadow;
  leaves.receiveShadow = twigs.receiveShadow;
  leaves.customDepthMaterial = depth;
  leaves.name = `${twigs.name}-leaves`;
  return leaves;
}

/** A shrub material of each kind (season.ts `seasonalShrubs`), and the leafy twins' shadow's. */
function shrubMaterials() {
  return {
    leaves: seasonalShrubs(new MeshLambertMaterial({ color: 0xffffff }), 'leaves'),
    twigs: seasonalShrubs(new MeshLambertMaterial({ color: 0xffffff }), 'twigs'),
    twin: seasonalShrubs(new MeshLambertMaterial({ color: 0xffffff }), 'twin'),
    depth: seasonalShrubs(new MeshDepthMaterial({ depthPacking: RGBADepthPacking }), 'twin', true),
  };
}

/** Disposes what the host does not: the trees' materials and the crowns' twins. */
function disposeTrees(t: Trees) {
  t.crowns.dispose();
  t.vegetation.group.traverse((o) => {
    if (o instanceof InstancedMesh) (o.material as Material).dispose();
  });
}

/** How far from the target the model city's trees grow branches (scene.ts render). */
const branchRadius = (distance: number) =>
  distance < 700 ? Math.min(320, Math.max(140, distance * 0.9)) : 0;

/** The box distance from (x, z) to a square. */
const boxDistance = (x: number, z: number, min: Vec2, max: Vec2) =>
  Math.hypot(Math.max(min.x - x, 0, x - max.x), Math.max(min.y - z, 0, z - max.y));

function vegetationView(ctx: LayerViewContext): LayerView {
  const live = new Set<Trees>();
  // greenery.ts: one plain material for its shrubs and beds (the styles draw them as `other`),
  // here one for each of the season's kinds (TASK-580).
  const greenery = shrubMaterials();
  let style = ctx.look.style;
  const terrainAt = (x: number, z: number) => ctx.ground.at(x, z);
  return {
    objects(tile) {
      const roots: Object3D[] = [];
      const made: Trees[] = [];
      for (const [name, groves] of [
        ['trees', false],
        ['groves', true],
      ] as const) {
        const set = tileTrees(tile, name, terrainAt);
        if (!set) continue;
        const t = buildTrees(tile, set, ctx.look.style, groves);
        made.push(t);
        live.add(t);
        allTrees.add(t);
        t.root = rooted(t.vegetation.group, 'tree');
        roots.push(t.root);
      }
      // The model city's shrubs and flower beds.
      const plants = new Group();
      plants.name = 'diorama-greenery';
      for (const name of [...SHRUB_SHAPES.map((s) => `shrub-${s}`), 'beds']) {
        const set = tile.instances[name];
        if (!set || !countOf(set)) continue;
        const twigs = name === 'shrub-twigs';
        // The beds (none in a winter build) and the twigs as baked.
        const material = twigs || name === 'beds' ? greenery.twigs : greenery.leaves;
        const mesh = placedMesh(set, prototype(name), material, tile.origin, terrainAt);
        mesh.name = name;
        mesh.castShadow = mesh.receiveShadow = true;
        plants.add(mesh);
        if (twigs) plants.add(twigTwin(mesh, greenery.twin, greenery.depth));
      }
      if (plants.children.length) {
        reflect(plants);
        plants.visible = !!extrasOf(ctx.look.style)?.plants;
        roots.push(rooted(plants, 'other'));
      }
      if (roots.length)
        onDrop(roots[0]!, () => {
          for (const t of made) {
            live.delete(t);
            allTrees.delete(t);
            disposeTrees(t);
          }
        });
      return roots;
    },
    frame({ target, distance }: LayerFrame) {
      style = ctx.look.style;
      const extras = extrasOf(style);
      const radius = branchRadius(distance);
      for (const t of live) {
        t.vegetation.update(distance);
        t.vegetation.group.visible = !t.groves || !!extras?.groves;
        // Its kit trees drawn: in the scene, shown, near.
        const warm =
          t.warm > 0 &&
          !!t.root?.parent &&
          t.root.visible &&
          t.vegetation.group.visible &&
          distance < treeDetailM;
        if (warm) t.warm--;
        t.crowns.setLeaves(seasons.leafed || warm, seasons.bare || warm);
        t.crowns.show(!!extras?.crowns);
        // Branched only round the target: a tile beyond the radius has none to refill.
        const near = boxDistance(target.x, target.z, t.min, t.max) < radius;
        t.crowns.focus({ x: target.x, y: target.z }, near ? radius : 0);
        for (const d of t.details) if (d.visible) d.visible = d.count > 0;
      }
    },
    dispose() {
      for (const t of live) {
        allTrees.delete(t);
        disposeTrees(t);
      }
      live.clear();
      for (const m of Object.values(greenery)) m.dispose();
    },
  };
}

interface Cover {
  min: Vec2;
  max: Vec2;
  /** Its shrubs and flowers: drawn near the target only. */
  near: Object3D[];
  /** Its tufts' cells, and the root their mesh (round the target) goes under; the wildflowers
   * grown from them (TASK-580) under a root of their own. */
  tufts?: TileTufts & {
    root: Group;
    mesh?: InstancedMesh;
    bloomRoot: Group;
    blooms?: InstancedMesh;
  };
  /** The tile's fields, as context features (world metres). */
  fields: ContextFeature[];
}

/** A tile's tuft masks, from its instances and extra. */
function tileTufts(tile: LayerTile): TileTufts | undefined {
  const set = tile.instances.tufts;
  const grid = (tile.extra as { tufts?: TuftGrid } | undefined)?.tufts;
  if (!set?.bits || !set.meadow || !grid) return undefined;
  return { grid, bits: set.bits.array, meadow: set.meadow.array };
}

function coverView(ctx: LayerViewContext): LayerView {
  // The tufts and crops stand on the view's ground (0 on a flat place).
  const groundAt = (x: number, z: number) => ctx.ground.at(x, z);
  const live = new Set<Cover>();
  // A material each, as ground-cover.ts makes them (the styles draw them apart); the tufts and
  // shrubs in the season, and the wildflowers grown from the tufts' cells (TASK-580).
  const materials = {
    tufts: seasonalGround(new MeshLambertMaterial()),
    blooms: new MeshLambertMaterial(),
    wildflowers: seasonalBlooms(new MeshLambertMaterial()),
  };
  const bushes = shrubMaterials();
  /** A build round the target (scene.ts `updateGroundCover`, `updateCrops`): its steps, where
   * it is round and what it was made from; the last one done. */
  interface Round<T> {
    steps: Steps<T>;
    centre: Vec2;
    key: string;
  }
  const tufts: {
    build?: Round<number[][]> & { tiles: Cover[] };
    done?: { centre: Vec2; key: string };
  } = {};
  const crops: { built?: Crops & { centre: Vec2; key: string }; build?: Round<Crops> } = {};
  const dropCrops = () => {
    crops.build = undefined;
    crops.built?.dispose();
    crops.built = undefined;
  };
  let cropFields: ContextFeature[] = [];
  let cropKey = '';
  const setTufts = (c: Cover, cells: readonly number[] | undefined) => {
    const t = c.tufts;
    if (!t) return;
    for (const mesh of [t.mesh, t.blooms]) {
      if (!mesh) continue;
      mesh.removeFromParent();
      // The prototypes are kept (tufts.ts, `prototype`); the instances go.
      mesh.dispose();
    }
    t.mesh = t.blooms = undefined;
    if (!cells?.length) return;
    t.root.add((t.mesh = tuftMesh(t, cells, materials.tufts, groundAt)));
    t.blooms =
      bloomMesh(t, cells, prototype('blooms'), materials.wildflowers, groundAt) ?? undefined;
    if (t.blooms) t.bloomRoot.add(t.blooms);
  };
  return {
    objects(tile) {
      const roots: Object3D[] = [];
      const min = { x: tile.origin.x, y: tile.origin.z },
        max = { x: tile.origin.x + (tile.tileM ?? 500), y: tile.origin.z + (tile.tileM ?? 500) };
      const cover: Cover = { min, max, near: [], fields: [] };
      const masks = tileTufts(tile);
      if (masks) {
        // Tufts are drawn as the lawn they grow from (scene.ts `styleParts`), the wildflowers as
        // the tile's own flowers are.
        const root = new Group();
        root.userData.styleRole = 'surroundings';
        const bloomRoot = new Group();
        bloomRoot.userData.styleRole = 'marking';
        cover.tufts = { ...masks, root, bloomRoot };
        roots.push(root, bloomRoot);
      }
      const blooms = tile.instances.blooms;
      if (blooms && countOf(blooms)) {
        const mesh = placedMesh(blooms, prototype('blooms'), materials.blooms, tile.origin);
        mesh.name = 'tile-blooms';
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        cover.near.push(mesh);
        // Flowers as markings: their own colour.
        roots.push(rooted(mesh, 'marking'));
      }
      const shrubs = new Group();
      shrubs.name = 'ground-cover-shrubs';
      for (const shape of SHRUB_SHAPES) {
        const set = tile.instances[`bush-${shape}`];
        if (!set || !countOf(set)) continue;
        const twigs = shape === 'twigs';
        const material = twigs ? bushes.twigs : bushes.leaves;
        const mesh = placedMesh(set, prototype(`bush-${shape}`), material, tile.origin);
        mesh.name = `bush-${shape}`;
        mesh.castShadow = mesh.receiveShadow = true;
        shrubs.add(mesh);
        if (twigs) shrubs.add(twigTwin(mesh, bushes.twin, bushes.depth));
      }
      if (shrubs.children.length) {
        cover.near.push(shrubs);
        // Shrubs as trees.
        roots.push(rooted(shrubs, 'tree'));
      }
      const extra = tile.extra as
        { fields?: { class: string; sub: string; rings: number[][] }[] } | undefined;
      for (const f of extra?.fields ?? [])
        cover.fields.push({
          kind: 'area',
          class: f.class,
          sub: f.sub,
          rings: f.rings.map((flat) => {
            const ring: Vec2[] = [];
            for (let k = 0; k + 1 < flat.length; k += 2)
              ring.push({ x: tile.origin.x + flat[k]!, y: tile.origin.z + flat[k + 1]! });
            return ring;
          }),
        } as ContextFeature);
      live.add(cover);
      // A tile with fields alone still needs a root for the host to keep and drop.
      if (!roots.length) roots.push(new Group());
      onDrop(roots[0]!, () => live.delete(cover));
      return roots;
    },
    frame({ target, distance }: LayerFrame) {
      const style = ctx.look.style;
      const shown = !!extrasOf(style)?.groundCover;
      const centre = { x: target.x, y: target.z };
      const flowers = blooming(seasonUniforms.cfSeasonW.value.toArray()) > 0;
      for (const c of live) {
        const near = shown && boxDistance(centre.x, centre.y, c.min, c.max) < COVER_M;
        // A build's own flowers (none in winter's) only while flowers bloom.
        for (const o of c.near) o.visible = near && (o.name !== 'tile-blooms' || flowers);
        // (Their meshes, not their roots, which are the tile's and shown by the host: set here too,
        // each frame undid the host's, and the view's tiles counted as changed every frame.)
        if (c.tufts?.mesh) c.tufts.mesh.visible = shown;
        // Shown whatever the season (their shader folds those not in bloom), so their program is
        // compiled while the view loads rather than when the flowers come.
        if (c.tufts?.blooms) c.tufts.blooms.visible = shown;
      }
      // The tufts round the target, the nearest first, built again once it has moved 200 m.
      if (shown) {
        const tiles = [...live].filter(
          (c) => c.tufts && boxDistance(centre.x, centre.y, c.min, c.max) < COVER_M,
        );
        const key = `${tiles.map((c) => `${c.min.x},${c.min.y}`).join(';')}|${ctx.ground.version}`;
        const latest = tufts.build ?? tufts.done;
        if (
          !latest ||
          latest.key !== key ||
          Math.hypot(centre.x - latest.centre.x, centre.y - latest.centre.y) >= COVER_MOVE_M
        )
          tufts.build = {
            steps: nearestTufts(
              tiles.map((c) => c.tufts!),
              centre,
            ),
            centre,
            key,
            tiles,
          };
        const build = tufts.build;
        const done = build && advance(build.steps, 4);
        if (build && done) {
          tufts.build = undefined;
          tufts.done = { centre: build.centre, key: build.key };
          const cells = new Map(build.tiles.map((c, i) => [c, done.value[i]]));
          for (const c of live) setTufts(c, cells.get(c));
        }
      }
      // Crops: none while the camera is too far off for any to show.
      if (distance > CROP_REACH.radiusM + CROP_FADE_M[1]) return dropCrops();
      const reach = CROP_REACH.radiusM + 500;
      const near = [...live].filter(
        (c) => c.fields.length && boxDistance(centre.x, centre.y, c.min, c.max) < reach,
      );
      // Grown again in a new season (TASK-580), as when the camera moves.
      const key =
        near.map((c) => `${c.min.x},${c.min.y}`).join(';') +
        `|${style}|${ctx.ground.version}|${seasons.season}`;
      if (key !== cropKey) {
        cropKey = key;
        // A new list: crops.ts indexes the fields once per list.
        cropFields = near.flatMap((c) => c.fields);
      }
      const latest = crops.build ?? crops.built;
      if (
        !latest ||
        latest.key !== key ||
        Math.hypot(centre.x - latest.centre.x, centre.y - latest.centre.y) >= CROP_REACH.radiusM / 3
      )
        crops.build = {
          steps: cropPlantsSteps(
            cropFields as NonNullable<Parameters<typeof cropPlantsSteps>[0]>,
            groundAt,
            centre,
            CROP_REACH.radiusM,
            seasons.season,
            CROP_REACH.budget,
            style !== 'standard',
          ),
          centre,
          key,
        };
      const build = crops.build;
      const done = build && advance(build.steps, 4);
      if (build && done) {
        crops.build = undefined;
        crops.built?.dispose();
        crops.built = { ...done.value, centre: build.centre, key: build.key };
        // Crops in their own colours, as the flowers (scene.ts `styleParts`).
        crops.built.group.userData.styleRole = 'marking';
        ctx.scene.add(crops.built.group);
      }
    },
    dispose() {
      dropCrops();
      for (const c of live) setTufts(c, undefined);
      live.clear();
      for (const m of [...Object.values(materials), ...Object.values(bushes)]) m.dispose();
    },
  };
}

/** Tiled region, phase D: the vegetation layers' views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [
  { name: 'vegetation', grid: 'near', create: vegetationView },
  // The same plants, lighter: compact trees and forests (pack.ts, forest.ts).
  { name: 'vegetation-lite', grid: 'near', create: vegetationView, replaces: 'vegetation' },
  { name: 'ground-cover', grid: 'near', create: coverView },
];
