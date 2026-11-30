import { expect, test } from 'vitest';
import { arrivalWakeCheck } from './aircraft-checks';

test('checks successive thresholds on each runway using the follower speed', () => {
  const check = arrivalWakeCheck();
  check.record({ runway: 0, thresholdS: 100, wake: 'super', approachSpeedMps: 71 });
  check.record({ runway: 1, thresholdS: 110, wake: 'heavy', approachSpeedMps: 75 });
  check.record({ runway: 0, thresholdS: 280, wake: 'medium', approachSpeedMps: 70 });
  check.record({ runway: 1, thresholdS: 200, wake: 'heavy', approachSpeedMps: 80 });
  check.record({ runway: 0, thresholdS: 350, wake: 'medium', approachSpeedMps: 70 });
  expect(check.summary()).toMatchObject({
    count: 2,
    pairs: {
      'super>medium': { count: 1 },
      'heavy>heavy': { count: 1 },
    },
  });
  expect(check.summary().worstShortfallS).toBeCloseTo(5.2);
  expect(check.summary().pairs['heavy>heavy']!.worstShortfallS).toBeCloseTo(2.6);
});

test('checks the radar floor even when the pair has no extra wake minimum', () => {
  const check = arrivalWakeCheck();
  check.record({ runway: 0, thresholdS: 100, wake: 'medium', approachSpeedMps: 60 });
  check.record({ runway: 0, thresholdS: 176, wake: 'medium', approachSpeedMps: 60 });
  expect(check.summary()).toMatchObject({
    count: 1,
    pairs: { 'medium>medium': { count: 1 } },
  });
  expect(check.summary().worstShortfallS).toBeCloseTo(1.167);
});
