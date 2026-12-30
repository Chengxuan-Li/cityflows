import {
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WebGLRenderer,
} from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { defaultVisual, sceneLight } from '../src/render/lighting';
import { hull, schemes, type AircraftLivery } from '../src/render/livery-schemes';
import type { AircraftPose } from '../src/render/types';
import { aircraftTypes, type AircraftType } from '../src/schema/aircraft';
import { Aircraft3D } from '../src/render3d/aircraft';
import { AircraftModels } from '../src/render3d/aircraft-models';
import { pixelScale } from '../src/render3d/airfield-lights';

// TASK-301: every catalogue type through the app's own aircraft renderer (liveries,
// outlines, spinning parts, gear, lights and shadow) in one sim state at a time.
// /dev/render.html?fixture=aircraft-live&state=taxi&lighting=night
// TASK-315: `type=A388` shows one type; `angle` (degrees round the row, 0 ahead-left) and
// `distance` (a factor on the framing distance) move the camera in for close-ups; `rise` sets
// the camera's height as a share of that distance (TASK-318).
// TASK-318: the real models by level of detail as the camera moves; `compare=1` adds a second row
// of the procedural meshes beside them, `lod=0` holds every real model at its near level
// (`lod=1` the middle one, `lod=2` the procedural mesh).
// TASK-331: `parts=glass` draws only the near level's parts whose names match (a regex), the
// rest of the airframe as a faint ghost; `aim` sets the camera target's height and `ahead` moves
// target and camera forward along the row's aircraft (metres); `gear` (0 stowed to 1 down) and
// `pitch` (degrees) pose the aircraft as in a retraction.
// `scheme=<id>` paints every aircraft in that scheme of `livery-schemes.ts` (`every-field`: a loud
// one below that uses the whole format); without it each flies its registration's (`reg`).
// `sheet=schemes` tiles every scheme on the first type of its fleets (or on `type`), and
// `sheet=types` every type in `scheme`, with `angle`, `rise`, `distance`, `lod` and `columns`.

const states = {
  parked: { enginesRunning: false, speedMps: 0, onRunway: false, heightM: 0 },
  taxi: { enginesRunning: true, speedMps: 8, onRunway: false, heightM: 0 },
  'takeoff-roll': { enginesRunning: true, speedMps: 50, onRunway: true, heightM: 0 },
  approach: { enginesRunning: true, speedMps: 70, onRunway: false, heightM: 40 },
  climb: { enginesRunning: true, speedMps: 80, onRunway: false, heightM: 300 },
} as const;

/** Every field of the format at once, in colours that show where each begins and ends. */
const everyField: AircraftLivery = {
  id: 'every-field',
  body: hull,
  belly: { color: 0x3b4650, top: -0.4 },
  stripes: [
    { color: 0x1f78c8, up: [-0.4, -0.3], along: [-0.5, 0.5] },
    { color: 0xe0b020, up: [-0.12, 0.02], along: [-0.4, 0.4] },
    { color: 0xb3202a, up: [0.5, 0.56], along: [-0.2, 0.3] },
  ],
  rear: { color: 0x2e7d32, at: -0.28, lean: 0.1 },
  fin: 0x5a2d82,
  finBands: [
    { color: 0xe0b020, from: 0.2, to: 0.35, lean: 0.5 },
    { color: 0x1f78c8, from: 0.5, to: 0.65, lean: 0 },
    { color: 0xb3202a, from: 0.85, to: 2, lean: -0.3 },
  ],
  engines: 0xd9661f,
  wingtips: 0xb3202a,
};

const typeOf = (id: string) => aircraftTypes.find((t) => t.id === id)!;

function schemeOf(id: string): AircraftLivery {
  const scheme = [...schemes, everyField].find((s) => s.id === id);
  if (!scheme) throw new Error(`no livery scheme "${id}"`);
  return scheme;
}

/** The pixel scale that holds an aircraft `reach` metres away at a level (`selectLod`). */
const scaleFor = (level: string, sizeM: number, reach: number) =>
  sizeM / (reach * { 0: 2000, 1: 100, 2: 1 }[level as '0']);

