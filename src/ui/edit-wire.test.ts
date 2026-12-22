import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createEditor, type Command, type Editor } from '../editor';
import { drawRoadCommand } from '../editor/commands/topology';
import { town } from '../fixtures/town';
import { simView } from '../host/sim-view';
import { compile, detailAround, type CompiledCity } from '../network';
import { signalProgramsOf } from '../network/compile';
import { crossingCacheOf } from '../network/crossings';
import { nodeExtras } from '../network/junctions';
import type { City } from '../schema';
import { Assembler, chunksOf } from './chunks';
import { createEditClient } from './edit-client';
import { createEditCopy, type EditReply, type EnginePatch } from './edit-wire';

// Traffic cells, Track 4: an editor whose patches and compiles run on a copy of its city (here in
// this thread, every message a structured clone, as between the page and the worker) leaves the
// same city, compiled city, history and engine city as one that runs them itself.

function withCopy(editor: Editor) {
  const engine: EnginePatch[] = [];
  let listener: (reply: EditReply) => void = () => {};
  const handle = createEditCopy(
    (reply) => listener(structuredClone(reply)),
    (patch) => engine.push(structuredClone(patch)),
  );
  const client = createEditClient(editor, {
    send: (request) => {
      if (request.type !== 'engine') handle(structuredClone(request));
    },
    onReply: (next) => (listener = next),
  });
  return { client, engine };
}

/** What compile leaves beside a compiled city, and the city itself without its lane index. */
function state(editor: Editor) {
  const { laneSpatial, ...compiled } = editor.compiled;
  return {
    city: editor.city,
    compiled,
    laneSpatial: [...new Uint8Array(laneSpatial.data)],
    extras: editor.compiled.nodes.map(nodeExtras),
    programs: signalProgramsOf(editor.compiled),
    crossings: crossingCacheOf(editor.compiled, editor.city),
    history: editor.history,
  };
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

describe('chunks', () => {
  it('build the same tree again, keys in order', () => {
    const tree = {
      list: Array.from({ length: 2500 }, (_, i) => ({ i })),
      record: Object.fromEntries(Array.from({ length: 2100 }, (_, i) => [`r:${i}`, { i }])),
      nested: { a: { b: { c: [1, 2], d: new Map([[1, 2]]) } }, e: new Float64Array([1.5]) },
      empty: { list: [], record: {} },
      none: undefined,
    };
    const pieces = new Assembler();
    for (const chunk of chunksOf(tree, 1000)) pieces.add(structuredClone(chunk));
    expect(isDeepStrictEqual(pieces.root, tree)).toBe(true);
    expect(Object.keys(pieces.root.record as object)).toEqual(Object.keys(tree.record));
  });
});

describe('an edit on a copy of the city', () => {
  for (const detailed of [false, true])
    it(`town${detailed ? ', by detail' : ''}: the same as on the page`, async () => {
      const make = () => {
        const city = town();
        const options = detailed ? { detail: detailAround(middleOf(city), 300) } : {};
        const result = compile(city, undefined, options);
        if (!result.ok) throw new Error('compile');
        return createEditor(city, result);
      };
      const here = make(),
        there = make();
      const { client, engine } = withCopy(there);
      await client.ready;
      const nodes = Object.values(here.city.nodes);
      const [a, b] = [nodes[0]!, nodes.at(-1)!];
      const road = Object.values(here.city.roads).find((r) => r.roadClass !== 'motorway')!;
      const commands: Command[] = [
        drawRoadCommand(
          here.city,
          [
            { kind: 'node', nodeId: a.id, pos: a.pos },
            { kind: 'node', nodeId: b.id, pos: b.pos },
          ],
          { twoWay: true, lanes: 1, roadClass: 'residential', speedKph: 30 },
        ),
        { kind: 'setRoadAccess', roadId: road.id, access: { all: 'no' } },
      ];
      const steps: [string, (e: Editor) => unknown, (e: Editor) => Promise<unknown>][] = [
        ...commands.map(
          (command) =>
            [
              command.kind,
              (e: Editor) => e.apply(command),
              (e: Editor) => e.applyWith(command, client.work),
            ] as [string, (e: Editor) => unknown, (e: Editor) => Promise<unknown>],
        ),
        ['undo', (e) => e.undo(), (e) => e.undoWith(client.work)],
        ['redo', (e) => e.redo(), (e) => e.redoWith(client.work)],
        ['undo', (e) => e.undo(), (e) => e.undoWith(client.work)],
      ];
      for (const [label, sync, async] of steps) {
        const ours = sync(here) as { ok: boolean };
        const theirs = (await async(there)) as { ok: boolean };
        expect(theirs.ok, label).toBe(ours.ok);
        expect(isDeepStrictEqual(state(there), state(here)), label).toBe(true);
        for (const editor of [here, there])
          for (const facility of editor.compiled.parking)
            expect(facility.source).toBe(editor.city.parking![facility.id]);
        if (engine.length) {
          const { laneSpatial, ...sent } = engine.at(-1)!.compiled as CompiledCity;
          const { laneSpatial: index, ...view } = simView(here.compiled);
          expect(isDeepStrictEqual(sent, view), label).toBe(true);
          expect(laneSpatial.byteOffset).toBe(index.byteOffset);
        }
      }
      expect(engine.length).toBeGreaterThan(0);
    });
});
