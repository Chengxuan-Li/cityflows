import { describe, expect, it } from 'vitest';
import { advance, finish, type Steps } from './steps';

function* count(n: number, ran: number[]): Steps<number> {
  for (let i = 0; i < n; i++) {
    ran.push(i);
    yield;
  }
  return n;
}

describe('steps', () => {
  it('finish runs every step and gives the result', () => {
    const ran: number[] = [];
    expect(finish(count(5, ran))).toBe(5);
    expect(ran).toEqual([0, 1, 2, 3, 4]);
  });

  it('advance stops at its budget and goes on where it stopped', () => {
    const ran: number[] = [];
    const steps = count(3, ran);
    // A zero budget runs one step a call.
    expect(advance(steps, 0)).toBeUndefined();
    expect(ran).toEqual([0]);
    expect(advance(steps, 0)).toBeUndefined();
    expect(advance(steps, 0)).toBeUndefined();
    expect(advance(steps, 0)).toEqual({ value: 3 });
    expect(ran).toEqual([0, 1, 2]);
  });

  it('advance with time to spare finishes in one call', () => {
    expect(advance(count(100, []), 1000)).toEqual({ value: 100 });
  });
});
