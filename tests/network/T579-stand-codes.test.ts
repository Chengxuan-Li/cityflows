import { describe, expect, it } from 'vitest';
import {
  airsideObstacles,
  alternativeLines,
  standCode,
  taxiEdgeCodes,
  type CodeEdge,
} from '../../src/network/airside-codes';

// TASK-579: the stand and taxi edge code rules that held Frankfurt's apron to small codes. A MARS
// stand's overlapping positions (D5 and D5A, 16 m apart) are alternatives and do not limit each
// other's code; nor do a taxiway's colour-coded alternative centre lines (N, N BLUE, N ORANGE).

const none = airsideObstacles([]);
const stand = (x: number, y: number, heading = Math.PI / 2, ref?: string) => ({
  pos: { x, y },
  heading,
  ref,
});

describe('stand codes', () => {
  it('a MARS pair 16 m apart: each takes the code it would alone', () => {
    const a = stand(0, 0, Math.PI / 2, 'D5'),
      b = stand(16, 0, Math.PI / 2 + 0.17, 'D 5a');
    expect(standCode(a, [a, b], none)).toBe('F');
    expect(standCode(b, [a, b], none)).toBe('F');
  });

  it('two stands of their own 20 m apart limit each other (a row of small stands)', () => {
    const a = stand(0, 0, Math.PI / 2, 'V126'),
      b = stand(20, 0, Math.PI / 2, 'V127');
    expect(standCode(a, [a, b], none)).toBe('A');
  });

  it('a nose-in stand: the nose may come near the terminal, the rest keeps the clearance', () => {
    // A terminal wall 3 m beyond the nose (facing south: y grows to the south).
    const terminal = airsideObstacles([
      [
        { x: -100, y: -3 },
        { x: 100, y: -3 },
        { x: 100, y: -60 },
        { x: -100, y: -60 },
      ],
    ]);
    const s = stand(0, 0, -Math.PI / 2);
    expect(standCode(s, [s], terminal)).toBe('F');
    // A wall across the wing keeps the clearance.
    const wing = airsideObstacles([
      [
        { x: 30, y: 10 },
        { x: 60, y: 10 },
        { x: 60, y: 40 },
        { x: 30, y: 40 },
      ],
    ]);
    expect(standCode(s, [s], wing)).not.toBe('F');
  });

  it('stands side by side for two narrowbodies still limit each other', () => {
    // 45 m apart nose-in: two code C aircraft (36 m span, 4.5 m clearance) fit, two D do not.
    const a = stand(0, 0),
      b = stand(45, 0);
    expect(standCode(a, [a, b], none)).toBe('C');
    expect(standCode(b, [a, b], none)).toBe('C');
  });
});

describe('taxi edge codes', () => {
  const line = (y: number, ref?: string, from = `a${y}`, to = `b${y}`): CodeEdge => ({
    from,
    to,
    line: [
      { x: 0, y },
      { x: 400, y },
    ],
    kind: 'taxiway',
    layer: 0,
    ref,
  });

  it('a taxiway and its colour-coded line 30 m beside it keep their code', () => {
    const edges = [line(0, 'N'), line(30, 'N BLUE')];
    const codes = taxiEdgeCodes(edges, none, 'F', edges);
    expect([...codes.values()]).toEqual(['F', 'F']);
    expect(alternativeLines({ ref: 'N' }, { ref: 'n orange' })).toBe(true);
  });

  it('two taxiways of other names 30 m apart limit each other', () => {
    const edges = [line(0, 'N'), line(30, 'M')];
    const codes = taxiEdgeCodes(edges, none, 'F', edges);
    expect([...codes.values()]).toEqual(['A', 'A']);
    expect(alternativeLines({ ref: 'N' }, { ref: 'N' })).toBe(false);
    // Zurich's Link 5 and Link 6 are two taxiways.
    expect(alternativeLines({ ref: 'Link 5' }, { ref: 'Link 6' })).toBe(false);
    expect(alternativeLines({}, { ref: 'N' })).toBe(false);
  });
});