/** One parked aircraft per tile, each framed alike and drawn at one level. */
function showSheet(query: URLSearchParams) {
  const id = query.get('scheme');
  const type = query.get('type');
  const entries: [AircraftType, AircraftLivery][] =
    query.get('sheet') === 'types'
      ? aircraftTypes.map((t) => [t, schemeOf(id ?? 'every-field')])
      : schemes.map((s) => [typeOf(type ?? s.fleets[0]!.types[0]!), s]);
  const columns = Number(query.get('columns') ?? 4);
  const lod = query.get('lod') ?? '0';
  const angle = (Number(query.get('angle') ?? -75) * Math.PI) / 180;
  const rise = Number(query.get('rise') ?? 0.3);
  const canvas = document.querySelector('canvas')!;
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  renderer.setScissorTest(true);
  const light = sceneLight(defaultVisual, 0);
  renderer.setClearColor(0x9ea3a8);
  const models = new AircraftModels();
  const labels = document.createElement('div');
  labels.style.cssText = `position:absolute;display:grid;grid-template-columns:repeat(${columns},1fr);color:#101418;font-size:12px;pointer-events:none`;
  document.body.append(labels);
  const tiles = entries.map(([type, scheme]) => {
    const label = document.createElement('span');
    label.style.padding = '3px 6px';
    label.textContent = `${type.id} ${scheme.id}`;
    labels.append(label);
    const aircraft = new Aircraft3D(0, models, undefined, () => scheme);
    const pose = { ...parked, id: 1, registration: type.id, typeId: type.id };
    aircraft.update([pose], 0);
    aircraft.animate(0, 0);
    const scene = new Scene();
    const sun = new DirectionalLight(light.sunColor, light.sunIntensity);
    sun.position.set(...light.sun);
    scene.add(
      new HemisphereLight(light.sky, light.ground, light.skyIntensity),
      sun,
      aircraft.group,
    );
    const size = Math.hypot(type.lengthM, type.spanM);
    const reach = type.lengthM * 1.15 * Number(query.get('distance') ?? 1);
    const camera = new PerspectiveCamera(35, 1, 1, 2000);
    const c = Math.cos(angle),
      sn = Math.sin(angle);
    camera.position.set(
      -reach * (0.45 * c - 0.85 * sn),
      rise * reach,
      -reach * (0.85 * c + 0.45 * sn),
    );
    camera.lookAt(0, type.lengthM * 0.08, 0);
    return { aircraft, scene, camera, scale: scaleFor(lod, size, camera.position.length()) };
  });
  const tileRows = Math.ceil(tiles.length / columns);
  function frame() {
    const { clientWidth: width, clientHeight: height, offsetTop } = canvas;
    if (canvas.width !== width || canvas.height !== height) renderer.setSize(width, height, false);
    Object.assign(labels.style, { top: `${offsetTop}px`, width: '100%', height: `${height}px` });
    const w = width / columns,
      h = height / tileRows;
    tiles.forEach(({ aircraft, scene, camera, scale }, i) => {
      const left = (i % columns) * w,
        bottom = height - (Math.floor(i / columns) + 1) * h;
      renderer.setViewport(left, bottom, w, h);
      renderer.setScissor(left, bottom, w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      aircraft.setPixelScale(pixelScale(camera, h));
      aircraft.setDetail(camera, scale);
      renderer.render(scene, camera);
    });
    const levels = tiles.map(({ aircraft }) => aircraft.levels());
    const sum = (key: 'near' | 'middle' | 'far') => levels.reduce((n, l) => n + l[key], 0);
    canvas.dataset.calls = String(renderer.info.render.calls);
    canvas.dataset.levels = JSON.stringify({
      near: sum('near'),
      middle: sum('middle'),
      far: sum('far'),
    });
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

/** An aircraft standing at the origin, heading north. */
const parked = {
  x: 0,
  y: 0,
  heightM: 0,
  heading: -Math.PI / 2,
  speedMps: 0,
  state: 'parked',
  enginesRunning: false,
  onRunway: false,
  airborne: false,
  gearDown: true,
  stand: null,
  runwayEnd: null,
  route: [],
} satisfies Omit<AircraftPose, 'id' | 'registration' | 'typeId'>;

export function showAircraftLive(query: URLSearchParams) {
  if (query.has('sheet')) return showSheet(query);
  const scheme = query.has('scheme') ? schemeOf(query.get('scheme')!) : null;
  const liveryOf = scheme ? () => scheme : undefined;
  const state = (query.get('state') ?? 'taxi') as keyof typeof states;
  const mode = query.get('lighting') === 'night' ? 'night' : 'day';
  const only = query.get('class');
  const typeId = query.get('type');
  const angle = (Number(query.get('angle') ?? 0) * Math.PI) / 180;
  const distance = Number(query.get('distance') ?? 1);
  const rise = Number(query.get('rise') ?? 0.35);
  const parts = query.get('parts');
  document.querySelector('#fixture')!.textContent = `Aircraft in state ${state}, ${mode}`;
  const canvas = document.querySelector('canvas')!;
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  const scene = new Scene();
  const light = sceneLight({ ...defaultVisual, mode }, 0);
  renderer.setClearColor(light.background);
  const sky = new HemisphereLight(light.sky, light.ground, light.skyIntensity);
  const sun = new DirectionalLight(light.sunColor, light.sunIntensity);
  sun.position.set(...light.sun);
  const ground = new Mesh(
    new PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2),
    new MeshLambertMaterial({ color: mode === 'night' ? 0x3a3f4a : 0x9ea3a8 }),
  );
  scene.add(sky, sun, ground);
  const aircraft = new Aircraft3D(0, new AircraftModels(), undefined, liveryOf);
  const procedural = query.has('compare') ? new Aircraft3D(0, null, undefined, liveryOf) : null;
  for (const set of [aircraft, procedural]) {
    if (!set) continue;
    set.setLight(light.artificial);
    scene.add(set.group);
  }
  const level = query.get('lod');
  const types = aircraftTypes.filter(
    (t) => (!only || t.class === only) && (!typeId || t.id === typeId),
  );
  const s = states[state] ?? states.taxi;
  // A row along x, heading north (-y).
  const longest = Math.max(...types.map((t) => Math.max(t.lengthM, t.spanM)));
  const spacing = longest + 15;
  // With `compare`, each real model has its procedural mesh to its right.
  const slots = procedural ? 2 : 1;
  const poses: AircraftPose[] = types.map((type, i) => ({
    id: i + 1,
    registration: query.get('reg') ?? `G-${type.id}`,
    typeId: type.id,
    x: i * slots * spacing,
    y: 0,
    heightM: s.heightM,
    heading: -Math.PI / 2,
    speedMps: 0,
    state: type.class === 'helicopter' && state === 'taxi' ? 'hover-taxi' : state,
    enginesRunning: s.enginesRunning,
    onRunway: s.onRunway,
    airborne: s.heightM > 0 || (type.class === 'helicopter' && state === 'taxi'),
    gearDown: s.heightM < 150,
    stand: null,
    runwayEnd: null,
    route: [],
    ...(query.has('gear') && {
      visual: {
        x: i * slots * spacing,
        y: 0,
        heightM: s.heightM,
        heading: -Math.PI / 2,
        pitch: (Number(query.get('pitch') ?? 0) * Math.PI) / 180,
        roll: 0,
        steering: 0,
        gear: Number(query.get('gear')),
      },
    }),
  }));
  if (parts) {
    const match = new RegExp(parts);
    const models = new AircraftModels();
    const ghost = new MeshLambertMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
      side: DoubleSide,
    });
    for (const pose of poses) {
      const type = aircraftTypes.find((t) => t.id === pose.typeId)!;
      void models.load(type.id, type.lengthM, 0)?.then((model) => {
        const group = new Group();
        for (const part of model.lods[0]!.parts)
          group.add(
            new Mesh(
              part.geometry,
              match.test(part.name)
                ? new MeshLambertMaterial({ color: part.color, side: DoubleSide })
                : ghost,
            ),
          );
        group.position.set(pose.x, pose.heightM, pose.y);
        group.rotation.y = -pose.heading;
        scene.add(group);
      });
    }
  } else aircraft.update(poses, 0);
  procedural?.update(
    poses.map((pose) => ({ ...pose, x: pose.x + spacing })),
    0,
  );
  const camera = new PerspectiveCamera(35, 1, 1, 20000);
  const controls = new MapControls(camera, canvas);
  const middle = ((types.length * slots - 1) * spacing) / 2;
  const ahead = Number(query.get('ahead') ?? 0);
  controls.target.set(middle, s.heightM + Number(query.get('aim') ?? 0), -ahead);
  // Ahead and to the left of the row, far enough to frame it.
  const reach = ((types.length * slots - 1) * spacing * 0.7 + longest * 1.6) * distance;
  const c = Math.cos(angle),
    sn = Math.sin(angle);
  camera.position.set(
    middle - reach * (0.45 * c - 0.85 * sn),
    s.heightM + rise * reach,
    -reach * (0.85 * c + 0.45 * sn) - ahead,
  );
  canvas.dataset.aircraft = String(aircraft.count);
  let last = performance.now();
  function frame(now: number) {
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (canvas.width !== width || canvas.height !== height) {
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    controls.update();
    const scale = pixelScale(camera, height);
    for (const set of [aircraft, procedural]) {
      if (!set) continue;
      set.setPixelScale(scale);
      set.animate(0, Math.min(0.1, (now - last) / 1000));
      camera.updateMatrixWorld();
      const reach = camera.position.distanceTo(controls.target);
      set.setDetail(camera, level ? scaleFor(level, longest, reach) : scale);
    }
    last = now;
    renderer.render(scene, camera);
    canvas.dataset.report = JSON.stringify(aircraft.report());
    canvas.dataset.levels = JSON.stringify(aircraft.levels());
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
