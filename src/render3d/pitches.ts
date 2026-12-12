import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshLambertMaterial,
} from 'three';
import type { City } from '../schema';

// The model city's sports pitches (docs/decisions/2026-12-09-model-city-style.md): mown stripes
// and white lines on the map's pitches near the camera, as a model maker paints them. Display
// only. A pitch is fitted with its smallest bounding rectangle; a football-sized one gets a
// football layout scaled to it, a smaller court a boundary and a centre line.

type Features = NonNullable<City['context']>['features'];
type P = { x: number; y: number };

/** The smallest rectangle round `ring` with a side along one of its edges: centre, unit long
 * axis, and half its length and width. */
export function pitchFrame(ring: readonly P[]) {
  let best: { c: P; u: P; half: P; area: number } | undefined;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1e-6) continue;
    const u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    let minU = Infinity,
      maxU = -Infinity,
      minV = Infinity,
      maxV = -Infinity;
    for (const p of ring) {
      const pu = p.x * u.x + p.y * u.y,
        pv = -p.x * u.y + p.y * u.x;
      minU = Math.min(minU, pu);
      maxU = Math.max(maxU, pu);
      minV = Math.min(minV, pv);
      maxV = Math.max(maxV, pv);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (best && area >= best.area) continue;
    const cu = (minU + maxU) / 2,
      cv = (minV + maxV) / 2;
    best = {
      c: { x: cu * u.x - cv * u.y, y: cu * u.y + cv * u.x },
      u,
      half: { x: (maxU - minU) / 2, y: (maxV - minV) / 2 },
      area,
    };
  }
  if (!best) return;
  // The long axis first.
  if (best.half.y > best.half.x)
    return {
      c: best.c,
      u: { x: -best.u.y, y: best.u.x },
      half: { x: best.half.y, y: best.half.x },
    };
  return { c: best.c, u: best.u, half: best.half };
}

/** The lines of a pitch `L` by `W` m in its own frame (x along, y across, centred), as segments. */
export function pitchLines(L: number, W: number): [P, P][] {
  const hx = L / 2,
    hy = W / 2;
  const box = (x0: number, y0: number, x1: number, y1: number): [P, P][] => [
    [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
    ],
    [
      { x: x1, y: y0 },
      { x: x1, y: y1 },
    ],
    [
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
    [
      { x: x0, y: y1 },
      { x: x0, y: y0 },
    ],
  ];
  const lines = [
    ...box(-hx, -hy, hx, hy),
    [
      { x: 0, y: -hy },
      { x: 0, y: hy },
    ] as [P, P],
  ];
  const football = L >= 45 && W >= 28 && L / W > 1.15 && L / W < 2.4;
  if (!football) return lines;
  // FIFA's Laws of the Game for a 105 x 68 m pitch, scaled to this one.
  const s = Math.min(L / 105, W / 68);
  const circle = 9.15 * s;
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * 2 * Math.PI,
      b = ((i + 1) / 24) * 2 * Math.PI;
    lines.push([
      { x: Math.cos(a) * circle, y: Math.sin(a) * circle },
      { x: Math.cos(b) * circle, y: Math.sin(b) * circle },
    ]);
  }
  for (const side of [-1, 1]) {
    const goal = side * hx;
    for (const [depth, width] of [
      [16.5, 40.3],
      [5.5, 18.3],
    ] as const) {
      const d = depth * s,
        w = (width * s) / 2;
      const inner = goal - side * d;
      lines.push(
        [
          { x: goal, y: -w },
          { x: inner, y: -w },
        ],
        [
          { x: inner, y: -w },
          { x: inner, y: w },
        ],
        [
          { x: inner, y: w },
          { x: goal, y: w },
        ],
      );
    }
  }
  return lines;
}

/** Stripes and lines on the pitches within `radiusM` of `focus`. */
export function pitchMarkings(
  features: Features,
  groundAt: (x: number, z: number) => number,
  focus: P,
  radiusM: number,
) {
  const lines: number[] = [],
    stripes: number[] = [],
    stripeColours: number[] = [];
  let count = 0;
  for (const f of features) {
    if (f.kind !== 'area' || f.class !== 'green' || f.sub !== 'pitch' || !f.rings[0]) continue;
    const ring = f.rings[0];
    const c0 = ring[0]!;
    if (Math.hypot(c0.x - focus.x, c0.y - focus.y) > radiusM) continue;
    const frame = pitchFrame(ring);
    if (!frame || frame.half.x < 8 || frame.half.y < 5 || frame.half.x > 80) continue;
    count++;
    const { c, u, half } = frame;
    // The lines a metre inside the mapped outline.
    const L = 2 * half.x - 2,
      W = 2 * half.y - 2;
    const world = (p: P) => ({ x: c.x + p.x * u.x - p.y * u.y, y: c.y + p.x * u.y + p.y * u.x });
    const height = (p: P) => groundAt(p.x, p.y) + 0.07;
    const quad = (
      out: number[],
      a: P,
      b: P,
      d: P,
      e: P,
      lift: number,
      colour?: [number, number, number],
    ) => {
      for (const p of [a, b, d, a, d, e]) {
        out.push(p.x, height(p) + lift, p.y);
        if (colour) stripeColours.push(...colour);
      }
    };
    // Mown stripes across the long axis, about 6 m wide.
    const n = Math.max(2, Math.round((2 * half.x) / 6));
    for (let i = 0; i < n; i++) {
      const x0 = -half.x + (i * 2 * half.x) / n,
        x1 = -half.x + ((i + 1) * 2 * half.x) / n;
      const colour: [number, number, number] = i % 2 ? [0.4, 0.6, 0.26] : [0.35, 0.53, 0.22];
      quad(
        stripes,
        world({ x: x0, y: -half.y }),
        world({ x: x1, y: -half.y }),
        world({ x: x1, y: half.y }),
        world({ x: x0, y: half.y }),
        0,
        colour,
      );
    }
    const w = 0.18;
    for (const [a, b] of pitchLines(L, W)) {
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nx = (-(b.y - a.y) / l) * w,
        ny = ((b.x - a.x) / l) * w;
      quad(
        lines,
        world({ x: a.x + nx, y: a.y + ny }),
        world({ x: b.x + nx, y: b.y + ny }),
        world({ x: b.x - nx, y: b.y - ny }),
        world({ x: a.x - nx, y: a.y - ny }),
        0.03,
      );
    }
  }
  const group = new Group();
  group.name = 'pitch-markings';
  const meshes: Mesh[] = [];
  const add = (positions: number[], colours: number[] | undefined, name: string) => {
    if (!positions.length) return;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    if (colours) geometry.setAttribute('color', new Float32BufferAttribute(colours, 3));
    // Flat and facing up: the map's y is the world's z, which mirrors the winding, so the faces
    // are drawn from both sides with the normal set.
    const normals = new Float32Array(positions.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    const material = new MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: !!colours,
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.receiveShadow = true;
    meshes.push(mesh);
    group.add(mesh);
  };
  add(stripes, stripeColours, 'pitch-stripes');
  add(lines, undefined, 'pitch-lines');
  return {
    group,
    count,
    dispose() {
      for (const m of meshes) {
        m.geometry.dispose();
        (m.material as MeshLambertMaterial).dispose();
      }
      group.removeFromParent();
    },
  };
}
