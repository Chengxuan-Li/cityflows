import { describe, expect, it } from 'vitest';
import { pitchFrame, pitchLines, pitchMarkings } from './pitches';

const rect = (cx: number, cy: number, L: number, W: number, angle: number) =>
  [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([a, b]) => {
    const x = (a! * L) / 2,
      y = (b! * W) / 2;
    return {
      x: cx + x * Math.cos(angle) - y * Math.sin(angle),
      y: cy + x * Math.sin(angle) + y * Math.cos(angle),
    };
  });

describe('pitch markings', () => {
  it('fits a turned pitch with its long axis first', () => {
    const f = pitchFrame(rect(10, -4, 100, 64, 0.6))!;
    expect(f.half.x).toBeCloseTo(50, 5);
    expect(f.half.y).toBeCloseTo(32, 5);
    expect(f.c.x).toBeCloseTo(10, 5);
    expect(f.c.y).toBeCloseTo(-4, 5);
    expect(Math.abs(Math.atan2(f.u.y, f.u.x) % Math.PI)).toBeCloseTo(0.6, 5);
  });

  it('lays out a football pitch, and only a boundary and centre line on a court', () => {
    expect(pitchLines(24, 11)).toHaveLength(5);
    const football = pitchLines(100, 64);
    expect(football.length).toBeGreaterThan(5 + 24);
    for (const [a, b] of football)
      for (const p of [a, b]) {
        expect(Math.abs(p.x)).toBeLessThanOrEqual(50 + 1e-9);
        expect(Math.abs(p.y)).toBeLessThanOrEqual(32 + 1e-9);
      }
  });

  it('marks only pitches near the focus, with faces up', () => {
    const pitch = (x: number) =>
      ({ kind: 'area', class: 'green', sub: 'pitch', rings: [rect(x, 0, 90, 60, 0)] }) as never;
    const park = { kind: 'area', class: 'green', rings: [rect(0, 200, 90, 60, 0)] } as never;
    const m = pitchMarkings([pitch(0), pitch(5000), park], () => 2, { x: 0, y: 0 }, 1500);
    expect(m.count).toBe(1);
    const lines = m.group.getObjectByName('pitch-lines') as import('three').Mesh;
    const normal = lines.geometry.getAttribute('normal');
    expect(normal.getY(0)).toBe(1);
    expect(lines.geometry.getAttribute('position').getY(0)).toBeGreaterThan(2);
    m.dispose();
  });
});
