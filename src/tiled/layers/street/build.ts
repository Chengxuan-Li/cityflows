import { BufferGeometry, InstancedMesh, Matrix4, Mesh, Object3D, Vector3 } from 'three';
import { walkWindows, type CSignal } from '../../../network';
import { placeBusStops } from '../../../render/bus-stops';
import { tileBox, type Focus } from '../../../render/focus';
import { movementLight, signalLight } from '../../../render/layers/signals';
import { walkLightAt, walkLightColor, walkSignalMarks } from '../../../render/layers/walkers';
import { placeDetailsNearSteps } from '../../../render/street';
import { style } from '../../../render/style';
import { BusStops3D } from '../../../render3d/bus-stops';
import { buildFootbridges } from '../../../render3d/footbridges';
import { buildBeacons } from '../../../render3d/markings';
import { signalLayout, signalMountM, signalRotationY } from '../../../render3d/signals';
import type { CreateCanvas } from '../../../render3d/stations';
import { finish } from '../../../render3d/steps';
import { buildStreet, signHeight } from '../../../render3d/street';
import { buildWalkSignals } from '../../../render3d/walkers';
import { NEAR_STEP_M } from '../../geometry3d';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { ByTile, cutTriangles, InstanceSets } from './instances';
import { lightPlan, Plans } from './plans';
import { FOOTBRIDGE_MESHES, type FootbridgesExtra, type StreetExtra } from './shared';

/**
 * Tiled region, phase D (street): the street layers' builders (bench/tiles-build-layers.ts runs
 * them), both on the near grid (500 m).
 *
 * `street`: a tile's street furniture as the scene's detail placement places it round the tile
 * (`placeDetailsNearSteps`, render/street.ts) and `buildStreet` builds it (lamps, curbs; the signs'
 * posts and faces placed as it places them), the Belisha beacons (`buildBeacons`), the traffic
 * signals (`signalLayout`, placed as scene.ts `addGround` places them, each lamp with its plan),
 * the walk signals (`buildWalkSignals`) and the bus stops (`BusStops3D` of `placeBusStops`); the
 * whole place's are built once and cut by the tile each instance stands in.
 *
 * `footbridges`: `buildFootbridges` on the whole place, its meshes cut by the tile each triangle's
 * middle lies in, its piers and posts by the tile each stands in.
 */

/** A canvas that draws nothing: the bus stops' plate is drawn on the page (D street-3). */
const noCanvas: CreateCanvas = (width, height) =>
  ({
    width,
    height,
    getContext: () => new Proxy({}, { get: () => () => undefined, set: () => true }),
  }) as unknown as HTMLCanvasElement;

const lightColour = (light: 'green' | 'amber' | 'red') =>
  light === 'green' ? style.signalGreen : light === 'amber' ? style.signalAmber : style.signalRed;

/** Where a signal's phases and their amber and all-red end, seconds into its cycle. */
function phaseBounds(signal: CSignal) {
  const bounds: number[] = [];
  let at = 0;
  for (const { durationS } of signal.phases) {
    bounds.push((at += durationS), (at += signal.amberS), (at += signal.allRedS));
  }
  return bounds;
}

interface StreetPrepared {
  /** The whole place as one focus: every tile placed as a part of it (D street-1). */
  focus: Focus;
  whole: ByTile;
  plans: Map<string, Plans>;
  bays: Map<string, BufferGeometry>;
}
const streetPrepared = new WeakMap<LayerBuildContext, StreetPrepared>();

