import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  PlaneGeometry,
  RingGeometry,
  ShapeUtils,
  Vector2,
  Vector3,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { busStopColors, busStopCounts, type BusStopPlacement } from '../render/bus-stops';
import { style } from '../render/style';
import { roadSurfaceAt, type cityHeights } from './heights';
import { canvasTexture, documentCanvas, hex, type CreateCanvas } from './stations';

const dims = {
  postM: 0.08,
  postHeight: 2.6,
  plateM: 0.6,
  plateCentre: 2.4,
  roofM: 2.4,
  roofThickness: 0.1,
  glassHeight: 1.9,
  /** Over the 0.12 m curbs the bay cuts into. */
  bayLift: 0.14,
  lineLift: 0.16,
  lineM: 0.15,
};

function signTexture(create: CreateCanvas) {
  const canvas = create(128, 128),
    ctx = canvas.getContext('2d')!;
  ctx.fillStyle = hex(busStopColors.sign);
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = ctx.fillStyle = hex(busStopColors.ink);
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 122, 122);
  ctx.fillRect(27, 26, 74, 64);
  ctx.fillRect(33, 88, 16, 18);
  ctx.fillRect(79, 88, 16, 18);
  ctx.fillStyle = hex(busStopColors.sign);
  ctx.fillRect(37, 38, 54, 26);
  return canvasTexture(canvas);
}

/** TASK-451: bus stops in 3D: a sign on a post facing the traffic, a shelter, the bay's outline. */
export class BusStops3D {
  readonly group = new Group();
  readonly counts: ReturnType<typeof busStopCounts>;
  /** Per stop of the plan, the middle of its sign. */
  readonly signs = new Map<number, Vector3>();
  readonly bays: Mesh;
  private readonly ring: Mesh;

