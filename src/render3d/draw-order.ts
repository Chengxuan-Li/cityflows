import { Material, type Mesh, type Object3D } from 'three';

/** An entry of three's render lists, as its opaque sort reads it. */
interface RenderItem {
  groupOrder: number;
  renderOrder: number;
  material: Material;
  materialVariant: number;
  z: number;
  id: number;
}

/** A material's place in the draw order: its `userData.drawId` where it has one, else its id. */
const drawId = (material: Material) =>
  (material.userData.drawId as number | undefined) ?? material.id;

/**
 * TASK-523 (tiles): three's order for opaque objects (WebGLRenderLists `painterSortStable`),
 * a material's `drawId` in place of its id. Objects of one render order draw by their materials'
 * ids, so by when the materials were made: where two of them coincide (a building and its far
 * copy halfway through the fade at the focus's edge), the later draws on top. A focus built whole
 * makes its meshes again at each refocus, after the far layer; a tiled
 * focus keeps its meshes, and `redrawLater` gives their materials the places new ones would have
 * (the style pass's copies of them take the same, style-pass.ts).
 */
export function opaqueOrder(a: RenderItem, b: RenderItem) {
  if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
  if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
  const ia = drawId(a.material),
    ib = drawId(b.material);
  if (ia !== ib) return ia - ib;
  if (a.materialVariant !== b.materialVariant) return a.materialVariant - b.materialVariant;
  if (a.z !== b.z) return a.z - b.z;
  return a.id - b.id;
}

/** The materials of `roots`, in the order they were made, draw as if made now
 * (`opaqueOrder`): each takes the next material id, which no material made later will have. */
export function redrawLater(roots: readonly Object3D[]) {
  const materials = new Set<Material>();
  for (const root of roots)
    root.traverse((object) => {
      const material = (object as Mesh).material;
      if (!material) return;
      for (const m of Array.isArray(material) ? material : [material]) materials.add(m);
    });
  for (const material of [...materials].sort((a, b) => drawId(a) - drawId(b)))
    material.userData.drawId = new Material().id;
}
