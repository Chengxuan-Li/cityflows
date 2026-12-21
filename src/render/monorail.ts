import { Container, Graphics } from 'pixi.js';
import { parallelOffset } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';

type Line = Extract<ContextFeature, { kind: 'line' }>;

/** A guideway deck's width when OSM maps none (the Frankfurt Airport SkyLine's, about 3.8 m). */
export const monorailDeckM = 3.8;

/** The 2D guideway's colours: the 3D deck's concrete (render3d/monorail.ts), its edges and the
 * centre guide rail. Like rail, the same in the light and the dark map. */
export const monorailColours = { deck: 0xc8c5bb, edge: 0x8f948f, guide: 0x6b6f6c };

export interface MonorailBand {
  line: readonly Vec2[];
  widthM: number;
  /** The map grade it draws at: a bridge's layer (at least 1), else 0. */
  grade: number;
}

/** Each monorail line's deck band and grade. */
export function monorailBands(features: readonly ContextFeature[]): MonorailBand[] {
  return features
    .filter((f): f is Line => f.kind === 'line' && f.class === 'monorail')
    .map((f) => ({
      line: f.line,
      // Kept to 2..8 m and layer 5, as the 3D deck (render3d/monorail.ts).
      widthM: Math.min(8, Math.max(2, f.widthM ?? monorailDeckM)),
      grade: f.bridge ? Math.min(5, Math.max(1, f.layer ?? 1)) : 0,
    }));
}

/** The deck bands with 0.25 m edges and a 0.2 m centre guide line, a container per grade. */
export function drawMonorail(features: readonly ContextFeature[]) {
  const grades = new Map<number, Container>();
  for (const band of monorailBands(features)) {
    let container = grades.get(band.grade);
    if (!container) {
      grades.set(band.grade, (container = new Container()));
      container.addChild(new Graphics());
    }
    const g = container.children[0] as Graphics;
    const half = band.widthM / 2;
    const left = parallelOffset(band.line, -half),
      right = parallelOffset(band.line, half);
    if (left.length < 2 || right.length < 2) continue;
    g.poly([...left, ...right.reverse()]).fill(monorailColours.deck);
    const stroke = (points: readonly Vec2[], width: number, color: number) => {
      g.moveTo(points[0]!.x, points[0]!.y);
      for (const p of points.slice(1)) g.lineTo(p.x, p.y);
      g.stroke({ color, width, join: 'round' });
    };
    for (const side of [-1, 1])
      stroke(parallelOffset(band.line, side * (half - 0.125)), 0.25, monorailColours.edge);
    stroke(band.line, 0.2, monorailColours.guide);
  }
  return grades;
}
