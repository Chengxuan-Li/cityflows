// Prototype (not for main): makers of the app that the local half of a near detail (near-local.ts) needs and
// cannot call, since they look for what they draw in the compiled network, or stand in a module that brings
// the compiler with it. Each is a copy that takes a summary's own (near-summary.ts).
//
// What holds them to the app's (tests/dev/globe-near-copies.test.ts): the shapes of the paving and the beacons
// are compared with its makers'. Not so the lights (`signalMeshes`) and the material of the paving
// (near-local.ts `airportPart`), which the app makes within its view (src/render3d/scene.ts): they were the
// same bytes as those of a build by the whole city when this half was split off, and a change there has to be
// made here by hand.
import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  BufferGeometry,
  Group,
  InstancedMesh,
  MeshLambertMaterial,
  Object3D,
  ShapeUtils,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three';
import { airsideAreas } from '../../src/render/airside-geometry';
import { style } from '../../src/render/style';
import { computeVertexNormals } from '../../src/render3d/buffers';
import { drape, indexTerrain, type Terrain } from '../../src/render3d/terrain';
import type { Airport } from '../../src/schema/airport';
import type { Summary } from './near-summary';

/** Metres over the ground: kinds that overlap lie a few millimetres apart. */
const pavedM = { apron: -0.016, taxiway: -0.013, runway: -0.01 };
/** What is paved of an airport, by its kinds: the app's `buildAirside` (src/render3d/geometry.ts). */
export function pavingOf(airport: Airport, terrain: Terrain) {
  const areas = airsideAreas(airport);
  return (['apron', 'taxiway', 'runway'] as const).flatMap((kind) => {
    const positions = areas.flatMap((area) => {
      if (area.kind !== kind) return [];
      const [outline, ...holes] = area.rings.map((ring) => ring.map((p) => new Vector2(p.x, p.y)));
      const points = area.rings.flat();
      return ShapeUtils.triangulateShape(outline!, holes).flatMap((triangle) =>
        [...triangle].reverse().flatMap((i) => [points[i]!.x, pavedM[kind], points[i]!.y]),
      );
    });
    const flat = new BufferGeometry();
    flat.setAttribute('position', new Float32BufferAttribute(positions, 3));
    computeVertexNormals(flat);
    const { r, g, b } = new Color(style.airside[kind]);
    const colours = Float32Array.from(positions, (_, i) => [r, g, b][i % 3]!);
    flat.setAttribute('color', new Float32BufferAttribute(colours, 3));
    const geometry = indexTerrain(drape(flat, terrain, pavedM[kind], false, true));
    return geometry.getAttribute('position').count ? [{ kind, geometry }] : [];
  });
}

/** As the app's `buildBeacons` (src/render3d/markings.ts), which looks for them in the network itself. */
export function beaconMeshes(beacons: Summary['beacons']): Group {
  const group = new Group();
  group.name = 'beacons';
  if (!beacons.length) return group;
  const band = new CylinderGeometry(0.06, 0.06, 0.3, 10);
  const bands = [0x1c1c1c, 0xf4f4f0].map(
    (color) => new InstancedMesh(band, new MeshLambertMaterial({ color }), beacons.length * 4),
  );
  const globes = new InstancedMesh(
    new SphereGeometry(0.18, 16, 12),
    new MeshLambertMaterial({ color: 0xf5a623, emissive: 0xf5a623, emissiveIntensity: 0.6 }),
    beacons.length,
  );
  const transform = new Object3D();
  beacons.forEach(({ pos, baseM }, i) => {
    for (let k = 0; k < 8; k++) {
      transform.position.set(pos.x, baseM + 0.15 + k * 0.3, pos.y);
      transform.updateMatrix();
      bands[k % 2]!.setMatrixAt(i * 4 + Math.floor(k / 2), transform.matrix);
    }
    transform.position.set(pos.x, baseM + 2.4 + 0.15, pos.y);
    transform.updateMatrix();
    globes.setMatrixAt(i, transform.matrix);
  });
  for (const mesh of [...bands, globes]) mesh.castShadow = true;
  group.add(...bands, globes);
  return group;
}

/** The posts, arms and heads of the traffic lights. */
export function signalMeshes(supports: Summary['supports'], heads: Summary['heads']) {
  if (!heads.length) return undefined;
  const transform = new Object3D();
  const poles = new InstancedMesh(
    new BoxGeometry(0.15, 6, 0.15),
    new MeshLambertMaterial({ color: 0x637773 }),
    supports.length,
  );
  const arms = new InstancedMesh(
    new BoxGeometry(1, 1, 1),
    new MeshLambertMaterial({ color: 0x637773 }),
    supports.length,
  );
  const boxes = new InstancedMesh(
    new BoxGeometry(0.55, 0.95, 0.4),
    new MeshLambertMaterial({ color: 0x344843 }),
    heads.length,
  );
  supports.forEach((support, i) => {
    transform.position.set(support.x, support.height + support.clearanceM / 2, support.y);
    transform.updateMatrix();
    poles.setMatrixAt(i, transform.matrix);
    const from = new Vector3(support.x, support.height + support.clearanceM, support.y);
    const to = new Vector3(support.end.x, support.end.height + support.clearanceM, support.end.y);
    const direction = to.clone().sub(from);
    transform.position.copy(from).add(to).multiplyScalar(0.5);
    transform.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction.clone().normalize());
    transform.scale.set(0.12, direction.length(), 0.12);
    transform.updateMatrix();
    arms.setMatrixAt(i, transform.matrix);
    transform.rotation.set(0, 0, 0);
    transform.scale.setScalar(1);
  });
  heads.forEach(({ pos, middleM, turn }, i) => {
    transform.position.set(pos.x, middleM, pos.y);
    transform.rotation.set(0, turn, 0);
    transform.updateMatrix();
    boxes.setMatrixAt(i, transform.matrix);
  });
  poles.castShadow = arms.castShadow = boxes.castShadow = true;
  return new Group().add(poles, arms, boxes);
}