function prepareStreet(ctx: LayerBuildContext): StreetPrepared {
  const { compiled: city, source, heights, origin, tileM } = ctx;
  const whole = new ByTile(origin, tileM);
  const plans = new Map<string, Plans>();
  const planOf = (key: string) => {
    let p = plans.get(key);
    if (!p) plans.set(key, (p = new Plans()));
    return p;
  };
  const keyOf = (m: Matrix4) =>
    `${Math.floor((m.elements[12]! - origin.x) / tileM)}_${Math.floor((m.elements[14]! - origin.y) / tileM)}`;

  // Belisha beacons (the UK theme's zebras only).
  const beacons = buildBeacons(city, source, heights).children as InstancedMesh[];
  if (beacons.length === 3) {
    whole.addMesh('beaconDark', beacons[0]!);
    whole.addMesh('beaconLight', beacons[1]!);
    whole.addMesh('beaconGlobes', beacons[2]!);
  }

  // Traffic signals: scene.ts `addGround`'s poles, arms, boxes and lamps.
  const layout = signalLayout(city, heights);
  const transform = new Object3D();
  for (const support of layout.supports) {
    transform.position.set(support.x, support.height + support.clearanceM / 2, support.y);
    transform.rotation.set(0, 0, 0);
    transform.scale.setScalar(1);
    transform.updateMatrix();
    whole.sets(keyOf(transform.matrix)).add('signalPoles', transform.matrix);
    const from = new Vector3(support.x, support.height + support.clearanceM, support.y);
    const to = new Vector3(support.end.x, support.end.height + support.clearanceM, support.end.y);
    const direction = to.clone().sub(from);
    if (direction.length() < 1e-6) continue;
    transform.position.copy(from).add(to).multiplyScalar(0.5);
    transform.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction.clone().normalize());
    transform.scale.set(0.12, direction.length(), 0.12);
    transform.updateMatrix();
    whole.sets(keyOf(transform.matrix)).add('signalArms', transform.matrix);
  }
  for (const head of layout.heads) {
    transform.position.set(head.x, head.height + signalMountM, head.y);
    transform.rotation.set(0, signalRotationY(head.heading), 0);
    transform.scale.setScalar(1);
    transform.updateMatrix();
    const key = keyOf(transform.matrix);
    const signal = city.nodes[head.node]!.signal!;
    const plan = lightPlan(signal.cycleS, signal.offsetS, phaseBounds(signal), (timeS) =>
      lightColour(movementLight(signal, signalLight(signal, head.node, timeS), head.movement)),
    );
    whole.sets(key).add('signalBoxes', transform.matrix);
    whole.sets(key).add('signalLamps', transform.matrix, { plan: planOf(key).add(plan) });
  }

  // Walk signals: their marks in `buildWalkSignals`'s order, for their links and nodes.
  const walk = buildWalkSignals(city, heights);
  const [walkPosts, walkHeads] = walk.group.children as InstancedMesh[];
  const marks = city.nodes.flatMap((node) =>
    node.signal ? walkSignalMarks(city, node).map((mark) => ({ ...mark, node: node.idx })) : [],
  );
  const m = new Matrix4();
  marks.forEach(({ link, node }, i) => {
    walkPosts!.getMatrixAt(i, m);
    const key = keyOf(m);
    whole.sets(key).add('walkPosts', m);
    const signal = city.nodes[node]!.signal!;
    const plan = lightPlan(
      signal.cycleS,
      signal.offsetS,
      [...phaseBounds(signal), ...walkWindows(signal, link).flat()],
      (timeS) => walkLightColor(walkLightAt(signal, link, timeS)),
    );
    walkHeads!.getMatrixAt(i, m);
    whole.sets(key).add('walkHeads', m, { plan: planOf(key).add(plan) });
  });

  // Bus stops: posts, plates, shelters (roof, legs, glass) and bays.
  const placements = city.transit ? placeBusStops(city, source) : [];
  const stops = new BusStops3D(placements, city, heights, noCanvas);
  const sheltered = placements.filter((p) => p.shelter).length;
  const kinds = [
    ...(placements.length ? ['busPosts', 'busPlates'] : []),
    ...(sheltered ? ['busRoofs', 'busLegs', 'busGlass'] : []),
  ];
  const instanced = stops.group.children.filter((c) => c instanceof InstancedMesh);
  instanced.forEach((mesh, k) => whole.addMesh(kinds[k]!, mesh));
  const bays = stops.bays.geometry.getAttribute('position')?.count
    ? cutTriangles(stops.bays.geometry, origin, tileM)
    : new Map<string, BufferGeometry>();

  const focus: Focus = {
    minX: origin.x,
    minY: origin.y,
    maxX: origin.x + ctx.cols * tileM,
    maxY: origin.y + ctx.rows * tileM,
    centre: { x: origin.x + (ctx.cols * tileM) / 2, y: origin.y + (ctx.rows * tileM) / 2 },
  };
  return { focus, whole, plans, bays };
}

