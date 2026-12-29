import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  SphereGeometry,
  type Material,
  type Object3D,
} from 'three';
import type { CompiledCity } from '../../../network';
import type { BusStopPlacement } from '../../../render/bus-stops';
import type { MarkingThemeId } from '../../../schema';
import { BusStops3D } from '../../../render3d/bus-stops';
import { buildFarLamps, FAR_LAMP_STRIDE } from '../../../render3d/far-lights';
import type { cityHeights } from '../../../render3d/heights';
import { buildStreet } from '../../../render3d/street';
import { buildWalkSignals } from '../../../render3d/walkers';
import { groundFootprint } from '../../../render3d/water';
import { kerbBanks } from '../../snow-banks';
import { toBufferGeometry } from '../../three-adapter';
import { wetLamps } from '../../wet-lamps';
import type { LayerTile, LayerView, LayerViewModule, StyleRole } from '../types';
import { instancedFrom, type InstanceAttributes } from './instances';
import { planColour, type LightPlan } from './plans';
import { FOOTBRIDGE_MESHES, type FootbridgesExtra, type StreetExtra } from './shared';

/**
 * Tiled region, phase D (street): the street layers' views. The things' prototypes and materials
 * are the app's own, made here once: `buildStreet` of no furniture (the lamps' poles and heads,
 * the signs' posts, the curbs) and of one sign of each kind (its face, drawn on a canvas),
 * `buildWalkSignals` of no signals, `BusStops3D` of one sheltered stop (its plate drawn on a
 * canvas); the traffic signals' and beacons' are scene.ts `addGround`'s and markings.ts
 * `buildBeacons`'s, which make theirs inline. Roots tagged and shadows set as the scene does.
 */

type Proto = { geometry: BufferGeometry; material: Material };

/** A city and heights under which every road is level at 0: the app's builders asked for things
 * at no place, for their prototypes. */
const noCity = { roads: [{}], nodes: [], walk: { links: [] } } as unknown as CompiledCity;
const noHeights = { roads: [{ lengthM: 1 }] } as unknown as ReturnType<typeof cityHeights>;
const noStreet = (theme: MarkingThemeId, signs: string[] = []) =>
  ({
    theme,
    lamps: [],
    signs: signs.map((rules) => ({
      road: 0,
      pos: { x: 0, y: 0 },
      heading: 0,
      rules: rules.split('|'),
    })),
    curbs: [],
    counts: {},
  }) as unknown as Parameters<typeof buildStreet>[0];

const protoOf = (mesh: Mesh): Proto => ({
  geometry: mesh.geometry,
  material: mesh.material as Material,
});

function streetProtos() {
  const built = buildStreet(noStreet('de'), noCity, noHeights);
  const [poles, heads] = built.lamps.children as InstancedMesh[];
  const [posts] = built.signs.children as InstancedMesh[];
  // scene.ts `addGround`: the signals' poles, arms, boxes and lamps.
  const signalLamps = new MeshBasicMaterial();
  signalLamps.userData.lit = true;
  // markings.ts `buildBeacons`.
  const band = new CylinderGeometry(0.06, 0.06, 0.3, 10);
  const walk = buildWalkSignals(noCity, noHeights);
  const [walkPosts, walkHeads] = walk.group.children as InstancedMesh[];
  // A bus stop with a shelter: its posts, plates, roofs, legs and glass, in the order it adds them.
  const shelter = { x: 0, y: 0, heading: 0, length: 3.4, width: 1.4 };
  const stop: BusStopPlacement = {
    stop: 0,
    road: 0,
    layer: 0,
    pos: { x: 0, y: 0 },
    heading: 0,
    side: 1,
    sign: { x: 0, y: 0 },
    shelter,
    bay: null,
  };
  const stops = new BusStops3D([stop], noCity, noHeights);
  const bus = stops.group.children.filter((c) => c instanceof InstancedMesh);
  const [busPosts, busPlates, busRoofs, busLegs, busGlass] = bus;
  return {
    lampPoles: protoOf(poles!),
    lampHeads: protoOf(heads!),
    signPosts: protoOf(posts!),
    curbs: built.curbs.material as Material,
    beaconDark: { geometry: band, material: new MeshLambertMaterial({ color: 0x1c1c1c }) },
    beaconLight: { geometry: band, material: new MeshLambertMaterial({ color: 0xf4f4f0 }) },
    beaconGlobes: {
      geometry: new SphereGeometry(0.18, 16, 12),
      material: new MeshLambertMaterial({
        color: 0xf5a623,
        emissive: 0xf5a623,
        emissiveIntensity: 0.6,
      }),
    },
    signalPoles: {
      geometry: new BoxGeometry(0.15, 6, 0.15),
      material: new MeshLambertMaterial({ color: 0x637773 }),
    },
    signalArms: {
      geometry: new BoxGeometry(1, 1, 1),
      material: new MeshLambertMaterial({ color: 0x637773 }),
    },
    signalBoxes: {
      geometry: new BoxGeometry(0.55, 0.95, 0.4),
      material: new MeshLambertMaterial({ color: 0x344843 }),
    },
    signalLamps: {
      geometry: new PlaneGeometry(0.32, 0.32).translate(0, 0, 0.205),
      material: signalLamps,
    },
    walkPosts: protoOf(walkPosts!),
    walkHeads: protoOf(walkHeads!),
    busPosts: protoOf(busPosts!),
    busPlates: protoOf(busPlates!),
    busRoofs: protoOf(busRoofs!),
    busLegs: protoOf(busLegs!),
    busGlass: protoOf(busGlass!),
    busBays: stops.bays.material as Material,
  };
}
type StreetProtos = ReturnType<typeof streetProtos>;

