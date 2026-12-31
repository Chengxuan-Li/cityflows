import { Color, InstancedMesh, MeshBasicMaterial, type BufferGeometry, type Mesh } from 'three';
import { focusSource, inFocus, ownsFeature, tileFocus } from '../../../render/focus';
import { smoothFacadeNormals } from '../../../render3d/facade-normals';
import { withoutStructureOutlines } from '../../../render/structures';
import { buildMapContext } from '../../../render3d/geometry';
import { guessedRoofs } from '../../../render3d/guessed-roofs';
import { roofRegion } from '../../../render3d/roof-finish';
import { rooftopProps } from '../../../render3d/rooftops';
import { NEAR_STEP_M } from '../../geometry3d';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { PROP_SETS, propSetOf } from './props';

/**
 * Tiled region, phase D: the Model style's roofs (style-looks.ts `looks.model.extras`:
 * `guessedRoofs`, `roofs`, no `signs`) on the near grid. The app builds them within 1.5 km of the
 * camera's aim (scene.ts `styleExtrasSteps`); here every near tile has them, built as that does:
 * the tile's roof sources (context.ts `RoofSource`, from `buildMapContext` on the tile's focus,
 * as the near 3D tile's buildings are built), `guessedRoofs` on them (the roofs with their gable
 * walls and the accessories, one mesh for the buildings' material), and `rooftopProps` on the
 * tile's buildings that got no guessed roof (parapets, plant, skylights, solar rows, awnings: one
 * instance set a shape).
 *
 * Each tile is built round its own middle, so every building of it is within the app's 800 m of
 * accessories (guessed-roofs.ts `accessoryRadiusM`): a tile carries its chimneys and dormers
 * wherever the camera is.
 */

/** Runs `build` with a stand-in `document` when there is none (node): `rooftopProps` draws its
 * sign faces on canvases even when the signs are left out (the Model style's), and those faces
 * are dropped unread. */
export function withoutCanvas<T>(build: () => T): T {
  const scope = globalThis as { document?: unknown };
  if (scope.document !== undefined) return build();
  const nothing: unknown = new Proxy(() => {}, {
    get: () => nothing,
    set: () => true,
    apply: () => undefined,
  });
  scope.document = { createElement: () => ({ width: 0, height: 0, getContext: () => nothing }) };
  try {
    return build();
  } finally {
    delete scope.document;
  }
}

/** The props' instances of a tile: per shape, each instance's matrix (its first three columns,
 * then its translation from the tile's corner: 12 floats) and its colour (sRGB bytes). */
function propInstances(meshes: InstancedMesh[], origin: { x: number; z: number }) {
  const out: NonNullable<LayerTileContent['instances']> = {};
  const colour = new Color();
  for (const mesh of meshes) {
    const set = propSetOf(mesh.geometry);
    if (!set) throw new Error('roofs: a rooftop prop of an unknown shape');
    const n = mesh.count;
    if (!n) continue;
    const matrix = new Float32Array(n * 12),
      colours = new Uint8Array(n * 3);
    const m = mesh.instanceMatrix.array,
      c = mesh.instanceColor?.array;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 9; k++) matrix[i * 12 + k] = m[i * 16 + k + Math.floor(k / 3)]!;
      matrix[i * 12 + 9] = m[i * 16 + 12]! - origin.x;
      matrix[i * 12 + 10] = m[i * 16 + 13]!;
      matrix[i * 12 + 11] = m[i * 16 + 14]! - origin.z;
      if (c) colour.fromArray(c, i * 3);
      else colour.set(0xffffff);
      const hex = colour.getHex();
      colours[i * 3] = (hex >> 16) & 255;
      colours[i * 3 + 1] = (hex >> 8) & 255;
      colours[i * 3 + 2] = hex & 255;
    }
    out[set] = {
      matrix: { array: matrix, itemSize: 12 },
      colour: { array: colours, itemSize: 3 },
    };
  }
  return out;
}