function streetTile(ctx: LayerBuildContext, i: number, j: number): LayerTileContent | null {
  const prepared = streetPrepared.get(ctx);
  if (!prepared) throw new Error('street: not prepared');
  const { compiled: city, source, heights, origin } = ctx;
  const key = `${i}_${j}`;
  const own = tileBox(origin, i, j, ctx.tileM);
  const inOwn = (p: { x: number; y: number }) =>
    p.x >= own.minX && p.x < own.maxX && p.y >= own.minY && p.y < own.maxY;
  // As the scene's detail placement places them here, those standing in the tile (D street-1).
  const placed = finish(placeDetailsNearSteps(city, source, prepared.focus, own)).street;
  const lamps = placed.lamps.filter((lamp) => inOwn(lamp.pos));
  const signs = placed.signs.filter((sign) => inOwn(sign.pos));
  const curbs = placed.curbs.filter((curb) => {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of curb.points) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    return inOwn({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
  });
  const built = buildStreet({ ...placed, lamps, signs: [], curbs }, city, heights);

  const sets = prepared.whole.tiles.get(key) ?? new InstanceSets({ x: own.minX, z: own.minY });
  const m = new Matrix4();
  const [poles, heads] = built.lamps.children as InstancedMesh[];
  for (let n = 0; n < lamps.length; n++) {
    poles!.getMatrixAt(n, m);
    sets.add('lampPoles', m);
    heads!.getMatrixAt(n, m);
    sets.add('lampHeads', m);
  }
  // The signs as `buildStreetSteps` places their posts and faces; the faces' kinds by their rules.
  const signKinds: string[] = [];
  const transform = new Object3D();
  for (const sign of signs) {
    const base = signHeight(sign, city, heights);
    transform.position.set(sign.pos.x, base + 1.4, sign.pos.y);
    transform.rotation.set(0, 0, 0);
    transform.updateMatrix();
    sets.add('signPosts', transform.matrix);
    const rules = sign.rules.join('|');
    let k = signKinds.indexOf(rules);
    if (k < 0) k = signKinds.push(rules) - 1;
    transform.position.set(sign.pos.x, base + 2.5, sign.pos.y);
    transform.rotation.set(0, -sign.heading - Math.PI / 2, 0);
    transform.updateMatrix();
    sets.add('signFaces', transform.matrix, { k });
  }

  const meshes: NonNullable<LayerTileContent['meshes']> = {};
  const curbGeometry = (built.curbs as Mesh).geometry;
  if (curbGeometry.getAttribute('position')?.count) meshes.curbs = curbGeometry;
  const bays = prepared.bays.get(key);
  if (bays) meshes.busBays = bays;
  for (const object of [poles!, heads!]) object.geometry.dispose();

  const plans = prepared.plans.get(key);
  if (!sets.count && !Object.keys(meshes).length) return null;
  const extra: StreetExtra = {
    theme: placed.theme,
    signKinds,
    plans: plans?.list ?? [],
  };
  return { meshes, instances: sets.content(), extra };
}

interface FootbridgesPrepared {
  meshes: Map<
    string,
    Partial<Record<(typeof FOOTBRIDGE_MESHES)[number] | 'bankCut', BufferGeometry>>
  >;
  whole: ByTile;
  extra: FootbridgesExtra;
}
const footbridgesPrepared = new WeakMap<LayerBuildContext, FootbridgesPrepared>();

function prepareFootbridges(ctx: LayerBuildContext): FootbridgesPrepared {
  const { compiled: city, source, heights, origin, tileM } = ctx;
  const built = buildFootbridges(city, source, heights);
  const plain = built.group.children.filter(
    (c): c is Mesh => c instanceof Mesh && !(c instanceof InstancedMesh),
  );
  const instanced = built.group.children.filter((c) => c instanceof InstancedMesh);
  const footprint = plain.find((c) => c.name === 'bank cut footprint');
  const kept = plain.filter((c) => c !== footprint);
  const meshes: FootbridgesPrepared['meshes'] = new Map();
  // TASK-519: the bank paths' cuts, where the ground is opened (a stencil mark, as the water's).
  if (footprint)
    for (const [key, g] of cutTriangles(footprint.geometry, origin, tileM)) {
      let entry = meshes.get(key);
      if (!entry) meshes.set(key, (entry = {}));
      entry.bankCut = g;
    }
  const look = (o: Mesh) => ({
    color: (o.material as unknown as { color: { getHex(): number } }).color.getHex(),
    cast: o.castShadow,
    receive: o.receiveShadow,
  });
  const extra: FootbridgesExtra = { looks: {}, counts: built.counts };
  FOOTBRIDGE_MESHES.forEach((name, k) => {
    const mesh = kept[k];
    if (!mesh) return;
    extra.looks[name] = look(mesh);
    for (const [key, g] of cutTriangles(mesh.geometry, origin, tileM)) {
      let entry = meshes.get(key);
      if (!entry) meshes.set(key, (entry = {}));
      entry[name] = g;
    }
  });
  const whole = new ByTile(origin, tileM);
  (['piers', 'posts'] as const).forEach((name, k) => {
    const mesh = instanced[k];
    if (!mesh) return;
    extra.looks[name] = look(mesh);
    whole.addMesh(name, mesh);
  });
  return { meshes, whole, extra };
}

function footbridgesTile(ctx: LayerBuildContext, i: number, j: number): LayerTileContent | null {
  const prepared = footbridgesPrepared.get(ctx);
  if (!prepared) throw new Error('footbridges: not prepared');
  const key = `${i}_${j}`;
  const meshes = prepared.meshes.get(key) ?? {};
  const sets = prepared.whole.tiles.get(key);
  if (!sets?.count && !Object.keys(meshes).length) return null;
  return {
    meshes,
    instances: sets?.content() ?? {},
    extra: { looks: prepared.extra.looks },
  };
}

/** Tiled region, phase D: the street layers' builders (bench/tiles-build-layers.ts runs them). */
export const builders: LayerBuilder[] = [
  {
    name: 'street',
    grid: 'near',
    // TASK-731: stored by steps (geometry3d.ts `NEAR_STEP_M`, format 3 files).
    format: 2,
    stepM: NEAR_STEP_M,
    prepare(ctx) {
      streetPrepared.set(ctx, prepareStreet(ctx));
    },
    tile: streetTile,
  },
  {
    name: 'footbridges',
    grid: 'near',
    // TASK-731: stored by steps (geometry3d.ts `NEAR_STEP_M`, format 3 files).
    format: 2,
    stepM: NEAR_STEP_M,
    prepare(ctx) {
      const prepared = prepareFootbridges(ctx);
      footbridgesPrepared.set(ctx, prepared);
      console.info(`footbridges: ${JSON.stringify(prepared.extra.counts)}`);
    },
    tile: footbridgesTile,
  },
];
