import '@fontsource/arimo/latin-400.css';
import '@fontsource/arimo/latin-700.css';
import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildCity, generated } from '../src/fixtures/build-city';
import { compile } from '../src/network';
import { trainTimetable } from '../src/network/trains';
import { placeStationFurniture } from '../src/render/station-furniture';
import { placeTramStops } from '../src/render/tram-stops';
import { cityHeights } from '../src/render3d/heights';
import { platformSlabs } from '../src/render3d/platforms';
import { buildPools } from '../src/render3d/lights';
import { buildRail } from '../src/render3d/rail';
import { Stations3D } from '../src/render3d/stations';
import { fadePaint, TrackDetail3D } from '../src/render3d/track-detail';
import { trackRise } from '../src/render3d/track-rise';
import { TramStops3D } from '../src/render3d/tram-stops';

const params = new URLSearchParams(location.search);
const brand = params.get('brand') ?? 'db';
const night = params.get('night') === '1';
const time = params.get('time') ?? '07:18';
const seconds = time.includes(':')
  ? time.split(':').reduce((s, v, i) => s + Number(v) * 60 ** (2 - i), 0)
  : Number(time);
const { city, node, road, place } = buildCity('Westpark', 1);
road(node(-500, 50), node(500, 50));
place('Westpark', 'station', { x: 0, y: 0 }, []);
const station = Object.values(city.places)[0]!;
station.station = { platforms: ['rp:1', 'rp:2'], entrances: ['wn:1'] };
city.walk = {
  nodes: { 'wn:1': { id: 'wn:1', pos: { x: 0, y: 15 }, layer: 0, provenance: generated } },
  links: {},
};
city.rail = { nodes: {}, tracks: {}, platforms: {} };
const ring = (a: number, b: number, c: number, d: number) => [
  { x: a, y: c },
  { x: b, y: c },
  { x: b, y: d },
  { x: a, y: d },
  { x: a, y: c },
];
const roof = ring(-30, 12, -20.6, -15.4);
city.context = {
  features: [{ kind: 'area', class: 'building', sub: 'roof', minHeightM: 5.2, rings: [roof] }],
};
const bend = (x: number) => -18 - Math.min(100, Math.abs(x)) ** 2 / 1700;
const xs = Array.from({ length: 41 }, (_, i) => i * 5 - 100);
for (const [i, y] of [-6.1, 6.1, -6.1, 6.1, 24].entries()) {
  const line = [-500, ...xs, 500].map((x) => ({ x, y: y + (i === 2 || i === 3 ? bend(x) : 0) }));
  const from = 'rn:' + 2 * i,
    to = 'rn:' + (2 * i + 1),
    id = 'rt:' + i;
  for (const [key, pos] of [
    [from, line[0]!],
    [to, line.at(-1)!],
  ] as const)
    city.rail.nodes[key] = { id: key, kind: 'plain', pos, layer: 0 };
  city.rail.tracks[id] = {
    id,
    from,
    to,
    line,
    layer: 0,
    kind: i === 4 ? 'tram' : brand === 'vgf' ? 'subway' : 'rail',
  };
}
for (const i of [0, 1]) {
  const id = 'rp:' + (i + 1);
  const side = (d: number) => xs.map((x) => ({ x, y: (i ? bend(x) : 0) + d }));
  const top = side(-4.4);
  city.rail.platforms[id] = {
    id,
    layer: 0,
    name: station.name,
    station: station.id,
    mode: 'rail',
    ref: i ? '3;4' : '1;2',
    tracks: ['rt:' + 2 * i, 'rt:' + (2 * i + 1)],
    shape: { kind: 'polygon', ring: [...top, ...side(4.4).reverse(), top[0]!] },
  };
}
city.rail.tramStops = {
  'ts:1': {
    id: 'ts:1',
    name: 'Westpark',
    layer: 0,
    lines: ['11', '14', '21'],
    tracks: ['rt:4'],
    halts: [{ track: 'rt:4', pos: { x: 12, y: 24 } }],
    platform: { kind: 'generated', ring: ring(-20, 20, 25.6, 29.6) },
    osmIds: [],
  },
};
const result = compile(city);
if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
const cc = result.compiled,
  graph = cc.rail!,
  heights = cityHeights(cc, city);
