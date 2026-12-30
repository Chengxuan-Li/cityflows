import {
  CylinderGeometry,
  BoxGeometry,
  Color,
  Group,
  InstancedMesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
} from 'three';
import { liveries, type RailBrand } from '../render/rail-brands';
import type { PlatformFurniture } from '../render/station-furniture';
import {
  canvasTexture,
  hex,
  Parts,
  shift,
  Signs,
  type Pose,
  type CreateCanvas,
} from './station-parts';
import { disc, rect, symbol, text } from './station-signs';

const steel = 0xbac2c4,
  dark = 0x414c54;
type C = CanvasRenderingContext2D;
function timetable(g: C, p: PlatformFurniture) {
  const brand = p.brand ?? 'generic',
    en = brand === 'generic',
    blue = hex(liveries[brand].plate);
  rect(g, '#fbfcf6', 0, 0, 768, 576);
  rect(g, blue, 0, 0, 768, 62);
  text(g, p.name, 21, 33, 546, 38, '#fff', 'left');
  text(g, p.ref?.replaceAll(';', ' / ') ?? '', 744, 33, 155, 33, '#fff', 'right');
  rect(g, '#ffdc53', 12, 74, 372, 488);
  text(g, en ? 'Departures' : 'Abfahrt', 27, 110, 291, 44, '#222', 'left');
  text(g, en ? 'Route' : 'Linienplan', 410, 109, 319, 39, blue, 'left');
  for (const [i, s] of (p.timetable ?? []).entries()) {
    const y = 160 + i * 28;
    const when = [Math.floor(s.timeS / 3600) % 24, Math.floor(s.timeS / 60) % 60]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
    rect(g, '#bf9c3d', 22, y - 13, 351, 1);
    text(g, when, 26, y, 71, 21, '#171728', 'left');
    text(g, s.destination, 111, y, 247, 20, '#171728', 'left', false);
  }
  const names = p.stops?.length ? p.stops : [p.name];
  const ix = Math.max(0, names.indexOf(p.name));
  const stops = names.slice(Math.max(0, ix - 3), Math.max(0, ix - 3) + 8);
  const first = 176,
    last = 508;
  const color = p.sbahn ? '#12834a' : blue;
  rect(g, color, 438, first, 10, last - first);
  for (const [i, stop] of stops.entries()) {
    const y = stops.length === 1 ? 342 : first + (i * (last - first)) / (stops.length - 1);
    const here = stop === p.name;
    disc(g, 443, y, here ? 17 : 12, here ? '#d32429' : color);
    disc(g, 443, y, 7, '#fff');
    text(g, stop, 478, y, 265, here ? 28 : 22, blue, 'left', here);
  }
}
function dial(g: C) {
  disc(g, 128, 128, 127, '#343b40');
  disc(g, 128, 128, 117, '#fbfcf8');
  g.translate(128, 128);
  for (let i = 0; i < 60; i++) {
    const major = i % 5 === 0;
    rect(g, '#13191e', major ? -5 : -2, -109, major ? 10 : 4, major ? 29 : 13);
    g.rotate(Math.PI / 30);
  }
  disc(g, 0, 0, 11, '#161a1b');
}

