import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../network';
import type { Vec2 } from '../geo/vec2';
import { focusAround } from './focus';
import { placeDetailsIn, placeDetailsNearSteps } from './street';

const finish = <T>(steps: Generator<unknown, T>) => {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
};

test('TASK-523 trees and street furniture placed round a square alone are the whole focus’s there', () => {
  const imported = importOsmCached(readFileSync('fixtures/osm/luebeck-altstadt.osm', 'utf8'), {
    importerVersion: 'test',
  });
  if (!imported.ok) throw new Error('Import failed');
  const result = compile(imported.city);
  if (!result.ok) throw new Error('Compile failed');
  const city = result.compiled;
  const source = imported.city;
  const xs = city.nodes.map((n) => n.pos.x),
    ys = city.nodes.map((n) => n.pos.y);
  const middle = {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
  const focus = focusAround(middle, 1000);
  const near = focusAround({ x: middle.x + 200, y: middle.y - 100 }, 300);
  const whole = placeDetailsIn(city, source, focus);
  const start = performance.now();
  const alone = finish(placeDetailsNearSteps(city, source, focus, near));
  const aloneMs = performance.now() - start;
  const inNear = (p: Vec2) =>
    p.x >= near.minX && p.x <= near.maxX && p.y >= near.minY && p.y <= near.maxY;
  const trees = (placed: typeof whole) =>
    placed.trees.trees
      .filter((t) => inNear(t.pos))
      .map((t) => `${t.source} ${t.pos.x.toFixed(3)} ${t.pos.y.toFixed(3)} ${t.heightM.toFixed(3)}`)
      .sort();
  const lamps = (placed: typeof whole) =>
    placed.street.lamps
      .filter((l) => inNear(l.pos))
      .map((l) => `${l.source} ${l.pos.x.toFixed(3)} ${l.pos.y.toFixed(3)}`)
      .sort();
  const a = trees(whole),
    b = trees(alone);
  const missing = a.filter((t) => !b.includes(t)),
    extra = b.filter((t) => !a.includes(t));
  console.info('near placement', {
    whole: a.length,
    alone: b.length,
    missing: missing.length,
    extra: extra.length,
    aloneMs: Math.round(aloneMs),
  });
  expect(a.length).toBeGreaterThan(100);
  expect(missing).toEqual([]);
  expect(extra).toEqual([]);
  expect(lamps(alone)).toEqual(lamps(whole));
});