/** Near tile (i, j)'s guessed roofs (`roofs`, a mesh) and roof props (instances by shape), and
 * their counts. */
export function roofsTile(ctx: LayerBuildContext, i: number, j: number) {
  const focus = tileFocus(ctx.origin, i, j, ctx.tileM);
  const source = focusSource(ctx.source, focus);
  const features = (source.context?.features ?? []).filter(
    (f) => f.kind === 'area' && f.class === 'building' && ownsFeature(focus, f),
  );
  if (!features.length) return null;
  // The tile's buildings as its near 3D tile builds them (geometry.ts buildGeometrySteps), for
  // their roof sources alone.
  const context = buildMapContext(
    ctx.painted,
    source,
    ctx.heights,
    true,
    ctx.palette,
    ctx.source,
    (points) => inFocus(focus, points),
  );
  for (const g of [context.buildings, context.detailedBuildings, context.ground])
    (g as BufferGeometry | undefined)?.dispose();
  const region = roofRegion(ctx.source.country, ctx.source.geo?.origin);
  const sun = (ctx.source.geo?.origin.lat ?? 1) < 0 ? -1 : 1;
  const material = new MeshBasicMaterial();
  const guessed = guessedRoofs(
    context.roofs,
    features,
    focus.centre,
    Infinity,
    material,
    region,
    sun,
  );
  const terrain = ctx.heights.terrain;
  const props = withoutCanvas(() =>
    // As the 3D view places them (scene.ts `styleExtrasSteps`): not on a structure's outline, and
    // round the flat roofs' penthouses and greening (TASK-544).
    rooftopProps(
      withoutStructureOutlines(guessed.kept, source.context?.features ?? []),
      // The lowest ground under the outline, as the region's tiles were built (phase D).
      (rings) => {
        let base = Infinity;
        for (const p of rings[0] ?? []) base = Math.min(base, terrain.groundAt(p.x, p.y));
        return Number.isFinite(base) ? base : 0;
      },
      focus.centre,
      Infinity,
      false,
      { region, sun, roofs: guessed.roofInfo },
    ),
  );
  const origin = { x: focus.own!.minX, z: focus.own!.minY };
  const roofMesh = guessed.group.children[0] as Mesh | undefined;
  // The Model style's building variant reads the facades' smoothed normals (style-pass.ts makes
  // them as it first draws a building mesh, from float normals: the tile's are bytes), as the
  // near 3D tiles carry theirs (D22).
  if (roofMesh) smoothFacadeNormals(roofMesh.geometry);
  // TASK-722: the guessed roofs keep their own colours (guessed-roofs.ts gives them a zero
  // `colourIndex`), and the layer's material reads no palette: the layer's tiles carry no index.
  roofMesh?.geometry.deleteAttribute('colourIndex');
  const instances = propInstances(props.group.children as InstancedMesh[], origin);
  const content: LayerTileContent = {
    ...(roofMesh && { meshes: { roofs: roofMesh.geometry } }),
    instances,
    extra: {
      roofs: guessed.count,
      accessories: guessed.accessories,
      props: Object.fromEntries(
        PROP_SETS.map((s) => [s, (instances[s]?.matrix?.array.length ?? 0) / 12]),
      ),
    },
  };
  props.dispose();
  material.dispose();
  return { content, guessed, roofMesh, dispose: () => guessed.dispose() };
}

export const roofs: LayerBuilder = {
  name: 'roofs',
  grid: 'near',
  // TASK-731: stored by steps (geometry3d.ts `NEAR_STEP_M`, format 3 files).
  format: 2,
  stepM: NEAR_STEP_M,
  tile(ctx, i, j) {
    const built = roofsTile(ctx, i, j);
    if (!built) return null;
    const { content } = built;
    if (!content.meshes && !Object.keys(content.instances ?? {}).length) return null;
    return content;
  },
};

/** Tiled region, phase D: the roofs layers' builders (bench/tiles-build-layers.ts runs them). */
export const builders: LayerBuilder[] = [roofs];