/** A light set's plans and instances, recoloured on the page's clock. */
interface Lights {
  mesh: InstancedMesh;
  plans: LightPlan[];
  plan: ArrayLike<number>;
  colours: Int32Array;
}

const color = new Color();
function recolour(lights: Lights, timeS: number) {
  let changed = false;
  for (let i = 0; i < lights.colours.length; i++) {
    const c = planColour(lights.plans[lights.plan[i]!]!, timeS);
    if (c === lights.colours[i]) continue;
    lights.colours[i] = c;
    lights.mesh.setColorAt(i, color.setHex(c));
    changed = true;
  }
  if (changed && lights.mesh.instanceColor) lights.mesh.instanceColor.needsUpdate = true;
}

/** TASK-577: a tile's lamps as far-lights.ts's points (x, ground, z and height, from the tile's
 * corner): each head stands at the ground plus the lamp's height, its pole halfway up. */
function lampPoints(tile: LayerTile) {
  const poles = tile.instances.lampPoles?.p?.array,
    heads = tile.instances.lampHeads?.p?.array;
  if (!poles || !heads || poles.length !== heads.length) return null;
  const points = new Float32Array((poles.length / 3) * FAR_LAMP_STRIDE);
  for (let i = 0; i < poles.length / 3; i++) {
    const top = heads[3 * i + 1]!,
      height = 2 * (top - poles[3 * i + 1]!);
    points.set([heads[3 * i]!, top - height, heads[3 * i + 2]!, height], i * FAR_LAMP_STRIDE);
  }
  return points;
}

const tag = <T extends Object3D>(object: T, role: StyleRole): T => {
  object.userData.styleRole = role;
  return object;
};

function placedMesh(tile: LayerTile, name: string, material: Material) {
  const mesh = new Mesh(toBufferGeometry(tile.meshes[name]!), material);
  mesh.position.set(tile.origin.x, 0, tile.origin.z);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.raycast = () => {};
  return mesh;
}

