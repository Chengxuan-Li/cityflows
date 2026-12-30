/** The rules panel on the bundled Freiburg, with the map's own buildings and nothing fetched
 * (`npm run dev`, then /bench/earth-rules.html). The address takes `?rules=` with what
 * `encodeRules` writes, or `country=DE&subdivision=DE-BW`, `at=x,z,towards x,towards z,height`, and `bare`
 * for a picture without the panel. */
import {
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  Color,
  Group,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  frameOf,
  tileAt,
  type BuildReply,
  type Rules,
  type TileBuilt,
} from '../src/earth/contract';
import { changedBetween, type TileFeatures } from '../src/earth/contract';
import { materialOf } from '../src/earth/page/materials';
import { current, decodeRules } from '../src/earth/rules';
import { mountRulesPanel } from '../src/earth/rules/panel';
import { rulesFor } from '../src/earth/rules/regional';
import type { City } from '../src/schema';

const query = new URLSearchParams(location.search);
const time = document.getElementById('time')!;
document.body.toggleAttribute('data-bare', query.has('bare'));

const scene = new Scene();
scene.background = new Color('#dfe8f0');
scene.add(new HemisphereLight('#ffffff', '#b9b2a4', 1.9));
const sun = new DirectionalLight('#fff4e2', 2.4);
sun.position.set(-0.5, 0.85, 0.8);
const ground = new Mesh(
  new PlaneGeometry(8000, 8000).rotateX(-Math.PI / 2),
  new MeshLambertMaterial({ color: '#d5d3cb' }),
);
const town = new Group();
scene.add(sun, ground, town);
const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
document.body.prepend(renderer.domElement);
const camera = new PerspectiveCamera(45, 1, 1, 6000);
const [x = -60, z = 160, tx = -60, tz = 0, y = 70] = (query.get('at') ?? '')
  .split(',')
  .filter(Boolean)
  .map(Number);
camera.position.set(x, y, z);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(tx, 8, tz);
controls.maxPolarAngle = 1.5;
const paint = () => renderer.render(scene, camera);
controls.addEventListener('change', paint);
function fit() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  paint();
}
addEventListener('resize', fit);

const response = await fetch('/fixtures/projects/freiburg.cityflows.json');
const { city } = (await response.json()) as { city: City };
const { lon, lat } = city.geo!.origin!;
const tile = tileAt(lon, lat);
const features: TileFeatures = {
  ...{ tile, frame: { ...frameOf(tile), lon, lat }, country: 'DE', subdivision: 'DE-BW' },
  ...{ source: 'overture', release: 'bundled' },
  features: city.context!.features.filter(
    (f) => f.kind === 'area' && (f.class === 'building' || f.class === 'landuse') && f.ref,
  ),
};

let before: TileBuilt | undefined;
function show(built: TileBuilt) {
  for (const mesh of town.children as Mesh[]) mesh.geometry.dispose();
  town.clear();
  for (const { material, positions, normals, colours, index, attributes = {} } of built.meshes) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(normals, 3));
    if (colours) geometry.setAttribute('color', new BufferAttribute(colours, 3, true));
    for (const [name, a] of Object.entries(attributes))
      geometry.setAttribute(name, new BufferAttribute(a.array, a.itemSize, a.normalized));
    geometry.setIndex(new BufferAttribute(index, 1));
    town.add(new Mesh(geometry, materialOf(material, !!colours)));
  }
  paint();
}

// One build at a time; of the rules that come meanwhile, the last.
const worker = new Worker(new URL('../src/earth/build.worker.ts', import.meta.url), {
  type: 'module',
});
let job = 0,
  busy = false,
  next: Rules | undefined,
  asked = 0;
function build(rules: Rules) {
  next = rules;
  if (busy) return;
  busy = true;
  next = undefined;
  asked = performance.now();
  worker.postMessage({ type: 'build', job: ++job, features, rules });
}
worker.onmessage = ({ data }: MessageEvent<BuildReply>) => {
  busy = false;
  if (data.type === 'failed') time.textContent = data.error;
  else {
    show(data.built);
    const changed = before ? changedBetween(before, data.built) : 0;
    before = data.built;
    const ms = Math.round(performance.now() - asked);
    time.textContent = `${data.built.ids.length} buildings, ${changed} changed, ${ms} ms (${Math.round(data.ms)} ms building)`;
    document.body.dataset.built = data.built.rules;
  }
  if (next) build(next);
};

const country = query.get('country');
const start =
  decodeRules(query.get('rules') ?? '') ??
  (country ? rulesFor(country, query.get('subdivision') ?? undefined) : current);
mountRulesPanel(document.getElementById('panel')!, start, build);
fit();
build(start);
