import { Group, InstancedMesh, Matrix4, MeshLambertMaterial, Vector3 } from 'three';
import type { Vec2 } from '../geo/vec2';
import { powerLayout, yardLayout, type PowerSupport } from '../render/power-layout';
import type { ContextFeature } from '../schema';
import { supportGeometry } from './power-towers';
import { buildWires } from './power-wires';
import { buildYards } from './power-yard';

// Power lines in 3D: their supports, one instanced mesh per model and distance (power-towers.ts),
// laid out by power-layout.ts. A function of the features, the ground and nothing else, so a tile
// of the large-region view can call it for the features in its box.

/** Beyond this distance from the camera a lattice tower or portal draws its far model. */
export const farSupportM = 1200;
/** The camera moves this far before the supports are sorted near and far again. */
const recountM = 50;

export const colours: Record<string, number> = {
  lattice: 0x9aa3a6,
  tubular: 0x9aa3a6,
  solid: 0xa9aca8,
  concrete: 0xb5b2aa,
  wood: 0x6b5a45,
  steel: 0x8f9699,
};

export interface PowerMeshes {
  group: Group;
  counts: {
    supports: number;
    implied: number;
    spans: number;
    wires: number;
    templates: number;
    yardBoxes: number;
  };
  /** Sorts the supports into their near and far models for a camera at `camera` (three.js
   * coordinates); cheap unless the camera has moved `recountM`. `white`: the wires in the white
   * model's lighter grey. */
  setCamera(camera: Vector3, white?: boolean): void;
}

interface Template {
  supports: PowerSupport[];
  near: InstancedMesh;
  far?: InstancedMesh;
}

export function buildPower(
  features: readonly ContextFeature[],
  groundAt: (x: number, y: number) => number,
): PowerMeshes | undefined {
  const layout = powerLayout(features, groundAt);
  const yardBoxes = yardLayout(features, groundAt);
  if (!layout.supports.length && !layout.wires.length && !yardBoxes.length) return;
  const group = new Group();
  group.name = 'power';
  const yards = buildYards(yardBoxes);
  if (yards) group.add(yards.group);
  const byKey = new Map<string, PowerSupport[]>();
  for (const s of layout.supports) {
    const list = byKey.get(s.template);
    if (list) list.push(s);
    else byKey.set(s.template, [s]);
  }
  const materials = new Map<string, MeshLambertMaterial>();
  const material = (structure: string) => {
    let m = materials.get(structure);
    if (!m)
      materials.set(
        structure,
        (m = new MeshLambertMaterial({ color: colours[structure] ?? colours.lattice })),
      );
    return m;
  };
  const templates: Template[] = [];
  for (const supports of byKey.values()) {
    const s = supports[0]!;
    const near = new InstancedMesh(
      supportGeometry(s, false),
      material(s.structure),
      supports.length,
    );
    near.castShadow = near.receiveShadow = true;
    // Poles and tubular towers are too plain to need a far model.
    const far =
      s.kind === 'pole' || s.structure === 'tubular' || s.structure === 'solid'
        ? undefined
        : new InstancedMesh(supportGeometry(s, true), near.material, supports.length);
    for (const mesh of [near, far]) {
      if (!mesh) continue;
      mesh.name = `power ${s.kind}`;
      // The instances move between the near and far mesh; their bounds would go stale.
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    templates.push({ supports, near, far });
  }
  const wires = layout.wires.length ? buildWires(layout.wires) : undefined;
  if (wires) group.add(wires.mesh);
  const matrices = new Map<PowerSupport, Matrix4>();
  for (const s of layout.supports) matrices.set(s, supportMatrix(s));
  const place = (camera?: Vec2) => {
    for (const { supports, near, far } of templates) {
      let n = 0,
        f = 0;
      for (const s of supports) {
        const distant =
          far && camera && Math.hypot(s.pos.x - camera.x, s.pos.y - camera.y) > farSupportM;
        if (distant) far.setMatrixAt(f++, matrices.get(s)!);
        else near.setMatrixAt(n++, matrices.get(s)!);
      }
      near.count = n;
      near.instanceMatrix.needsUpdate = true;
      if (far) {
        far.count = f;
        far.instanceMatrix.needsUpdate = true;
      }
    }
  };
  place();
  let last: Vec2 | undefined;
  return {
    group,
    counts: {
      supports: layout.supports.length,
      implied: layout.supports.filter((s) => s.implied).length,
      spans: layout.spans,
      wires: layout.wires.length,
      templates: templates.length,
      yardBoxes: yardBoxes.length,
    },
    setCamera(camera, white = false) {
      wires?.setWhite(white);
      const at = { x: camera.x, y: camera.z };
      yards?.setCamera({ ...at, z: camera.y });
      if (last && Math.hypot(at.x - last.x, at.y - last.y) < recountM) return;
      last = at;
      place(at);
    },
  };
}

/** A support's model to the scene: across the line along its right, up, and along its heading. */
export function supportMatrix(s: Pick<PowerSupport, 'pos' | 'dir' | 'z0'>) {
  // Map (x, y) is three's (x, z); the model's z runs backward along the heading, keeping the
  // basis right-handed.
  return new Matrix4()
    .makeBasis(
      new Vector3(-s.dir.y, 0, s.dir.x),
      new Vector3(0, 1, 0),
      new Vector3(-s.dir.x, 0, -s.dir.y),
    )
    .setPosition(s.pos.x, s.z0, s.pos.y);
}
