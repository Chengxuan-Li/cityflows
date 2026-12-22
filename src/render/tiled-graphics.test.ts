import { Graphics } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { type Pen, TiledGraphics, replayable } from './tiled-graphics';

const everywhere = { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 };

/** The shapes a set of Graphics would draw, in order: action, style and the shapes' points. */
function drawn(list: readonly Graphics[]) {
  return list.flatMap((graphics) =>
    graphics.context.instructions.map((instruction) => {
      if (instruction.action === 'texture') return ['texture'];
      const { style, path, hole } = instruction.data;
      return [
        instruction.action,
        style.color,
        style.alpha,
        'width' in style ? style.width : undefined,
        path.shapePath.shapePrimitives.map(({ shape }) =>
          'points' in shape ? [...(shape.points as number[])] : [shape.type],
        ),
        hole?.shapePath.shapePrimitives.length ?? 0,
      ];
    }),
  );
}

function built(tiled: TiledGraphics): Graphics[] {
  return tiled.children.flatMap((layer) => layer.children as Graphics[]);
}

function scene(pen: Pen) {
  pen.poly([0, 0, 10, 0, 10, 10], true).fill({ color: 0x112233, alpha: 0.5 });
  pen
    .poly([
      { x: 0, y: 0 },
      { x: 5, y: 5 },
    ])
    .stroke({ color: 0x445566, width: 2 });
  pen.circle(3, 3, 1).fill(0x778899);
  pen.rect(1, 1, 2, 2).cut();
  pen.moveTo(0, 0).lineTo(4, 4).stroke({ color: 0xabcdef, width: 1 });
  pen.lineTo(8, 0).stroke();
  pen.roundRect(0, 0, 4, 4, 1).fill(0x123456).stroke({ color: 0x654321, width: 0.5 });
}

describe('TiledGraphics', () => {
  it('replays a tile as the same drawing as a Graphics', () => {
    const direct = new Graphics();
    scene(direct);
    const tiled = new TiledGraphics(1000);
    scene(tiled);
    expect(tiled.counts).toEqual({ tiles: 1, built: 0 });
    tiled.update(everywhere);
    expect(tiled.counts).toEqual({ tiles: 1, built: 1 });
    expect(drawn(built(tiled))).toEqual(drawn([direct]));
  });

  it('puts each shape in the tile its middle falls in and builds only tiles near the view', () => {
    const tiled = new TiledGraphics(100);
    tiled.poly([10, 10, 20, 10, 20, 20]).fill(0x111111);
    tiled.poly([510, 10, 520, 10, 520, 20]).fill(0x222222);
    // A shape reaching over two cells belongs to the one holding its middle.
    tiled.poly([90, 10, 160, 10, 160, 20]).fill(0x333333);
    expect(tiled.counts.tiles).toBe(3);

    expect(tiled.update({ minX: 0, minY: 0, maxX: 95, maxY: 95 })).toBe(true);
    // The first cell, and the second, whose shape reaches back into the view.
    expect(tiled.counts.built).toBe(2);
    expect(drawn(built(tiled)).map(([, color]) => color)).toEqual([0x111111, 0x333333]);

    // Moving away destroys what is out of range and builds what came into it.
    tiled.update({ minX: 500, minY: 0, maxX: 600, maxY: 100 });
    expect(tiled.counts.built).toBe(1);
    expect(drawn(built(tiled)).map(([, color]) => color)).toEqual([0x222222]);
  });

  it('keeps tiles inside the keep range and builds the nearest first within the budget', () => {
    const tiled = new TiledGraphics(100);
    for (let i = 0; i < 5; i++) tiled.rect(i * 100 + 10, 10, 10, 10).fill(0x101010 * (i + 1));
    tiled.update({ minX: 0, minY: 0, maxX: 250, maxY: 50 });
    expect(tiled.counts.built).toBe(3);
    // Not near any more but still kept.
    tiled.update({ minX: 400, minY: 0, maxX: 450, maxY: 50 }, everywhere, -1);
    expect(tiled.counts.built).toBe(4);
    expect(tiled.pendingNear({ minX: 0, minY: 0, maxX: 500, maxY: 50 })).toBe(true);
  });

  it('draws a later phase over every tile of the earlier ones', () => {
    const tiled = new TiledGraphics(100);
    tiled.rect(10, 10, 10, 10).fill(0x111111);
    tiled.phase();
    tiled.rect(310, 10, 10, 10).fill(0x222222);
    tiled.rect(20, 10, 10, 10).fill(0x333333);
    tiled.update(everywhere);
    const [first, second] = tiled.children;
    expect(drawn(first!.children as Graphics[]).map(([, color]) => color)).toEqual([0x111111]);
    expect(
      drawn(second!.children as Graphics[])
        .map(([, color]) => color)
        .sort(),
    ).toEqual([0x222222, 0x333333]);
  });

  it('starts afresh when cleared, and its built contexts are rebuilt from the record only', () => {
    const tiled = new TiledGraphics(100);
    tiled.rect(10, 10, 10, 10).fill(0x111111);
    tiled.update(everywhere);
    const [graphics] = built(tiled);
    expect(replayable.has(graphics!.context)).toBe(true);
    expect(graphics!.context.autoGarbageCollect).toBe(false);
    tiled.clear();
    expect(tiled.counts).toEqual({ tiles: 0, built: 0 });
    expect(graphics!.destroyed).toBe(true);
    tiled.rect(10, 10, 10, 10).fill(0x444444);
    tiled.update(everywhere);
    expect(drawn(built(tiled)).map(([, color]) => color)).toEqual([0x444444]);
  });

  it('rebuilds a built tile that is drawn into', () => {
    const tiled = new TiledGraphics(100);
    tiled.rect(10, 10, 10, 10).fill(0x111111);
    tiled.update(everywhere);
    tiled.rect(30, 10, 10, 10).fill(0x222222);
    expect(tiled.counts.built).toBe(0);
    tiled.update(everywhere);
    expect(drawn(built(tiled)).map(([, color]) => color)).toEqual([0x111111, 0x222222]);
  });

  it('builds nothing while it or a parent is hidden', () => {
    const tiled = new TiledGraphics(100);
    tiled.rect(10, 10, 10, 10).fill(0x111111);
    tiled.visible = false;
    tiled.update(everywhere);
    expect(tiled.counts.built).toBe(0);
    expect(tiled.pendingNear(everywhere)).toBe(false);
  });
  it('splits a path of many shapes by tile, and sends its holes and its stroke after them', () => {
    const tiled = new TiledGraphics(100);
    tiled.circle(10, 10, 5).circle(310, 10, 5).fill(0x111111).stroke({ color: 0x222222, width: 1 });
    tiled
      .poly([0, 0, 50, 0, 50, 50, 0, 50])
      .poly([300, 0, 350, 0, 350, 50, 300, 50])
      .fill(0x333333);
    tiled.rect(10, 10, 5, 5).cut();
    expect(tiled.counts.tiles).toBe(2);
    tiled.update({ minX: 0, minY: 0, maxX: 60, maxY: 60 });
    expect(drawn(built(tiled))).toEqual([
      ['fill', 0x111111, 1, undefined, [['circle']], 0],
      ['stroke', 0x222222, 1, 1, [['circle']], 0],
      ['fill', 0x333333, 1, undefined, [[0, 0, 50, 0, 50, 50, 0, 50]], 1],
    ]);
  });
});
