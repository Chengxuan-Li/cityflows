import { expect, test } from 'vitest';
import { importGenerated } from '../../src/importers/generated';
import type { ImportMessage } from '../../src/importers/worker';
import type { GeneratedCityOptions } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-464: the dialog's worker makes the city `importGenerated` makes, through the message path
// (a structured clone, as postMessage copies it).

test(
  "T464 the worker's city equals importGenerated's",
  async () => {
    const options: GeneratedCityOptions = { pattern: 'organic', seed: 3, blocks: 5 };
    const messages: ImportMessage[] = [];
    const scope = {
      postMessage: (message: ImportMessage) => messages.push(structuredClone(message)),
      onmessage: null as ((event: { data: GeneratedCityOptions }) => void) | null,
    };
    Object.assign(globalThis, { self: scope });
    await import('../../src/ui/new-city/worker');
    scope.onmessage!({ data: options });
    expect(messages.map((m) => m.type)).toEqual(['progress', 'result']);
    const last = messages.at(-1)!;
    if (last.type !== 'result' || !last.result.ok) throw new Error('The worker made no city');
    const direct = importGenerated(options);
    if (!direct.ok) throw new Error('importGenerated made no city');
    expect(JSON.stringify(last.result.city)).toBe(JSON.stringify(direct.city));
    expect(last.result.city.geo!.source.kind).toBe('generated');
  },
  limit(60_000),
);