  constructor(
    placements: readonly BusStopPlacement[],
    city: CompiledCity,
    heights: ReturnType<typeof cityHeights>,
    create: CreateCanvas = documentCanvas,
  ) {
    this.counts = busStopCounts(placements);
    const ground = (p: BusStopPlacement, at: Vec2) =>
      roadSurfaceAt(city.roads[p.road]!, heights.roads[p.road]!, at);
    const object = new Object3D();
    const boxes = (count: number, material: MeshLambertMaterial) =>
      new InstancedMesh(new BoxGeometry(1, 1, 1), material, count);
    const lambert = (color: number) => new MeshLambertMaterial({ color });
    const place = (
      mesh: InstancedMesh,
      i: number,
      at: Vec2,
      y: number,
      heading: number,
      [x, height, z]: [number, number, number],
    ) => {
      object.position.set(at.x, y, at.y);
      object.rotation.set(0, -heading, 0);
      object.scale.set(x, height, z);
      object.updateMatrix();
      mesh.setMatrixAt(i, object.matrix);
    };

    const posts = boxes(placements.length, lambert(0x64726d));
    const plates = new InstancedMesh(
      new PlaneGeometry(1, 1),
      new MeshBasicMaterial({ map: signTexture(create), side: DoubleSide }),
      placements.length,
    );
    const sheltered = placements.filter((p) => p.shelter);
    const roofs = boxes(sheltered.length, lambert(0x8fa2ab));
    const legs = boxes(4 * sheltered.length, lambert(0x64726d));
    const glass = boxes(
      sheltered.length,
      new MeshLambertMaterial({
        color: 0xbcd5d1,
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
      }),
    );
    placements.forEach((p, i) => {
      const base = ground(p, p.sign);
      place(posts, i, p.sign, base + dims.postHeight / 2, 0, [
        dims.postM,
        dims.postHeight,
        dims.postM,
      ]);
      // The plate stands across the direction of travel, a hand in front of its post.
      const face = {
        x: p.sign.x - 0.06 * Math.cos(p.heading),
        y: p.sign.y - 0.06 * Math.sin(p.heading),
      };
      place(plates, i, face, base + dims.plateCentre, p.heading + Math.PI / 2, [
        dims.plateM,
        dims.plateM,
        1,
      ]);
      this.signs.set(p.stop, new Vector3(p.sign.x, base + dims.plateCentre, p.sign.y));
    });
    sheltered.forEach((p, i) => {
      const box = p.shelter!;
      const base = ground(p, box);
      const corner = (u: number, v: number) => ({
        x: box.x + u * Math.cos(box.heading) - v * Math.sin(box.heading),
        y: box.y + u * Math.sin(box.heading) + v * Math.cos(box.heading),
      });
      place(roofs, i, box, base + dims.roofM + dims.roofThickness / 2, box.heading, [
        box.length + 0.2,
        dims.roofThickness,
        box.width + 0.2,
      ]);
      const back = corner(0, (p.side * box.width) / 2);
      place(glass, i, back, base + 0.15 + dims.glassHeight / 2, box.heading, [
        box.length,
        dims.glassHeight,
        0.04,
      ]);
      let leg = 4 * i;
      for (const u of [-1, 1])
        for (const v of [-1, 1]) {
          const at = corner((u * (box.length - 0.1)) / 2, (v * (box.width - 0.1)) / 2);
          place(legs, leg++, at, base + dims.roofM / 2, box.heading, [
            dims.postM,
            dims.roofM,
            dims.postM,
          ]);
        }
    });

    const positions: number[] = [],
      colors: number[] = [];
    const vertex = (p: BusStopPlacement, at: Vec2, lift: number, color: number) => {
      positions.push(at.x, ground(p, at) + lift, at.y);
      colors.push(...new Color(color).toArray());
    };
    for (const p of placements) {
      const ring = p.bay;
      if (!ring) continue;
      for (const face of ShapeUtils.triangulateShape(
        ring.map(({ x, y }) => new Vector2(x, y)),
        [],
      ))
        for (const i of face) vertex(p, ring[i]!, dims.bayLift, busStopColors.bay);
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length < 1e-6) return;
        const nx = (-(b.y - a.y) / length) * (dims.lineM / 2),
          ny = ((b.x - a.x) / length) * (dims.lineM / 2);
        const quad = [
          { x: a.x - nx, y: a.y - ny },
          { x: b.x - nx, y: b.y - ny },
          { x: b.x + nx, y: b.y + ny },
          { x: a.x + nx, y: a.y + ny },
        ];
        for (const k of [0, 1, 2, 0, 2, 3]) vertex(p, quad[k]!, dims.lineLift, busStopColors.line);
      });
    }
    const bays = new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(positions, 3))
      .setAttribute('color', new Float32BufferAttribute(colors, 3));
    bays.computeVertexNormals();
    this.bays = new Mesh(bays, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }));
    this.ring = new Mesh(
      new RingGeometry(0.7, 1, 32).rotateX(-Math.PI / 2),
      new MeshBasicMaterial({ color: style.selection, side: DoubleSide }),
    );
    this.ring.visible = false;
    if (positions.length) this.group.add(this.bays);
    for (const mesh of [posts, plates, roofs, legs, glass]) {
      mesh.computeBoundingSphere();
      if (mesh.count) this.group.add(mesh);
    }
    this.group.add(this.ring);
  }

  select(stop: number | null) {
    const at = stop === null ? undefined : this.signs.get(stop);
    this.ring.visible = Boolean(at);
    if (at) this.ring.position.set(at.x, at.y - dims.plateCentre + 0.2, at.z);
  }

  /** The stop whose sign is drawn within 10 px of a screen point. */
  pick(screen: Vec2, project: (p: Vector3) => Vec2 | null) {
    let nearest = 10,
      stop = -1;
    for (const [index, at] of this.signs) {
      const p = project(at);
      const away = p ? Math.hypot(p.x - screen.x, p.y - screen.y) : Infinity;
      if (away < nearest) [nearest, stop] = [away, index];
    }
    return stop < 0 ? null : { kind: 'busStop' as const, stop };
  }
}
