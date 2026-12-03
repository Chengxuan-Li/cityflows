import { afterEach, expect, test, vi } from 'vitest';
import { createEditor } from '../../src/editor';
import { transitTown } from '../../src/fixtures/transit-plan';
import { createEngineClient } from '../../src/host/client';
import type { HostReply, HostWireRequest } from '../../src/host/protocol';
import { createEngine } from '../../src/sim/engine';
import { scenario, trips } from '../sim/fixtures';

afterEach(() => vi.unstubAllGlobals());

// TASK-489: an edit of the plan's disruptions alone goes to the worker as the disruptions, so that
// its copy of the city keeps its parts and the engine leaves the roads as they are.
test('T489 the worker takes an edit of the disruptions alone without the roads', async () => {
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

  const { city, lines } = transitTown();
  const editor = createEditor(city);
  const input = {
    compiled: editor.compiled,
    trips: trips(editor.city, 40),
    scenario: { ...scenario(), endS: 4000 },
    busService: true,
  };
  const client = createEngineClient(port);
  await client.load(input);
  const plain = createEngine();
  plain.load(input);
  await client.step(600);
  plain.step(600);

  const disruption = { kind: 'cancelTrips', line: lines.ring, fromS: 3.5e4, toS: 3.6e4 } as const;
  expect(editor.apply({ kind: 'setDisruption', disruption }).ok).toBe(true);
  const result = await client.patch(editor.compiled);
  expect(result).toMatchObject({ version: editor.city.version, relocated: 0, rerouted: 0 });
  expect(requests.at(-1)).toMatchObject({ type: 'disrupt', disruptions: [disruption] });
  await client.step(600);
  plain.step(600);
  expect(await client.hash()).toBe(plain.stateHash());

  // Anything else goes whole.
  const road = Object.keys(editor.city.roads)[0]!;
  expect(editor.apply({ kind: 'setRoadAttributes', roadId: road, speedLimitMps: 9 }).ok).toBe(true);
  await client.patch(editor.compiled);
  expect(requests.at(-1)!.type).toBe('patch');
  client.terminate();
});
