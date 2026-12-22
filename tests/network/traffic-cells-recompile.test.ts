import { expect, it } from 'vitest';
import { createEditor } from '../../src/editor';
import { town } from '../../src/fixtures/town';
import { buildCellArchive } from '../../src/network/cell-archive';
import { createCellRecompiler, firstDifference } from '../../src/network/cell-compile';
import { nodeExtras } from '../../src/network/junctions';
import type { CompileResult } from '../../src/network';

// Traffic cells, phase 5 (docs/decisions/2026-12-17-traffic-cells.md, 4.8): an edit compiles only
// the cells it touches where it keeps the plan's numbering, and the whole city where it does not;
// either way the result is the whole compile's.

function expectSame(a: CompileResult, b: CompileResult) {
  if (!a.ok || !b.ok) throw new Error('Both compile');
  expect(
    firstDifference(a.compiled, b.compiled) ??
      firstDifference(a.compiled.nodes.map(nodeExtras), b.compiled.nodes.map(nodeExtras), '$x'),
  ).toBeNull();
  expect(new Set(a.diagnostics.map((d) => JSON.stringify(d)))).toEqual(
    new Set(b.diagnostics.map((d) => JSON.stringify(d))),
  );
}

it('recompiles the cells an edit touches, and the whole city once it renumbers', () => {
  const editor = createEditor(town());
  const { plan } = buildCellArchive(editor.city, editor.compiled, 'town', {}, 6);
  expect(plan.count).toBeGreaterThan(5);
  const recompiler = createCellRecompiler(editor.city, plan);
  const roads = editor.compiled.roads.filter((road) => road.roadClass !== 'primary');
  const step = (command: Parameters<typeof editor.apply>[0]) => {
    const whole = editor.apply(command);
    if (!whole.ok) throw new Error('The edit compiles');
    const { result, recompiled } = recompiler.compile(editor.city);
    expectSame(result, { ok: true, compiled: whole.compiled, diagnostics: whole.diagnostics });
    return recompiled;
  };
  // A road closed, then another's speed: a few cells each.
  const closed = step({ kind: 'setRoadAccess', roadId: roads[40]!.id, access: { all: 'no' } });
  expect(closed!.length).toBeGreaterThan(0);
  expect(closed!.length).toBeLessThan(plan.count);
  const slower = step({ kind: 'setRoadAttributes', roadId: roads[200]!.id, speedLimitMps: 5 });
  expect(slower!.length).toBeLessThan(plan.count);
  // A road removed renumbers the roads: the whole city, and so for every edit after it.
  expect(step({ kind: 'deleteRoad', roadId: roads[100]!.id })).toBeNull();
  expect(step({ kind: 'setRoadAccess', roadId: roads[300]!.id, access: { all: 'no' } })).toBeNull();
});
