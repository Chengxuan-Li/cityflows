import { Box3, Group, MeshLambertMaterial, Vector3, type BufferGeometry, type Mesh } from 'three';
import type { YardBox } from '../../../render/power-layout';
import { colours, farSupportM } from '../../../render3d/power';
import { distantSupportGeometry, supportGeometry } from '../../../render3d/power-towers';
import { wireMaterial, wireMesh } from '../../../render3d/power-wires';
import { buildYards, type PowerYards } from '../../../render3d/power-yard';
import { levelled, LiveTiles, shared, type Levelled } from '../levels';
import type { LayerTile, LayerViewModule } from '../types';
import { POWER, YARD_PARTS, type PowerExtra } from './tile';

/**
 * Tiled region, step 3: the `power` layer drawn (build.ts makes its tiles). Each support model
 * has one geometry at each level for every tile: the app's near model within `farSupportM`, its
 * far model out to `wiresM`, beyond that `distantSupportGeometry` (a pole nothing). The wires draw
 * as the app's (power-wires.ts, one material for every tile) and fade out over the last fifth of
 * `wiresM`; a tile wholly beyond it draws none. The yards as the app's (power-yard.ts), their
 * small parts near. All draw as street furniture in the drawn styles, as the app's power group.
 */

/** The wires' reach from the camera, and where the towers take their distant model (m). */
export const wiresM = 3000;

interface Model {
  near: BufferGeometry;
  far: BufferGeometry | null;
  distant: BufferGeometry | null;
}

interface PowerTileState {
  root: Group;
  supports: Levelled[];
  wires: Mesh | null;
  yards: PowerYards | undefined;
  box: Box3;
}

export const powerView: LayerViewModule = {
  name: POWER,
  grid: 'ground',
  create(ctx) {
    const models = new Map<string, Model>();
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
    const wires = wireMaterial();
    wires.uniforms.reachM!.value = wiresM;
    const live = new LiveTiles<PowerTileState>();
    const camera = new Vector3(),
      nearest = new Vector3();
    return {
      objects(tile: LayerTile) {
        const { origin } = tile;
        const extra = tile.extra as PowerExtra;
        const root = new Group();
        root.name = 'power';
        root.userData.styleRole = 'furniture';
        const supports: Levelled[] = [];
        extra.templates.forEach(({ key, model }, k) => {
          const set = tile.instances[`s${k}`];
          if (!set?.matrix) return;
          let m = models.get(key);
          if (!m) {
            // As power.ts: poles and tubular or solid towers have no far model.
            const plain =
              model.kind === 'pole' || model.structure === 'tubular' || model.structure === 'solid';
            const distant = distantSupportGeometry(model);
            m = {
              near: shared(supportGeometry(model, false)),
              far: plain ? null : shared(supportGeometry(model, true)),
              distant: distant && shared(distant),
            };
            models.set(key, m);
          }
          const set3 = levelled(
            [
              { geometry: m.near, untilM: farSupportM },
              { geometry: m.far ?? m.near, untilM: wiresM },
              { geometry: m.distant, untilM: Infinity },
            ],
            set.matrix.array,
            origin,
            material(model.structure),
            `power ${model.kind}`,
          );
          for (const mesh of set3.meshes) {
            mesh.castShadow = mesh.receiveShadow = true;
            root.add(mesh);
          }
          supports.push(set3);
        });
        let wireObject: Mesh | null = null;
        const w = tile.instances.wires;
        if (w?.wa && w.wb && w.wk && w.wo) {
          wireObject = wireMesh(
            {
              wa: w.wa.array as Float32Array,
              wb: w.wb.array as Float32Array,
              wk: w.wk.array as Float32Array,
              wo: w.wo.array as Float32Array,
            },
            wires,
          );
          wireObject.position.set(origin.x, 0, origin.z);
          wireObject.updateMatrix();
          root.add(wireObject);
        }
        let yards: PowerYards | undefined;
        const y = tile.instances.yards;
        if (y?.box && y.part && y.small) {
          const b = y.box.array,
            part = y.part.array,
            small = y.small.array;
          const middles = new Map<string, { x: number; y: number }>();
          const boxes: YardBox[] = [];
          for (let i = 0; i < part.length; i++) {
            const k = i * 8;
            const sx = small[i * 2]!,
              sy = small[i * 2 + 1]!;
            let middle: { x: number; y: number } | undefined;
            if (!Number.isNaN(sx)) {
              const id = `${sx},${sy}`;
              middle = middles.get(id);
              if (!middle) middles.set(id, (middle = { x: sx + origin.x, y: sy + origin.z }));
            }
            boxes.push({
              part: YARD_PARTS[part[i]!]!,
              x: b[k]! + origin.x,
              y: b[k + 1]! + origin.z,
              z0: b[k + 2]!,
              u: { x: b[k + 3]!, y: b[k + 4]! },
              w: b[k + 5]!,
              d: b[k + 6]!,
              h: b[k + 7]!,
              ...(middle && { small: middle }),
            });
          }
          yards = buildYards(boxes);
          if (yards) root.add(yards.group);
        }
        // Its square: the layer's tile side (2 km on a place's grid, z14 on the global one).
        const size = tile.tileM ?? 2000;
        const box = new Box3(
          new Vector3(origin.x, -Infinity, origin.z),
          new Vector3(origin.x + size, Infinity, origin.z + size),
        );
        live.add({ root, supports, wires: wireObject, yards, box });
        return [root];
      },
      frame() {
        camera.copy(ctx.camera.position);
        for (const tile of live.shown()) {
          for (const s of tile.supports) s.place(camera);
          if (tile.wires) {
            // The nearest point of its square, on the ground.
            const p = tile.box.clampPoint(camera, nearest);
            p.y = ctx.ground.at(p.x, p.z);
            tile.wires.visible = p.distanceTo(camera) < wiresM;
          }
          tile.yards?.setCamera({ x: camera.x, y: camera.z, z: camera.y });
        }
      },
      dispose() {
        for (const m of models.values()) for (const g of [m.near, m.far, m.distant]) g?.dispose();
        for (const m of materials.values()) m.dispose();
        wires.dispose();
      },
    };
  },
};

/** Tiled region, step 3: the power layer's views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [powerView];
