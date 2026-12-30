import {
  Box3,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
  type Texture,
  type Object3D,
} from 'three';
import type { RailGraph } from '../../../network/rail';
import type { TrainTimetable } from '../../../network/trains';
import { TILE_M } from '../../../render/focus';
import { catenaryZooms } from '../../../render/layers/catenary';
import { pixelScale, pointHalos } from '../../../render3d/airfield-lights';
import type { cityHeights } from '../../../render3d/heights';
import { buildPools } from '../../../render3d/lights';
import { displayRefreshS, Stations3D } from '../../../render3d/stations';
import { grain, sleeperBox, trackLod } from '../../../render3d/track-detail';
import { TramStops3D } from '../../../render3d/tram-stops';
import { toBufferGeometry } from '../../three-adapter';
import type { LayerTile, LayerView, LayerViewContext, LayerViewModule } from '../types';
import { liveBoard } from '../trains/boards';
import type { TransitExtra } from './parts';
import { atCorner, Materials, paintRadius, partObjects } from './parts-view';

/**
 * Tiled region, phase D: the transit layers' views (the tiled 3D view draws them). Each makes a
 * tile's objects as the app made them (parts-view.ts); per frame the near view shows the track
 * detail within its range (track-detail.ts `update`: chunks within 240 m, sleepers within 100 m),
 * the catenary from its zooms (catenary.ts `setZoom`), and the airport view sizes the airfield's
 * lights (`pixelScale`). The furniture made here stands on the view's ground (0 on a flat place;
 * the host makes a tile's objects once the heights under it are in).
 */

/** The heights the app's furniture classes read: the terrain's ground, as the view has it. */
const heightsOf = (ctx: LayerViewContext) => {
  const at = (x: number, y: number) => ctx.ground.at(x, y);
  return { terrain: { groundAt: at, surfaceAt: at } } as unknown as ReturnType<typeof cityHeights>;
};

/** Objects a view made, let go when the host drops their tile (their root leaves the scene). */
class Live<T extends { root: Object3D }> {
  private items: (T & { added?: boolean })[] = [];
  add(item: T) {
    this.items.push(item);
  }
  /** The items still in use; `drop` for each one let go. */
  each(drop?: (item: T) => void): T[] {
    this.items = this.items.filter((item) => {
      if (item.root.parent) item.added = true;
      else if (item.added) {
        drop?.(item);
        return false;
      }
      return true;
    });
    return this.items;
  }
  clear(drop?: (item: T) => void) {
    for (const item of this.items) drop?.(item);
    this.items = [];
  }
}

const zoomOf = (ctx: LayerViewContext, distance: number) =>
  ctx.renderer.domElement.clientHeight /
  (2 * Math.tan((ctx.camera.fov * Math.PI) / 360) * Math.max(distance, 1e-3));

/** `rail` and `airport`'s plain parts. */
function partsView(name: string): LayerViewModule {
  return {
    name,
    grid: 'ground',
    create(ctx) {
      const materials = new Materials();
      const halos = new Live<{ root: Object3D; mesh: ReturnType<typeof pointHalos> }>();
      return {
        objects(tile) {
          const extra = (tile.extra ?? {}) as TransitExtra;
          const out = partObjects(tile, extra.parts ?? [], materials);
          const lights = tile.instances.halos;
          if (lights?.cs) out.push(airfieldLights(tile, lights, extra, halos));
          return out;
        },
        frame() {
          const scale = pixelScale(ctx.camera, ctx.renderer.domElement.clientHeight);
          // TASK-577: after dark at the light's level (airfield-lights.ts `setLight`).
          const on = ctx.look.light?.airfieldLights ?? 0;
          for (const { root, mesh } of halos.each((h) => h.mesh.material.dispose())) {
            mesh.material.uniforms.pixelScale!.value = scale;
            setAirfieldLight(root, mesh, on);
          }
        },
        dispose() {
          materials.dispose();
          halos.clear((h) => h.mesh.material.dispose());
        },
      };
    },
  };
}

/** The airfield's lights at level `on` (airfield-lights.ts `setLight`), 0 by day. */
function setAirfieldLight(root: Object3D, halos: ReturnType<typeof pointHalos>, on: number) {
  const group = root.children[0]!;
  group.visible = on > 0;
  halos.material.uniforms.intensity!.value = 1.1 * on;
  const pools = group.getObjectByName('apron-floodlight-pools') as Mesh | undefined;
  if (pools) (pools.material as MeshBasicMaterial).opacity = 0.3 * on;
}

/** The airfield's lights (airfield-lights.ts `AirfieldLights3D`): halos and the stands' pools,
 * shown as the app shows them, after dark only (`setLight`: off by day). */
