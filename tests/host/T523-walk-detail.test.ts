import { afterEach, expect, test, vi } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { createEngineClient } from '../../src/host/client';
import type { HostReply, HostWireRequest } from '../../src/host/protocol';
import { compile, detailAround, withWalkDetail } from '../../src/network';
import { createEngine } from '../../src/sim/engine';
import { scenario, trips } from '../sim/fixtures';

afterEach(() => vi.unstubAllGlobals());

// TASK-523: a moved walk detail goes to the worker as the walk graph and the signals' walk phases
// alone; the worker's city then runs as one patched whole.
test('T523 the worker takes a moved walk detail without the rest of the city', async () => {
  const requests: HostWireRequest[] = [];
  const main = new EventTarget();
  const worker = new EventTarget();
  const deliver = (target: EventTarget, data: unknown) =>
    target.dispatchEvent(new MessageEvent('message', { data }));
  const port = Object.assign(main, {
    postMessage(request: HostWireRequest) {
      requests.push(request);
      const copy = structuredClone(request);
      queueMicrotask(() => deliver(worker, copy));
    },
    terminate: vi.fn(),
  }) as unknown as Worker;
  vi.stubGlobal(
    'self',
    Object.assign(worker, {
      postMessage(message: HostReply, options?: StructuredSerializeOptions) {
        deliver(main, structuredClone(message, options));
      },
    }),
  );
  await import('../../src/host/worker');

  const city = grid5x5();
  const result = compile(city, undefined, { detail: detailAround({ x: 60, y: 60 }, 100, 100) });
  if (!result.ok) throw new Error('compile');
  const input = { compiled: result.compiled, trips: trips(city, 60), scenario: scenario() };
  const client = createEngineClient(port);
  await client.load(input);
  const plain = createEngine();
  plain.load(input);
  await client.step(600);
  plain.step(600);

  const moved = withWalkDetail(city, result.compiled, detailAround({ x: 240, y: 240 }, 100, 100));
  expect(moved.walk.links.length).toBeGreaterThan(0);
  expect(moved.nodes.some((n) => n.signal?.phases.some((p) => p.walk.length))).toBe(true);
  await client.patch(moved);
  plain.patch(moved);
  expect(requests.at(-1)).toMatchObject({ type: 'walkDetail', from: city.version });
  await client.step(1200);
  plain.step(1200);
  expect(await client.hash()).toBe(plain.stateHash());
  client.terminate();
});
