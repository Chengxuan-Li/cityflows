import {
  BufferGeometry,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshLambertMaterial,
  type Material,
  type Object3D,
} from 'three';
import type { Vec2 } from '../../../geo/vec2';
import { looks } from '../../../render3d/style-looks';
import { crownTwins, type CrownTwins } from '../../../render3d/crowns';
import { CROP_FADE_M, cropPlantsSteps, type Crops } from '../../../render3d/crops';
import { tuftGeometry } from '../../../render3d/ground-cover';
import { reflect } from '../../../render3d/reflection';
import { shrubGeometry, type ShrubShape } from '../../../render3d/shrubs';
import { advance, type Steps } from '../../../render3d/steps';
import { buildVegetation } from '../../../render3d/vegetation';
import type { ContextFeature } from '../../../schema';
import type { LayerFrame, LayerTile, LayerView, LayerViewContext, LayerViewModule } from '../types';
import { CROP_REACH, SEASON, SHRUB_SHAPES, treeLook } from './look';
import { countOf, placedMesh, unpackTrees, type Packed } from './pack';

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
  if (name === 'tufts') g = tuftGeometry();
  // ground-cover.ts and greenery.ts make these inline.
  else if (name === 'blooms') g = new IcosahedronGeometry(0.09, 0).translate(0, 0.32, 0);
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
}

function buildTrees(tile: LayerTile, set: Packed, style: Style, groves: boolean): Trees {
  const { trees, groundAt } = unpackTrees(set, tile.origin);
  const look = treeLook(style === 'standard' ? 'standard' : 'model');
  const vegetation = buildVegetation(trees, groundAt, look);
  if (groves) vegetation.group.name = 'groves';
  const crowns = crownTwins(vegetation.group, look.season === 'winter');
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
    max: { x: tile.origin.x + 500, y: tile.origin.z + 500 },
    groves,
    details,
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
  // greenery.ts: one plain material for its shrubs and beds (the styles draw them as `other`).
  const greenery = new MeshLambertMaterial({ color: 0xffffff });
  let style = ctx.look.style;
  return {
    objects(tile) {
      const roots: Object3D[] = [];
      const made: Trees[] = [];
      for (const [name, groves] of [
        ['trees', false],
        ['groves', true],
      ] as const) {
        const set = tile.instances[name];
        if (!set || !countOf(set)) continue;
        const t = buildTrees(tile, set, ctx.look.style, groves);
        made.push(t);
        live.add(t);
        roots.push(rooted(t.vegetation.group, 'tree'));
      }
      // The model city's shrubs and flower beds.
      const plants = new Group();
      plants.name = 'diorama-greenery';
      for (const name of [...SHRUB_SHAPES.map((s) => `shrub-${s}`), 'beds']) {
        const set = tile.instances[name];
        if (!set || !countOf(set)) continue;
        const mesh = placedMesh(set, prototype(name), greenery, tile.origin);
        mesh.castShadow = mesh.receiveShadow = true;
        plants.add(mesh);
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
        t.crowns.show(!!extras?.crowns);
        // Branched only round the target: a tile beyond the radius has none to refill.
        const near = boxDistance(target.x, target.z, t.min, t.max) < radius;
        t.crowns.focus({ x: target.x, y: target.z }, near ? radius : 0);
        for (const d of t.details) if (d.visible) d.visible = d.count > 0;
      }
    },
    dispose() {
      for (const t of live) disposeTrees(t);
      live.clear();
      greenery.dispose();
    },
  };
}

/** The tufts and flowers are drawn within this far of the target (ground-cover.ts: the scene's
 * cover reaches 450 m round it), counted from a tile's square. */
export const COVER_M = 450;

interface Cover {
  min: Vec2;
  max: Vec2;
  /** Tufts and blooms: drawn near the target only. */
  near: Object3D[];
  /** The tile's fields, as context features (world metres). */
  fields: ContextFeature[];
}

function coverView(ctx: LayerViewContext): LayerView {
  const live = new Set<Cover>();
  // A material each, as ground-cover.ts makes them (the styles draw them apart).
  const materials = {
    tufts: new MeshLambertMaterial(),
    blooms: new MeshLambertMaterial(),
    bushes: new MeshLambertMaterial(),
  };
  // The crops round the target (scene.ts `updateCrops`), from the fields of the tiles in.
  const crops: {
    built?: Crops & { centre: Vec2; key: string };
    build?: { steps: Steps<Crops>; centre: Vec2; key: string };
  } = {};
  const dropCrops = () => {
    crops.build = undefined;
    crops.built?.dispose();
    crops.built = undefined;
  };
  let cropFields: ContextFeature[] = [];
  let cropKey = '';
  return {
    objects(tile) {
      const roots: Object3D[] = [];
      const min = { x: tile.origin.x, y: tile.origin.z },
        max = { x: tile.origin.x + 500, y: tile.origin.z + 500 };
      const cover: Cover = { min, max, near: [], fields: [] };
      for (const [name, role] of [
        ['tufts', 'surroundings'],
        ['blooms', 'marking'],
      ] as const) {
        const set = tile.instances[name];
        if (!set || !countOf(set)) continue;
        const mesh = placedMesh(set, prototype(name), materials[name], tile.origin);
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        cover.near.push(mesh);
        roots.push(rooted(mesh, role));
      }
      const bushes = new Group();
      bushes.name = 'ground-cover-shrubs';
      for (const shape of SHRUB_SHAPES) {
        const set = tile.instances[`bush-${shape}`];
        if (!set || !countOf(set)) continue;
        const mesh = placedMesh(set, prototype(`bush-${shape}`), materials.bushes, tile.origin);
        mesh.castShadow = mesh.receiveShadow = true;
        bushes.add(mesh);
      }
      if (bushes.children.length) {
        cover.near.push(bushes);
        roots.push(rooted(bushes, 'tree'));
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
      for (const c of live) {
        const near = shown && boxDistance(target.x, target.z, c.min, c.max) < COVER_M;
        for (const o of c.near) o.visible = near;
      }
      // Crops: none while the camera is too far off for any to show.
      if (distance > CROP_REACH.radiusM + CROP_FADE_M[1]) return dropCrops();
      const centre = { x: target.x, y: target.z };
      const reach = CROP_REACH.radiusM + 500;
      const near = [...live].filter(
        (c) => c.fields.length && boxDistance(centre.x, centre.y, c.min, c.max) < reach,
      );
      const key = near.map((c) => `${c.min.x},${c.min.y}`).join(';') + `|${style}`;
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
            () => 0,
            centre,
            CROP_REACH.radiusM,
            SEASON,
            CROP_REACH.budget,
            style !== 'standard',
          ),
          centre,
          key,
        };
      const build = crops.build;
      if (build) {
        const done = advance(build.steps, 4);
        if (done) {
          crops.build = undefined;
          crops.built?.dispose();
          crops.built = { ...done.value, centre: build.centre, key: build.key };
          crops.built.group.userData.styleRole = 'marking';
          ctx.scene.add(crops.built.group);
        }
      }
    },
    dispose() {
      dropCrops();
      live.clear();
      for (const m of Object.values(materials)) m.dispose();
    },
  };
}

/** Tiled region, phase D: the vegetation layers' views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [
  { name: 'vegetation', grid: 'near', create: vegetationView },
  { name: 'ground-cover', grid: 'near', create: coverView },
];