const streetView: LayerViewModule = {
  name: 'street',
  grid: 'near',
  create(ctx): LayerView {
    let protos: StreetProtos | undefined;
    /** Each theme's sign faces by kind (`buildStreet` of one sign of each). */
    const faces = new Map<string, Proto>();
    const faceOf = (theme: MarkingThemeId, kind: string): Proto => {
      const key = `${theme}:${kind}`;
      let face = faces.get(key);
      if (!face) {
        const built = buildStreet(noStreet(theme, [kind]), noCity, noHeights);
        face = protoOf(built.signs.children[1] as InstancedMesh);
        faces.set(key, face);
        for (const o of [built.lamps, built.signs.children[0]!, built.curbs])
          o.traverse((c) => (c as Mesh).geometry?.dispose());
      }
      return face;
    };
    const lights = new Set<Lights>();
    /** TASK-577: each tile's lamps lit at night (far-lights.ts: a pool on the ground and a halo
     * each, two draws a tile), and the level they were last set to. */
    const lamps = new Set<ReturnType<typeof buildFarLamps>>();
    let lampLevel = -1;
    let lastS = -Infinity;
    // The simulation's clock, so the lamps are in step with the cars (the page's before the first
    // snapshot).
    let simS: number | null = null;
    const timeS = () => simS ?? ctx.time.value;

    return {
      objects(tile) {
        protos ??= streetProtos();
        const p = protos;
        const extra = tile.extra as StreetExtra;
        const sets = tile.instances;
        const make = (name: string, proto: Proto, set: InstanceAttributes = sets[name]!) =>
          instancedFrom(set, proto.geometry.clone(), proto.material, tile.origin);
        const objects: Object3D[] = [];

        // The street furniture (scene.ts: the street group, 'furniture'; no shadows but the
        // beacons').
        const furniture = new Group();
        for (const name of ['lampPoles', 'lampHeads', 'signPosts'] as const)
          if (sets[name]) furniture.add(make(name, p[name]));
        const signFaces = sets.signFaces;
        if (signFaces) {
          // One mesh a kind, as `buildStreetSteps` makes them.
          const k = signFaces.k!.array;
          extra.signKinds.forEach((kind, n) => {
            const pick = (a: { array: ArrayLike<number>; itemSize: number }) => {
              const values: number[] = [];
              for (let i = 0; i < k.length; i++)
                if (k[i] === n)
                  for (let c = 0; c < a.itemSize; c++) values.push(a.array[i * a.itemSize + c]!);
              return values;
            };
            const set: InstanceAttributes = {
              p: { array: Float32Array.from(pick(signFaces.p!)), itemSize: 3 },
              q: { array: Int16Array.from(pick(signFaces.q!)), itemSize: 4 },
            };
            if (set.p!.array.length)
              furniture.add(make('signFaces', faceOf(extra.theme, kind), set));
          });
        }
        for (const name of ['beaconDark', 'beaconLight', 'beaconGlobes'] as const)
          if (sets[name]) {
            const mesh = make(name, p[name]);
            mesh.castShadow = true;
            furniture.add(mesh);
          }
        if (furniture.children.length) objects.push(tag(furniture, 'furniture'));
        const points = lampPoints(tile);
        if (points?.length) {
          const lit = buildFarLamps(points, () => undefined);
          lit.mesh.position.set(tile.origin.x, 0, tile.origin.z);
          lit.mesh.updateMatrixWorld(true);
          lit.setLevel(Math.max(0, lampLevel), true);
          lamps.add(lit);
          // TASK-595: mirrored in wet paving after dark (wet-lamps.ts).
          const unmirror = wetLamps.add(points, tile.origin.x, tile.origin.z);
          // Let go with its tile (the host disposes the geometries; this disposes the rest once).
          (lit.mesh.children[0] as Mesh).geometry.addEventListener('dispose', () => {
            unmirror();
            if (lamps.delete(lit)) lit.dispose();
          });
          objects.push(tag(lit.mesh, 'other'));
        }
        // The curbs: drawn as walks (style-pass.ts `elementOf`: the kerb's colour).
        if (tile.meshes.curbs) objects.push(tag(placedMesh(tile, 'curbs', p.curbs), 'walk'));
        // TASK-716: the snow banks along them (snow-banks.ts), hidden and empty until snow lies.
        const banks = kerbBanks.add(tile.meshes.curbs, tile.origin);
        if (banks) objects.push(banks);

        // Traffic signals and walk signals (scene.ts: no part, 'other'); posts, arms and boxes
        // cast shadows.
        const signals = new Group();
        for (const name of ['signalPoles', 'signalArms', 'signalBoxes', 'walkPosts'] as const)
          if (sets[name]) {
            const mesh = make(name, p[name]);
            mesh.castShadow = true;
            signals.add(mesh);
          }
        for (const name of ['signalLamps', 'walkHeads'] as const) {
          const set = sets[name];
          if (!set) continue;
          const mesh = make(name, p[name]);
          const entry: Lights = {
            mesh,
            plans: extra.plans,
            plan: set.plan!.array,
            colours: new Int32Array(mesh.count).fill(-1),
          };
          recolour(entry, timeS());
          lights.add(entry);
          mesh.addEventListener('dispose', () => lights.delete(entry));
          signals.add(mesh);
        }
        if (signals.children.length) objects.push(tag(signals, 'other'));

        // Bus stops (scene.ts: no part, 'other'; no shadows).
        const bus = new Group();
        if (tile.meshes.busBays) bus.add(placedMesh(tile, 'busBays', p.busBays));
        for (const name of ['busPosts', 'busPlates', 'busRoofs', 'busLegs', 'busGlass'] as const)
          if (sets[name]) bus.add(make(name, p[name]));
        if (bus.children.length) objects.push(tag(bus, 'other'));
        return objects;
      },
      frame(frame) {
        // TASK-577: the lamps at the light's level (scene.ts `lightStreet`, far lamps' `setLevel`).
        const level = ctx.look.light?.lamps ?? 0;
        if (level !== lampLevel) {
          lampLevel = level;
          if (protos) (protos.lampHeads.material as MeshLambertMaterial).emissiveIntensity = level;
          for (const lit of lamps) lit.setLevel(level, true);
        }
        // TASK-716: the kerb banks round the target, at the weather's amount.
        kerbBanks.frame(frame.target);
        simS = frame.simTimeS;
        const now = timeS();
        // The lamps change at whole seconds at the soonest (amber is 3 s): four looks a second.
        if (Math.abs(now - lastS) < 0.25) return;
        lastS = now;
        for (const entry of lights) if (entry.mesh.parent?.visible) recolour(entry, now);
      },
      dispose() {
        lights.clear();
      },
    };
  },
};