/** Both faces have their own hands. Moving them does not repaint the dials or the screens. */
export class PlatformClocks {
  readonly poses: Pose[] = [];
  private hands?: InstancedMesh;
  build(group: Group) {
    if (!this.poses.length) return;
    const shell = new InstancedMesh(
      new CylinderGeometry(0.483, 0.483, 0.15, 40).rotateX(Math.PI / 2),
      new MeshLambertMaterial({ color: dark }),
      this.poses.length,
    );
    const frame = new Object3D();
    this.poses.forEach((b, i) => {
      frame.position.set(b.x, b.z, b.y);
      frame.rotation.y = -b.heading;
      frame.updateMatrix();
      shell.setMatrixAt(i, frame.matrix);
    });
    group.add(shell);
    const hands = (this.hands = new InstancedMesh(
      new BoxGeometry().translate(0, 0.38, 0),
      new MeshBasicMaterial(),
      this.poses.length * 6,
    ));
    for (let i = 0; i < hands.count; i++)
      hands.setColorAt(i, new Color(i % 3 === 2 ? 0xed1926 : 0x151b20));
    hands.frustumCulled = false;
    hands.material.userData.lit = true;
    group.add(hands);
    this.update(0);
  }
  update(time: number) {
    if (!this.hands) return;
    const o = new Object3D();
    let i = 0;
    for (const b of this.poses)
      for (const side of [-1, 1])
        for (const [j, period] of [43200, 3600, 60].entries()) {
          const p = shift(b, 0, 0, side * (0.091 + j * 0.011));
          o.rotation.set(
            0,
            -p.heading + (side < 0 ? Math.PI : 0),
            (-2 * Math.PI * time) / period,
            'YXZ',
          );
          o.position.set(p.x, p.z, p.y);
          o.scale.set([0.05, 0.032, 0.014][j]!, [0.285, 0.405, 0.428][j]!, 0.009);
          o.updateMatrix();
          this.hands.setMatrixAt(i++, o.matrix);
        }
    this.hands.instanceMatrix.needsUpdate = true;
  }
}

