import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Mesh,
  MeshLambertMaterial,
  ShapeUtils,
  Vector2,
} from 'three';
import { boxCorners } from '../render/layers/stations';
import { tramStopColors } from '../render/layers/tram-stops';
import type { FurnitureBox } from '../render/station-furniture';
import { tramStopCounts, tramStopSize, type TramStopPlacement } from '../render/tram-stops';
import type { cityHeights } from './heights';
import Flatbush from 'flatbush';
import { boxOf, preparePolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import { paving, platformLevel } from './platforms';
import { liveries } from '../render/rail-brands';
import { lineBadge } from '../render/line-badges';
import { Equipment } from './station-amenities';
import { Parts, Signs, shift, documentCanvas, hex, type CreateCanvas } from './station-parts';
import { rect, symbol, text } from './station-signs';

const dims = {
  /** Paint stands over the island top and the track bed by these heights. */
  tactileLift: 0.015,
  ribLift: 0.025,
  markBed: 0.145,
  markStreet: 0.075,
};
/** Islands, tactile bands and halt marks share one mesh. Sign faces, glazing and
 * steelwork are batched across all stops. */
export class TramStops3D {
  readonly group = new Group();
  readonly paint: Mesh;
  readonly posts: InstancedMesh;
  readonly roofs: InstancedMesh;
  readonly panels: InstancedMesh[] = [];
  readonly counts: ReturnType<typeof tramStopCounts>;
  /** The text of every board and display, for tests. */
  readonly texts: string[] = [];
  readonly islandLevel: (p: Vec2, layer?: number) => number | undefined;

  constructor(
    placements: readonly TramStopPlacement[],
    heights: ReturnType<typeof cityHeights>,
    create: CreateCanvas = documentCanvas,
  ) {
    this.counts = tramStopCounts(placements);
    const grade = (x: number, y: number, layer: number) =>
      heights.terrain.groundAt(x, y) + layer * 5;
    const positions: number[] = [],
      colors: number[] = [];
    const color = new Color();
    const tri = (pts: [number, number, number][], hex: number, shade = 1) => {
      color.setHex(hex).multiplyScalar(shade);
      for (const p of pts) {
        positions.push(...p);
        colors.push(color.r, color.g, color.b);
      }
    };
    const quad = (pts: [number, number, number][], hex: number, shade = 1) => {
      tri([pts[0]!, pts[1]!, pts[2]!], hex, shade);
      tri([pts[0]!, pts[2]!, pts[3]!], hex, shade);
    };
    const { islandM } = tramStopSize;
    const islands = placements.filter((p) => p.ring.length && !p.shared);
    const index = islands.length ? new Flatbush(islands.length) : null;
    const contains = islands.map((p) => {
      const b = boxOf(p.ring);
      index!.add(b.minX, b.minY, b.maxX, b.maxY);
      return preparePolygon(p.ring);
    });
    index?.finish();
    this.islandLevel = (p, layer) => {
      for (const i of index?.search(p.x, p.y, p.x, p.y) ?? []) {
        const stop = islands[i]!;
        if ((layer === undefined || stop.layer === layer) && contains[i]!(p))
          return stop.layer * 5 + islandM;
      }
    };

    const parts = new Parts(),
      lights = new Parts(),
      posts = new Parts(),
      roofs = new Parts(),
      signs = new Signs(),
      trim = new Signs();
    const equipment = new Equipment(parts, lights, trim);
    for (const p of placements) {
      if (p.ring.length && !p.shared) {
        const ring = p.ring.slice(0, -1);
        const top = (v: { x: number; y: number }, lift = 0): [number, number, number] => [
          v.x,
          grade(v.x, v.y, p.layer) + islandM + lift,
          v.y,
        ];
        const foot = (v: { x: number; y: number }): [number, number, number] => [
          v.x,
          grade(v.x, v.y, p.layer),
          v.y,
        ];
        const contour = ring.map((v) => new Vector2(v.x, v.y));
        for (const [a, b, c] of ShapeUtils.triangulateShape(contour, []))
          tri([top(ring[a!]!), top(ring[b!]!), top(ring[c!]!)], tramStopColors.island);
        // Kerbs: a shade darker than the top, like the sides of the tram beds.
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]!,
            b = ring[(i + 1) % ring.length]!;
          quad([top(a), top(b), foot(b), foot(a)], tramStopColors.island, 0.72);
        }
        if (p.tactile) {
          const half = tramStopSize.tactileWidthM / 2;
          for (let i = 1; i < p.tactile.length; i++) {
            const a = p.tactile[i - 1]!,
              b = p.tactile[i]!,
              length = Math.hypot(b.x - a.x, b.y - a.y);
            const nx = (-(b.y - a.y) / length) * half,
              ny = ((b.x - a.x) / length) * half;
            quad(
              [
                top({ x: a.x - nx, y: a.y - ny }, dims.tactileLift),
                top({ x: b.x - nx, y: b.y - ny }, dims.tactileLift),
                top({ x: b.x + nx, y: b.y + ny }, dims.tactileLift),
                top({ x: a.x + nx, y: a.y + ny }, dims.tactileLift),
              ],
              tramStopColors.tactile,
            );
            for (let d = 0.3; d < length; d += 0.6) {
              const t = d / length,
                x = a.x + (b.x - a.x) * t,
                y = a.y + (b.y - a.y) * t,
                ux = ((b.x - a.x) / length) * 0.03,
                uy = ((b.y - a.y) / length) * 0.03;
              quad(
                [
                  top({ x: x - nx - ux, y: y - ny - uy }, dims.ribLift),
                  top({ x: x - nx + ux, y: y - ny + uy }, dims.ribLift),
                  top({ x: x + nx + ux, y: y + ny + uy }, dims.ribLift),
                  top({ x: x + nx - ux, y: y + ny - uy }, dims.ribLift),
                ],
                tramStopColors.rib,
              );
            }
          }
        }
      }
      for (const m of p.marks) {
        const lift = m.embedded ? dims.markStreet : dims.markBed;
        quad(
          boxCorners(m).map(
            (v) => [v.x, grade(v.x, v.y, p.layer) + lift, v.y] as [number, number, number],
          ),
          tramStopColors.mark,
        );
      }
      const brand = p.brand ?? 'generic',
        { metal, plate } = liveries[brand];
      const pose = (b: FurnitureBox) => ({
        ...b,
        z: p.shared
          ? heights.terrain.groundAt(b.x, b.y) + platformLevel(p.shared, b)
          : grade(b.x, b.y, p.layer) + islandM,
      });
      for (const box of p.boards) {
        const b = pose(box);
        const w = box.length;
        posts.box(b, 0, 1.465, 0, 0.099, 2.93, 0.099, metal);
        posts.box(b, 0, 0.405, 0, 0.154, 0.81, 0.154, 0x9aa5a9);
        parts.box(b, 0, 2.12, 0, w + 0.042, 0.556, 0.126, metal);
        parts.box(b, 0, 1.742, 0, 0.74, 0.175, 0.125, metal);
        trim.add('lines' + p.lines.join(), shift(b, 0, 1.742), 0.72, 0.162, 0.136, 360, 81, (g) => {
          rect(g, '#fff', 0, 0, 360, 81);
          text(g, p.lines.join('  ') || 'Tram', 180, 43, 331, 60, '#132630');
        });
        signs.add('board' + brand + p.name, shift(b, 0, 2.51), w, 1.35, 0.14, 640, 480, (g) => {
          symbol(g, 'H', 320, 133, 256);
          rect(g, '#fff', 0, 286, 640, 194);
          rect(g, hex(plate), 0, 430, 640, 50);
          text(g, p.name, 320, 360, 590, 89, '#142830');
          text(g, brand === 'vgf' ? 'VGF' : 'Tram', 320, 457, 550, 36);
        });
        this.texts.push(p.name);
      }
      if (p.display) {
        const b = pose(p.display),
          w = p.display.length;
        for (const side of [-1, 1])
          posts.box(b, side * (w / 2 - 0.14), 1.12, 0, 0.064, 2.24, 0.066, metal);
        parts.box(b, 0, 2.05, 0, w + 0.075, 0.835, 0.155, 0x262f36);
        parts.box(b, 0, 2.49, 0, w + 0.13, 0.058, 0.28, metal);
        const label = p.name + '\n' + p.lines.join('  ');
        this.texts.push(label);
        signs.add('display' + brand + label, shift(b, 0, 2.05), w, 0.78, 0.17, 600, 390, (g) => {
          rect(g, '#12191c', 0, 0, 600, 390);
          rect(g, hex(plate), 0, 0, 600, 103);
          text(g, p.name, 20, 56, 553, 61, '#fff', 'left');
          text(g, brand === 'vgf' ? 'Straßenbahn' : 'Tram', 22, 162, 548, 50, '#ffba46', 'left');
          for (const [i, line] of p.lines.slice(0, 4).entries()) {
            const badge = lineBadge('tram', line, {
              region: brand === 'vgf' ? 'rhein-main' : null,
            });
            rect(g, badge.background, 20 + i * 142, 222, 129, 110);
            text(g, line, 84 + i * 142, 281, 115, 74, badge.color);
          }
        });
      }
      for (const box of p.shelters) {
        const b = pose(box),
          l = b.length,
          d = b.width,
          back = p.back * (d / 2 - 0.06);
        for (const s of [-1, 1]) {
          const u = s * (l / 2 - 0.07);
          for (const v of [-back, back]) posts.box(b, u, 1.31, v, 0.078, 2.62, 0.078, metal);
          equipment.glass.box(b, u, 1.27, 0, 0.029, 2.24, d - 0.13, 0x99d4e6);
          for (const y of [0.15, 1.285, 1.375, 2.42])
            parts.box(b, u, y, 0, 0.045, 0.036, d - 0.12, metal);
          parts.box(b, 0, 2.624, s * (d / 2 + 0.023), l + 0.13, 0.19, 0.072, metal);
          parts.box(b, 0, 2.733, s * (d / 2 + 0.024), l + 0.16, 0.037, 0.089, 0xc4d1d0);
        }
        roofs.box(b, 0, 2.643, 0, l + 0.1, 0.079, d + 0.1, 0xc1d0d2);
        const n = Math.ceil(l / 1.5);
        for (let k = 0; k < n; k++) {
          const u = ((k + 0.5) * l) / n - l / 2;
          equipment.glass.box(b, u, 1.28, back, l / n - 0.03, 2.25, 0.027, 0x8fcbd9);
          if (k) {
            parts.box(b, u - l / n / 2, 1.31, back, 0.056, 2.62, 0.076, metal);
            parts.box(b, u - l / n / 2, 2.54, 0, 0.06, 0.14, d, metal);
          }
        }
        for (const y of [0.15, 1.285, 1.375, 2.42])
          parts.box(b, 0, y, back, l, 0.035, 0.049, y > 1 && y < 2 ? 0xf6f5ee : metal);
        lights.box(b, 0, 2.508, -back * 0.82, l - 0.42, 0.065, 0.114, 0xfff3dc);
        const face = { ...b, heading: b.heading + (p.back > 0 ? Math.PI : 0) };
        if (p.bench !== false && l >= 3.1 && d >= 0.9)
          equipment.bench(shift(face, -0.37, 0, -Math.abs(back) + 0.39), brand);
        if (l >= 4) {
          const frame = shift(face, l / 2 - 0.93, 1.35, -Math.abs(back) + 0.069);
          parts.box(frame, 0, 0, 0, 1.1, 1.59, 0.083, metal);
          trim.add('routes' + p.stop, frame, 1.025, 1.52, 0.096, 360, 528, (g) => {
            rect(g, '#fff', 0, 0, 360, 528);
            rect(g, hex(plate), 0, 0, 360, 79);
            text(g, p.name, 180, 42, 324, 45);
            for (const [i, line] of p.lines.slice(0, 5).entries()) {
              const badge = lineBadge('tram', line, {
                region: brand === 'vgf' ? 'rhein-main' : null,
              });
              const y = 106 + i * 82;
              rect(g, badge.background, 16, y, 82, 60);
              text(g, line, 57, y + 31, 71, 37, badge.color);
              rect(g, badge.background, 107, y + 28, 227, 7);
              for (let j = 0; j < 6; j++) {
                rect(g, badge.background, 115 + j * 41, y + 19, 10, 25);
                rect(g, '#fff', 117 + j * 41, y + 27, 6, 8);
              }
            }
          });
        }
      }
    }

    const geometry = new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(positions, 3))
      .setAttribute('color', new Float32BufferAttribute(colors, 3));
    const uv: number[] = [];
    for (let i = 0; i < positions.length; i += 3) uv.push(positions[i]! / 2, positions[i + 2]! / 2);
    geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    geometry.computeVertexNormals();
    this.paint = new Mesh(
      geometry,
      new MeshLambertMaterial({ vertexColors: true, side: DoubleSide, map: paving() }),
    );
    this.paint.receiveShadow = true;
    if (positions.length) this.group.add(this.paint);

    this.posts = posts.build(this.group);
    this.roofs = roofs.build(this.group);
    parts.build(this.group);
    lights.build(this.group, 'light');
    equipment.build(this.group, create);
    this.panels = signs.build(this.group, create);
    trim.build(this.group, create);
  }
}