const footbridgesView: LayerViewModule = {
  name: 'footbridges',
  grid: 'near',
  create(): LayerView {
    const materials = new Map<string, Material>();
    const box = new BoxGeometry(1, 1, 1);
    const lambert = (color: number, side?: typeof DoubleSide) => {
      const key = `${color}:${side ?? ''}`;
      let m = materials.get(key);
      if (!m)
        materials.set(
          key,
          (m = new MeshLambertMaterial(side === undefined ? { color } : { color, side })),
        );
      return m;
    };
    return {
      objects(tile) {
        const { looks } = tile.extra as FootbridgesExtra;
        // buildFootbridgesSteps: the deck, rails and canopy two-sided, the piers and posts boxes;
        // the group drawn as decks ('deck').
        const group = new Group();
        for (const name of FOOTBRIDGE_MESHES) {
          const look = looks[name];
          if (!tile.meshes[name] || !look) continue;
          const mesh = placedMesh(tile, name, lambert(look.color, DoubleSide));
          mesh.castShadow = look.cast;
          mesh.receiveShadow = look.receive;
          group.add(mesh);
        }
        for (const name of ['piers', 'posts']) {
          const look = looks[name];
          const set = tile.instances[name];
          if (!set || !look) continue;
          const mesh = instancedFrom(set, box.clone(), lambert(look.color), tile.origin);
          mesh.castShadow = look.cast;
          mesh.receiveShadow = look.receive;
          group.add(mesh);
        }
        const objects: Object3D[] = [];
        if (group.children.length) objects.push(tag(group, 'deck'));
        // TASK-519: the bank paths' cuts, the ground opened over them (water.ts's stencil mark).
        if (tile.meshes.bankCut) {
          const cut = groundFootprint(toBufferGeometry(tile.meshes.bankCut));
          cut.position.set(tile.origin.x, 0, tile.origin.z);
          cut.updateMatrix();
          cut.matrixAutoUpdate = false;
          cut.raycast = () => {};
          objects.push(tag(cut, 'other'));
        }
        return objects;
      },
      dispose() {
        for (const m of materials.values()) m.dispose();
        box.dispose();
      },
    };
  },
};

/** Tiled region, phase D: the street layers' views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [streetView, footbridgesView];
