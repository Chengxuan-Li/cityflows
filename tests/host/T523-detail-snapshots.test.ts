import { afterEach, expect, test, vi } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { createEngineClient } from '../../src/host/client';
import type { HostReply, HostWireRequest } from '../../src/host/protocol';
import { compile, detailAround, withWalkDetail } from '../../src/network';
import { scenario, trips } from '../sim/fixtures';

afterEach(() => vi.unstubAllGlobals());

// TASK-523: the page takes a moved walk detail in the step that sends it to the worker, so a
// snapshot asked for after that step must be answered behind the patch, on the moved walk: not
// share the reply of one asked for before it (the old walk, read against the new graph).
test('T523 a snapshot asked for after a walk-detail patch is answered on the moved walk', async () => {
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
  const client = createEngineClient(port);
  await client.load({ compiled: result.compiled, trips: trips(city, 60), scenario: scenario() });
  await client.step(600);
  const moved = withWalkDetail(city, result.compiled, detailAround({ x: 240, y: 240 }, 100, 100));
  expect(moved.walk.links.length).not.toBe(result.compiled.walk.links.length);

  const before = client.snapshot();
  const patched = client.patch(moved);
  const after = client.snapshot();
  expect(after).not.toBe(before);
  expect(requests.slice(-3).map((r) => r.type)).toEqual(['snapshot', 'walkDetail', 'snapshot']);
  const [old, , fresh] = await Promise.all([before, patched, after]);
  expect(old.signals!.walk.length).toBe(result.compiled.walk.links.length);
  expect(fresh.signals!.walk.length).toBe(moved.walk.links.length);
  client.terminate();
});