function airfieldLights(
  tile: LayerTile,
  set: LayerTile['instances'][string],
  extra: TransitExtra,
  live: Live<{ root: Object3D; mesh: ReturnType<typeof pointHalos> }>,
) {
  const cs = set.cs!.array,
    tints = set.t!.array;
  const count = cs.length / 4;
  const halos = pointHalos(count, 1.8);
  for (let i = 0; i < count; i++) {
    halos.centres.setXYZW(i, cs[i * 4]!, cs[i * 4 + 1]!, cs[i * 4 + 2]!, cs[i * 4 + 3]!);
    halos.tints.setXYZ(i, tints[i * 3]! / 255, tints[i * 3 + 1]! / 255, tints[i * 3 + 2]! / 255);
  }
  halos.geometry.instanceCount = count;
  halos.mesh.name = 'airfield-halos';
  atCorner(halos.mesh, tile);
  const group = new Group();
  group.name = 'airfield-lights';
  group.userData.styleRole = 'other';
  group.add(halos.mesh);
  if (extra.pools?.length) {
    const pools = buildPools(extra.pools);
    pools.name = 'apron-floodlight-pools';
    group.add(pools);
  }
  const root = new Group().add(group);
  // Off until the frame gives the light (by day).
  setAirfieldLight(root, halos, 0);
  root.userData.styleRole = 'other';
  live.add({ root, mesh: halos });
  return root;
}

interface Chunk {
  root: Object3D;
  group: Group;
  sleepers?: InstancedMesh;
  box: Box3;
}

/** `rail-near`: the track detail, the catenary, the crossings, the stations and tram stops. */
const nearView: LayerViewModule = {
  name: 'rail-near',
  grid: 'near',
  create(ctx) {
    const heights = heightsOf(ctx);
    const materials = new Materials();
    const detail = grain(new MeshLambertMaterial({ vertexColors: true }), 'track-detail');
    const sleeperMaterial = grain(new MeshLambertMaterial(), 'track-sleepers', 0.35);
    const chunks = new Live<Chunk>();
    const catenary = new Live<{ root: Object3D; supports: Object3D[]; wires: Object3D[] }>();
    const furniture = new Live<{
      root: Object3D;
      textures: Texture[];
      stations?: Stations3D;
    }>();
    const point = new Vector3();
    return {
      objects(tile) {
        const extra = (tile.extra ?? {}) as TransitExtra;
        const out = partObjects(tile, extra.parts ?? [], materials);
        for (const root of out) {
          const supports: Object3D[] = [],
            wires: Object3D[] = [];
          for (const o of root.children)
            if (o.name === 'catenary-masts' || o.name === 'catenary-beams') supports.push(o);
            else if (o.name === 'catenary-wires') wires.push(o);
          if (supports.length || wires.length) catenary.add({ root, supports, wires });
        }
        if (extra.chunks?.length) {
          const root = new Group();
          root.name = 'track-detail';
          root.userData.styleRole = 'rail';
          const half = (tile.tileM ?? TILE_M) / 2;
          const mid = { x: tile.origin.x + half, z: tile.origin.z + half };
          for (const c of extra.chunks) {
            const group = new Group();
            group.visible = false;
            const plain = tile.meshes[`d${c.n}`];
            if (plain) {
              const mesh = new Mesh(toBufferGeometry(plain), detail);
              mesh.name = 'track-detail-chunk';
              mesh.receiveShadow = true;
              mesh.raycast = () => {};
              group.add(atCorner(mesh, tile));
            }
            const set = tile.instances[`s${c.n}`];
            let sleepers: InstancedMesh | undefined;
            if (set?.p && extra.sleepers) {
              sleepers = sleeperMesh(set, extra.sleepers, mid, sleeperMaterial);
              group.add(sleepers);
            }
            root.add(group);
            chunks.add({
              root,
              group,
              sleepers,
              box: new Box3(new Vector3(...c.min), new Vector3(...c.max)),
            });
          }
          out.push(root);
        }
        if (extra.stations || extra.tramStops?.length) {
          const root = new Group();
          root.name = 'stations';
          root.userData.styleRole = 'station';
          const textures: Texture[] = [];
          let stations: Stations3D | undefined;
          if (extra.stations) {
            stations = new Stations3D(
              // Early Rhine-Main releases predate branding and raised slabs.
              {
                ...extra.stations.furniture,
                platforms: extra.stations.furniture.platforms.map((p) =>
                  p.brand ? p : { ...p, brand: 'db' },
                ),
                entrances: extra.stations.furniture.entrances.map((e) =>
                  e.brand ? e : { ...e, brand: 'db' },
                ),
              },
              {} as RailGraph,
              {} as TrainTimetable,
              heights,
            );
            const boards = extra.stations.boards;
            // TASK-578: the next real departures by the day's clock where the trains layer has
            // the board's platform; else the boards' text as of the build (prepare.ts
            // `BOARD_TIME_S`).
            const displays = new Map(
              extra.stations.furniture.platforms.flatMap((p) =>
                p.display ? [[p.platform, p.display] as const] : [],
              ),
            );
            stations.content = (platform, bucket) => {
              const d = displays.get(platform);
              return (
                (d && liveBoard(d.x, d.y, bucket * displayRefreshS)) ??
                boards[platform] ?? { header: 'Departures', rows: ['', '', ''] }
              );
            };
            litPanels([...stations.panels, ...stations.displays.map((d) => d.mesh)]);
            textures.push(...texturesOf(stations.group));
            root.add(stations.group);
          }
          if (extra.tramStops?.length) {
            const stops = new TramStops3D(
              extra.tramStops.map((s) => (s.brand ? s : { ...s, brand: 'vgf' })),
              heights,
            );
            litPanels(stops.panels);
            textures.push(...texturesOf(stops.group));
            root.add(stops.group);
          }
          furniture.add({ root, textures, stations });
          out.push(root);
        }
        return out;
      },
      frame(frame) {
        // track-detail.ts `update`: each chunk within its range of the camera, its sleepers
        // within theirs; the paint it replaces gives way where they stand.
        const eye = ctx.camera.position;
        let any = false;
        for (const c of chunks.each()) {
          const d = point.copy(eye).clamp(c.box.min, c.box.max).distanceTo(eye);
          c.group.visible = d < trackLod.rangeM;
          if (c.sleepers) c.sleepers.visible = d < trackLod.sleeperRangeM;
          any ||= c.group.visible && c.root.visible;
        }
        paintRadius.value = any ? trackLod.sleeperRangeM : 0;
        const zoom = zoomOf(ctx, frame.distance);
        for (const c of catenary.each()) {
          for (const o of c.supports) o.visible = zoom >= catenaryZooms.supports;
          for (const o of c.wires) o.visible = zoom >= catenaryZooms.wires;
        }
        const day = frame.dayTimeS;
        for (const f of furniture.each((f) => f.textures.forEach((t) => t.dispose())))
          if (day !== null && day !== undefined) f.stations?.update(day);
      },
      dispose() {
        materials.dispose();
        detail.dispose();
        sleeperMaterial.dispose();
        chunks.clear();
        catenary.clear();
        furniture.clear((f) => f.textures.forEach((t) => t.dispose()));
      },
    } satisfies LayerView;
  },
};

