import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { town } from '../../src/fixtures/town';
import { compile, detailAround, type CompiledCity } from '../../src/network';
import { deferredWalkSource } from '../../src/network/compile';
import { receiveWalkReply, walkInput, walkOfInput, walkReply } from '../../src/network/walk-wire';
import type { City } from '../../src/schema';

// Traffic cells, Track 4: the walk graph compiled in a worker from the page's post, both ways a
// structured clone, is the graph compile's deferred step compiles on the page.
function bothWays(city: City, detail?: ReturnType<typeof detailAround>) {
  let deferred = () => {};
  const result = compile(city, (finish) => (deferred = finish), detail ? { detail } : {});
  if (!result.ok) throw new Error('compile');
  const compiled: CompiledCity = result.compiled;
  const source = deferredWalkSource(compiled);
  expect(source).toBe(city);
  const { input: posted, transfer: moved } = walkInput(source!, compiled);
  const input = structuredClone(posted, { transfer: moved });
  const { reply, transfer } = walkReply(walkOfInput(input));
  const viaWorker = receiveWalkReply(structuredClone(reply, { transfer }));
  deferred();
  return { onPage: compiled.walk, viaWorker };
}

function middleOf(city: City) {
  const nodes = Object.values(city.nodes);
  const xs = nodes.map((n) => n.pos.x),
    ys = nodes.map((n) => n.pos.y);
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
}

describe('the walk graph compiled in a worker', () => {
  for (const [name, make] of [
    ['grid5x5', () => grid5x5()],
    ['town', () => town()],
  ] as const)
    for (const detailed of [false, true])
      it(`${name}${detailed ? ', by detail' : ''}: equals the page's`, () => {
        const city = make() as City;
        const { onPage, viaWorker } = bothWays(
          city,
          detailed ? detailAround(middleOf(city), 300) : undefined,
        );
        expect(onPage.links.length).toBeGreaterThan(0);
        expect(isDeepStrictEqual({ ...viaWorker }, { ...onPage })).toBe(true);
      });
});