export class Equipment {
  private seats = new Parts();
  readonly glass = new Parts();
  readonly clocks = new PlatformClocks();
  constructor(
    readonly parts: Parts,
    readonly lights: Parts,
    readonly signs: Signs,
  ) {}
  build(group: Group, create: CreateCanvas) {
    this.glass.build(group, 'glass');
    this.clocks.build(group);
    const seats = this.seats.build(group);
    if (!seats.count) return;
    const c = create(256, 192),
      g = c.getContext('2d')!;
    rect(g, '#ffffff', 0, 0, c.width, c.height);
    for (let y = 5; y < 190; y += 8) for (let x = 4; x < 254; x += 8) g.clearRect(x, y, 5, 5);
    const mat = seats.material as MeshLambertMaterial;
    mat.map = canvasTexture(c);
    mat.alphaTest = 0.4;
  }
  bench(b: Pose, brand: RailBrand) {
    const frame = this.parts,
      color = liveries[brand].metal;
    frame.box(b, 0, 0.375, 0, 1.65, 0.08, 0.11, dark);
    for (const s of [-1, 1]) {
      frame.box(b, s * 0.58, 0.205, 0, 0.079, 0.41, 0.105, steel);
      frame.box(b, s * 0.58, 0.027, 0, 0.19, 0.054, 0.32, dark);
    }
    for (let i = -1; i <= 1; i++) {
      const u = i * 0.555;
      this.seats.box(b, u, 0.443, 0.032, 0.52, 0.028, 0.425, color, -0.055);
      this.seats.box(b, u, 0.663, -0.205, 0.52, 0.35, 0.027, color, -0.18);
      frame.box(b, u, 0.84, -0.238, 0.535, 0.031, 0.043, steel);
      frame.box(b, u, 0.45, 0.239, 0.535, 0.04, 0.04, steel);
    }
    for (const i of [-1.5, -0.5, 0.5, 1.5]) {
      const u = i * 0.555;
      frame.box(b, u, 0.595, -0.196, 0.027, 0.482, 0.04, steel, -0.18);
      frame.box(b, u, 0.63, 0, 0.039, 0.033, 0.38, steel);
      frame.box(b, u, 0.515, 0.17, 0.035, 0.232, 0.032, steel);
    }
  }
  bin(b: Pose) {
    const m = this.parts;
    m.box(b, 0, 0.055, 0, 0.47, 0.11, 0.47, dark);
    m.box(b, 0, 0.46, 0, 0.53, 0.76, 0.53, 0x98a3a8);
    for (const [i, color] of [0x1973c3, 0xf2c126, 0x339155, 0x3b4652].entries()) {
      const face = { ...b, heading: b.heading + (i * Math.PI) / 2 };
      m.box(face, 0, 0.807, 0.259, 0.511, 0.165, 0.032, color);
      m.box(face, 0, 0.812, 0.278, 0.37, 0.088, 0.012, 0x161e21);
      m.box(face, 0, 0.418, 0.268, 0.46, 0.54, 0.011, 0xbcc6c9);
    }
    m.box(b, 0, 0.917, 0, 0.56, 0.059, 0.56, steel);
  }
  windscreen(b: Pose, brand: RailBrand) {
    const m = this.parts,
      metal = liveries[brand].metal;
    for (const u of [-1.94, -0.65, 0.65, 1.94]) m.box(b, u, 1.18, -0.49, 0.07, 2.36, 0.07, metal);
    for (const side of [-1, 1]) {
      m.box(b, side * 1.94, 1.18, 0.48, 0.07, 2.36, 0.07, metal);
      this.glass.box(b, side * 1.94, 1.2, 0, 0.02, 2.05, 0.96, 0x9dd8e7);
      for (const y of [0.15, 1.34, 2.24]) m.box(b, side * 1.94, y, 0, 0.052, 0.035, 1, metal);
    }
    for (const y of [0.15, 1.31, 1.39, 2.24])
      m.box(b, 0, y, -0.49, 3.94, 0.034, 0.042, y > 1 && y < 2 ? 0xe4edf2 : metal);
    this.glass.box(b, 0, 1.2, -0.49, 3.88, 2.08, 0.022, 0x9dd8e7);
    this.glass.box(b, 0, 2.342, 0.12, 4.06, 0.04, 1.41, 0xb2dce9);
    for (const v of [-0.57, 0.82]) m.box(b, 0, 2.35, v, 4.14, 0.129, 0.067, metal);
    for (const u of [-2, -0.65, 0.65, 2]) m.box(b, u, 2.335, 0.12, 0.053, 0.113, 1.42, metal);
    this.lights.box(b, 0, 2.277, 0.77, 3.67, 0.036, 0.08, 0xfff5de);
    this.bench(shift(b, -0.49, 0, -0.08), brand);
  }
  case(b: Pose, p: PlatformFurniture) {
    for (const side of [-1, 1]) this.parts.box(b, side * 0.78, 1.025, 0, 0.065, 2.05, 0.09, dark);
    this.parts.box(b, 0, 1.405, 0, 1.72, 1.32, 0.161, steel);
    this.parts.box(b, 0, 2.089, 0, 1.81, 0.057, 0.32, dark);
    this.signs.add('poster' + p.platform, shift(b, 0, 1.404), 1.63, 1.22, 0.174, 768, 576, (g) =>
      timetable(g, p),
    );
  }
  point(b: Pose, brand: RailBrand, kind: 'machine' | 'validator' | 'help') {
    const m = this.parts,
      { accent, plate } = liveries[brand];
    const en = brand === 'generic';
    if (kind === 'machine') {
      m.box(b, 0, 0.105, 0, 0.85, 0.21, 0.58, dark);
      m.box(b, 0, 1.07, 0, 0.91, 1.81, 0.62, accent);
      m.box(b, 0, 1.982, 0, 0.965, 0.079, 0.66, dark);
      for (const side of [-1, 1]) {
        m.box(b, 0, 1.596, side * 0.36, 0.74, 0.037, 0.149, dark);
        m.box(b, 0, 0.594, side * 0.354, 0.624, 0.041, 0.1, steel);
        m.box(b, 0, 0.093, side * 0.299, 0.639, 0.049, 0.021, 0x343942);
      }
      this.signs.add('ticket' + brand, shift(b, 0, 1.08), 0.838, 1.68, 0.635, 320, 640, (g) => {
        rect(g, '#dadfe1', 0, 0, 320, 640);
        rect(g, hex(accent), 0, 0, 320, 118);
        text(g, en ? 'Tickets' : 'Fahrkarten', 160, 62, 278, 53);
        rect(g, '#282e35', 19, 164, 201, 161);
        rect(g, '#e7f3fa', 28, 173, 183, 143);
        rect(g, '#005292', 28, 173, 183, 27);
        for (let i = 0; i < 3; i++)
          for (let j = 0; j < 2; j++)
            rect(g, j ? '#a2c5df' : '#4078a9', 34 + j * 87, 210 + i * 34, 80, 28);
        rect(g, '#354351', 238, 174, 62, 216);
        text(g, en ? 'Select ticket' : 'Fahrkarte wählen', 37, 188, 166, 16, '#fff', 'left');
        for (const [i, label] of (en
          ? ['Single', 'Day pass', 'Group']
          : ['Einzelfahrt', 'Tageskarte', 'Gruppe']
        ).entries()) {
          text(g, label, 73, 224 + i * 34, 71, 14);
          text(g, ['A', 'B', 'C'][i]!, 161, 224 + i * 34, 48, 15, '#183246');
        }
        for (let i = 0; i < 4; i++)
          for (let j = 0; j < 3; j++) rect(g, '#abb4bc', 245 + j * 17, 266 + i * 24, 12, 16);
        rect(g, '#75cf7a', 245, 211, 49, 8);
        rect(g, '#4d5e68', 22, 354, 192, 35);
        rect(g, '#152027', 46, 452, 230, 72);
        rect(g, '#86939a', 49, 499, 224, 22);
        if (brand === 'db') symbol(g, 'DB', 160, 586, 64);
      });
    } else if (kind === 'validator') {
      m.box(b, 0, 0.57, 0, 0.086, 1.14, 0.09, steel);
      m.box(b, 0, 1.154, 0, 0.246, 0.414, 0.24, 0x196eac);
      m.box(b, 0, 1.378, 0, 0.245, 0.045, 0.241, dark);
      for (const s of [-1, 1]) {
        m.box(b, 0, 1.23, s * 0.122, 0.183, 0.067, 0.022, 0xc9d369);
        m.box(b, 0, 1.12, s * 0.122, 0.194, 0.037, 0.022, 0x111c24);
      }
    } else {
      m.box(b, 0, 1.075, 0, 0.385, 2.15, 0.226, plate);
      this.signs.add('help' + brand, shift(b, 0, 1.484), 0.357, 1.25, 0.236, 160, 560, (g) => {
        rect(g, hex(plate), 0, 0, 160, 560);
        text(g, 'i', 80, 89, 131, 166);
        rect(g, '#de2d26', 0, 189, 160, 78);
        text(g, 'SOS', 80, 231, 132, 58);
        rect(g, '#bec7cb', 8, 268, 144, 282);
        for (let i = 0; i < 6; i++) rect(g, '#3c494c', 40, 301 + i * 11, 80, 4);
        disc(g, 80, 418, 25, '#d82124');
        disc(g, 80, 501, 25, '#006398');
      });
    }
  }
  clock(b: Pose) {
    this.parts.box(b, 0, 1.34, 0, 0.12, 2.68, 0.12, dark);
    this.parts.box(b, 0, 0.17, 0, 0.21, 0.34, 0.21, steel);
    const face = shift(b, 0, 3);
    this.signs.add('clock', face, 0.96, 0.96, 0.164, 256, 256, dial);
    this.clocks.poses.push(face);
  }
  lamp(b: Pose) {
    this.parts.box(b, 0, 2.82, 0, 0.119, 5.64, 0.119, dark);
    this.parts.box(b, 0, 0.41, 0, 0.208, 0.82, 0.208, steel);
    this.parts.box(b, 0, 5.618, 0, 0.12, 0.092, 2.32, dark);
    for (const s of [-1, 1]) {
      this.parts.box(b, 0, 5.68, s * 1.04, 0.89, 0.134, 0.38, 0x68727b);
      this.lights.box(b, 0, 5.59, s * 1.04, 0.815, 0.049, 0.317, 0xfff4d7);
    }
  }
}