/** Illuminated name boards and screens stay lit after dark; other unlit faces are shaded. */
function litPanels(meshes: readonly Mesh[]) {
  for (const mesh of meshes)
    for (const material of [mesh.material].flat())
      if (material instanceof MeshBasicMaterial) material.userData.lit = true;
}

function texturesOf(group: Group) {
  const textures = new Set<Texture>();
  group.traverse((o) => {
    if (o instanceof Mesh) for (const m of [o.material].flat()) if (m.map) textures.add(m.map);
  });
  return textures;
}

/** A chunk's sleepers (track-detail.ts `build`): each placed, turned and sized by its look. */
function sleeperMesh(
  set: LayerTile['instances'][string],
  looks: NonNullable<TransitExtra['sleepers']>,
  mid: { x: number; z: number },
  material: MeshLambertMaterial,
) {
  const p = set.p!.array,
    a = set.a!.array,
    k = set.k!.array;
  const count = a.length;
  const mesh = new InstancedMesh(sleeperBox(), material, count);
  mesh.name = 'track-sleepers';
  mesh.receiveShadow = true;
  mesh.raycast = () => {};
  const matrix = new Matrix4(),
    rotation = new Quaternion(),
    up = new Vector3(0, 1, 0),
    at = new Vector3(),
    size = new Vector3();
  const colors = looks.map(([, , , hex]) => hex);
  for (let i = 0; i < count; i++) {
    const [w, h, l] = looks[k[i]!]!;
    at.set(mid.x + p[i * 3]! / 50, p[i * 3 + 1]! / 50, mid.z + p[i * 3 + 2]! / 50);
    rotation.setFromAxisAngle(up, a[i]! / 10_000);
    mesh.setMatrixAt(i, matrix.compose(at, rotation, size.set(w, h, l)));
    mesh.setColorAt(i, colorOf(colors[k[i]!]!));
  }
  mesh.computeBoundingSphere();
  return mesh;
}

const scratch = new Color();
const colorOf = (hex: number) => scratch.setHex(hex);

export const views: LayerViewModule[] = [partsView('rail'), nearView, partsView('airport')];
