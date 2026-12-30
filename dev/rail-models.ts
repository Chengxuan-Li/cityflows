import '@fontsource/arimo/latin-700.css';
import '@fontsource/arimo/latin-ext-700.css';
import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  carFlags,
  bodyGeometry,
  bodyMaterial,
  carState,
  farGeometry,
  formationOf,
  gearGeometry,
  gearMaterial,
  gearSlots,
} from '../src/render3d/train-kit';
import { TrainAtlas } from '../src/render3d/train-atlas';
import {
  frankfurtBrands,
  trainVariants,
  type TrainVariantId,
} from '../src/render3d/train-variants';

/** The rail models by themselves (TASK-740), for judging and screenshots:
 * `?variant=ice&cars=8&pitch=25&view=front|side|top|rear|quarter|close|medium|distant|buffers|bogie|door|platform&brand=generic&night=1&far=1&selected=1&line=S8&to=Wiesbaden`. The camera
 * orbits. `window.railModelsReady` is set after the first frame. */
const query = new URLSearchParams(location.search);
const id = (query.get('variant') ?? 'sbahn') as TrainVariantId;
const cars = Number(query.get('cars') ?? 4);
const pitch = Number(query.get('pitch') ?? 25);
const view = query.get('view') ?? 'quarter';
const night = query.has('night');
const variant = trainVariants[id];
if (!variant) throw new Error(`No variant ${id}: ${Object.keys(trainVariants).join(', ')}`);

const scene = new Scene();
scene.background = new Color(night ? 0x10151f : 0xcfd8dd);
scene.add(new AmbientLight(0xffffff, night ? 0.25 : 1.6));
const sun = new DirectionalLight(0xffffff, night ? 0.1 : 2.4);
sun.position.set(30, 60, 45);
scene.add(sun);
const track = new Group();
const box = (l: number, h: number, w: number, y: number, z: number, color: number) => {
  const mesh = new Mesh(new BoxGeometry(l, h, w), new MeshLambertMaterial({ color }));
  mesh.position.set(-(cars * pitch) / 2, y, z);
  track.add(mesh);
};
const length = cars * pitch + 60;
box(length, 0.2, 60, -0.45, 0, 0x9aa58c);
box(length, 0.2, 3.4, -0.28, 0, 0x8a857c);
for (const z of [-0.75, 0.75]) box(length, 0.16, 0.07, -0.08, z, 0x6b6460);
scene.add(track);

const formation = formationOf(variant);
const atlas = new TrainAtlas();
const samples: Partial<Record<TrainVariantId, [string, string]>> = {
  ice: ['ICE', 'Frankfurt Hbf'],
  intercity: ['IC', 'Hamburg Hbf'],
  sbahn: ['S8', 'Wiesbaden Hbf'],
  doubledeck: ['RE50', 'Fulda'],
  tram: ['17', 'Rebstockbad'],
  stadtbahn: ['U5', 'Preungesheim'],
  nightjet: ['NJ', 'Wien Hbf'],
  flixtrain: ['FLX', 'Berlin Hbf'],
  hlb: ['RE99', 'Siegen'],
  vias: ['RB10', 'Neuwied'],
};
const display = atlas.display(
  query.get('line') ?? samples[id]?.[0] ?? null,
  query.get('to') ?? samples[id]?.[1] ?? null,
);
const material = bodyMaterial(
  variant,
  { value: night ? 1 : 0 },
  atlas,
  query.get('brand') === 'generic' ? undefined : frankfurtBrands,
);
if (night) material.defines = { CABIN_LIGHTS: '' };
const body = new InstancedMesh(
  query.has('far') ? farGeometry(variant) : bodyGeometry(variant),
  material,
  cars,
);
const gear = new InstancedMesh(gearGeometry(variant), gearMaterial(), cars);
const car = new Float32Array(cars * 4),
  gears = new Float32Array(8),
  gear0 = new Float32Array(cars * 4),
  gear1 = new Float32Array(cars * 4);
