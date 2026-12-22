import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { openFreiburg } from '../../bench/freiburg';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { buildFootbridges, liftCanopies } from '../../src/render3d/footbridges';
import { cityHeights } from '../../src/render3d/heights';
import type { ContextFeature } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-523: the 3D build lifts the footbridge canopies before it builds the footbridge model (its
// first frame waited 2.7 s on the model on the Lübeck region). The roofs it lifts, and how high,
// are the model's.
test.each([
  ['freiburg', 2],
  ['luebeck', 0],
] as const)(
  '%s: the canopies without the footbridge model are its canopies',
  async (id, atLeast) => {
    const project = id === 'freiburg' ? await openFreiburg() : await openBundled(id);
    const result = compile(project.city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const city = paintedCity(result.compiled);
    const source = project.city;
    const features = source.context?.features ?? [];
    const lifted = (out: ContextFeature[]) =>
      out.flatMap((f, i) =>
        f !== features[i] && f.kind === 'area' ? [[i, f.minHeightM] as const] : [],
      );
    // Fresh heights each: the canopies are kept per heights.
    const alone = lifted(liftCanopies(city, source, cityHeights(city, source), features));
    const heights = cityHeights(city, source);
    buildFootbridges(city, source, heights);
    const model = lifted(liftCanopies(city, source, heights, features));
    expect(alone).toEqual(model);
    expect(model.length).toBeGreaterThanOrEqual(atLeast);
  },
  limit(180_000),
);