const scene = new Scene();
scene.background = new Color(night ? 0x101928 : 0xd6e1eb);
scene.add(new AmbientLight(0xffffff, night ? 0.57 : 1.7));
const sun = new DirectionalLight(0xfff7ee, night ? 0.28 : 2.2);
sun.position.set(34, 65, 44);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 2048);
Object.assign(sun.shadow.camera, { left: -72, right: 72, top: 39, bottom: -39, near: 1, far: 220 });
sun.shadow.normalBias = 0.018;
sun.shadow.bias = -0.00009;
scene.add(sun);
function block(w: number, h: number, d: number, x: number, y: number, z: number, color: number) {
  const mesh = new Mesh(new BoxGeometry(w, h, d), new MeshLambertMaterial({ color }));
  mesh.position.set(x, y, z);
  mesh.receiveShadow = true;
  mesh.castShadow = y > 1;
  scene.add(mesh);
}
block(1600, 0.2, 1200, 0, -0.11, 0, 0x939c87);
block(1200, 0.04, 15, 0, 0.01, 23, 0x898988);
block(42, 0.24, 5.2, -9, 5.32, -18, 0x8896a0);
const rail = buildRail(cc, city, heights);
const rise = trackRise(cc, rail.heights!);
const detail = new TrackDetail3D(cc, heights, rail.heights!, rise);
fadePaint(rail.paint.material, detail.radius);
scene.add(rail.group, detail.group, detail.samples);
await Promise.all([document.fonts.load('700 32px Arimo'), document.fonts.load('400 32px Arimo')]);
const furniture = placeStationFurniture(cc, city, platformSlabs(graph, rail.heights!, rise));
const stops = placeTramStops(cc, city, furniture.slabs);
if (brand !== 'db' && brand !== 'vgf' && brand !== 'generic') throw Error('Unknown station brand');
for (const p of [...furniture.platforms, ...furniture.entrances]) p.brand = brand;
for (const stop of stops) stop.brand = brand === 'generic' ? 'generic' : 'vgf';
const timetable = trainTimetable(graph);
for (const p of furniture.platforms) {
  p.stops = ['Flughafen', 'Stadtwald', 'Westpark', 'Messe', 'Hauptbahnhof'];
  for (const row of p.timetable ?? [])
    row.destination = row.destination === 'E' ? 'Hauptbahnhof' : 'Flughafen';
}
const stations = new Stations3D(
  furniture,
  graph,
  {
    ...timetable,
    routes: timetable.routes.map((route, i) => ({
      ...route,
      destination: ['Flughafen', 'Hauptbahnhof', 'Messe', 'Südbahnhof'][i % 4],
    })),
  },
  heights,
);
const tram = new TramStops3D(stops, heights);
stations.update(seconds);
scene.add(stations.group, tram.group);
if (night) {
  const pools = buildPools(stations.platforms.lights(cc, stops));
  pools.visible = true;
  pools.material.opacity = 0.32;
  scene.add(pools);
}
const canvas = document.querySelector('canvas')!;
const renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.shadowMap.enabled = !night && params.get('shadows') !== '0';
const camera = new PerspectiveCamera(38, 1, 0.04, 1600);
const controls = new OrbitControls(camera, canvas);
const display = furniture.platforms[0]!.display!;
const poses: Record<string, number[]> = {
  quarter: [24, 10, 18, 0, 2, 0],
  '30': [24, 10, 18, 0, 2, 0],
  '150': [48, 92, 111, 0, 0, -5],
  top: [0, 130, 2, 0, 0, -6],
  '5': [display.x + 1, 4.1, 5, display.x, 4.32, 0],
  board: [20, 3.2, 5, 19, 3.2, 0],
  edge: [101, 2.4, 6, 90, 1, 3.4],
  curve: [90, 14, -10, 55, 1, -20],
  entrance: [3, 3, 21, 0, 2.6, 15],
  tram: [12, 3.5, 18, 0, 1.4, 28],
  shelter: [8, 3, 6, 0, 2.7, 0],
};
const amenities = furniture.platforms[0]!.amenities!;
for (const [key, b] of Object.entries({
  ...amenities,
  wind: amenities.windscreens[0],
  bench: furniture.platforms[0]!.benches[4],
})) {
  if (!b || Array.isArray(b)) continue;
  const y = key === 'clock' ? 4.35 : 2.57;
  poses[key] = [b.x + 1.6, y + 0.32, b.y + 4.8, b.x, y, b.y];
}
const view = params.get('view') ?? 'quarter';
const pose = view.includes(',') ? view.split(',').map(Number) : (poses[view] ?? poses.quarter!);
camera.position.fromArray(pose);
controls.target.fromArray(pose, 3);
controls.update();
renderer.setAnimationLoop(() => {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (canvas.width !== w || canvas.height !== h) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  detail.update(camera, Infinity);
  renderer.render(scene, camera);
  const { triangles, calls } = renderer.info.render;
  document.title = `${brand} ${view} · ${triangles} triangles, ${calls} calls`;
  (window as { railModelsReady?: boolean }).railModelsReady = true;
});