for (let j = 0; j < cars; j++) {
  const turn = carState(
    formation,
    cars,
    j,
    pitch - 0.7,
    false,
    query.has('selected'),
    car,
    j * 4,
    gears,
    0,
  );
  if (!query.has('far')) car[4 * j + 1]! += 4 * display;
  if (query.has('far')) car[4 * j + 2] = car[4 * j + 2]! & ~(carFlags.cabFront | carFlags.cabRear);
  gear0.set(gears.subarray(0, 4), j * 4);
  gear1.set(gears.subarray(4, 8), j * 4);
  const m = new Matrix4().makeRotationY(turn ? Math.PI : 0);
  m.setPosition(-pitch * (j + 0.5) + gears[gearSlots.bodyOffset]! * (turn ? -1 : 1), 0, 0);
  body.setMatrixAt(j, m);
  gear.setMatrixAt(j, m);
}
body.geometry.setAttribute('aCar', new InstancedBufferAttribute(car, 4));
gear.geometry.setAttribute('aGear0', new InstancedBufferAttribute(gear0, 4));
gear.geometry.setAttribute('aGear1', new InstancedBufferAttribute(gear1, 4));
body.frustumCulled = gear.frustumCulled = false;
scene.add(body);
if (!query.has('far')) scene.add(gear);

const canvas = document.querySelector('canvas')!;
const renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
const camera = new PerspectiveCamera(
  view === 'close' || view === 'buffers' ? 52 : 32,
  1,
  0.1,
  2000,
);
const total = cars * pitch;
const tip = variant.formation.first === 'loco' ? -4.9 : -0.35;
// Measured from the leading end, two metres above the rail.
const atDistance = (m: number, x: number, y: number, z: number) =>
  new Vector3(x, y, z).setLength(m).add(new Vector3(tip, 2, 0));
const last = new Matrix4();
body.getMatrixAt(cars - 1, last);
const rearTip = last.elements[12]! - car[4 * (cars - 1)]!;
const poses: Record<string, [Vector3, Vector3]> = {
  buffers: [new Vector3(rearTip - 4.4, 1.6, 2.4), new Vector3(rearTip + 0.28, 1.96, 0)],
  close: [atDistance(5, 3.65, 0.25, 3.4), new Vector3(tip - 1.15, 2.08, 0)],
  bogie: [new Vector3(tip - 4.8, 1.35, 6.45), new Vector3(tip - 4.8, 1.49, 0)],
  door: [new Vector3(-pitch + 3.15, 2.1, 6.475), new Vector3(-pitch + 3.15, 2.05, 0)],
  platform: [new Vector3(tip - 7, 1.8, 6.45), new Vector3(tip - 6, 1.94, 0)],
  medium: [atDistance(30, 12, 3.2, 27), new Vector3(-10, 1.98, 0)],
  distant: [atDistance(150, 22, 29, 145), new Vector3(-Math.min(62, total / 2), 1.9, 0)],
  quarter: [new Vector3(15, 5.5, 14), new Vector3(-7, 1.9, 0)],
  front: [new Vector3(17, 2.6, 0.01), new Vector3(0, 2.1, 0)],
  rear: [new Vector3(-total - 15, 5.5, 14), new Vector3(-total + 7, 1.9, 0)],
  side: [new Vector3(-pitch, 2.4, 46), new Vector3(-pitch, 2.2, 0)],
  top: [new Vector3(-pitch, 38, 12), new Vector3(-pitch, 3, 0)],
  train: [new Vector3(40, 26, 60), new Vector3(-total / 3, 0, 0)],
};
const [eye, target] = poses[view] ?? poses.quarter!;
camera.position.copy(eye);
const controls = new OrbitControls(camera, canvas);
controls.target.copy(target);
controls.update();
const triangles = body.geometry.index!.count / 3;
document.title = `${variant.id}: ${triangles} body + ${gear.geometry.index!.count / 3} gear triangles`;
renderer.setAnimationLoop(() => {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (canvas.width !== w || canvas.height !== h) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  renderer.render(scene, camera);
  (window as { railModelsReady?: boolean }).railModelsReady = document.fonts.status === 'loaded';
});
