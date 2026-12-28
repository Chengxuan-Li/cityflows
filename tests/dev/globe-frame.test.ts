// Prototype (not for main): the scene's anchor and the placement of tiles (dev/globe/scene-frame.ts).
import { describe, expect, it } from 'vitest';
import { lonLatToUnit, tileFrame, tileOfUnit } from '../../dev/globe/overture';
import { SceneFrame } from '../../dev/globe/scene-frame';

const anchored = (lon: number, lat: number) => {
  const scene = new SceneFrame();
  scene.anchor(lon, lat);
  return scene;
};
const tileAt = (lon: number, lat: number) => tileOfUnit(...lonLatToUnit(lon, lat));

describe('the scene frame', () => {
  it('has its origin at the anchor, x east and z south, in metres', () => {
    const scene = anchored(7.8522, 47.9959);
    expect(scene.toScene(...lonLatToUnit(7.8522, 47.9959))).toEqual({ x: 0, z: 0 });
    // A hundredth of a degree of latitude is about 1113 m on the sphere of Web Mercator.
    const north = scene.toScene(...lonLatToUnit(7.8522, 48.0059));
    expect(north.x).toBeCloseTo(0, 6);
    expect(north.z).toBeGreaterThan(-1115);
    expect(north.z).toBeLessThan(-1112);
    expect(scene.toScene(...lonLatToUnit(7.8622, 47.9959)).x).toBeGreaterThan(740);
  });

  it('round-trips units and scene metres', () => {
    const scene = anchored(-71.9785, -13.5167);
    const [ux, uy] = lonLatToUnit(-71.95, -13.55);
    const at = scene.toScene(ux, uy);
    const back = scene.toUnit(at.x, at.z);
    expect(back[0]).toBeCloseTo(ux, 6);
    expect(back[1]).toBeCloseTo(uy, 6);
  });

  it('places a tile at its centre, scaled from its own metres to the anchor’s', () => {
    const scene = anchored(7.8522, 47.9959);
    const frame = tileFrame(tileAt(7.8522, 47.9959));
    const placed = scene.place(frame);
    expect(placed).toMatchObject(scene.toScene(frame.cx, frame.cy));
    // The tile's half side in its own metres ends on the edge between it and the next tile.
    const edge = scene.toScene(frame.cx + 2048, frame.cy);
    expect(placed.x + (frame.sideM / 2) * placed.scale).toBeCloseTo(edge.x, 6);
  });

  it('scales a tile nearer the equator down and one nearer the pole up', () => {
    // Web Mercator stretches towards the poles, so a unit is fewer metres there. South of the
    // equator the tile to the north is the one nearer the equator.
    const cusco = anchored(-71.9785, -13.5167);
    expect(cusco.place(tileFrame(tileAt(-71.9785, -13.3))).scale).toBeLessThan(1);
    expect(cusco.place(tileFrame(tileAt(-71.9785, -13.7))).scale).toBeGreaterThan(1);
    const freiburg = anchored(7.8522, 47.9959);
    expect(freiburg.place(tileFrame(tileAt(7.8522, 48.2))).scale).toBeGreaterThan(1);
    expect(freiburg.place(tileFrame(tileAt(7.8522, 47.8))).scale).toBeLessThan(1);
  });

  it('anchored again, places a tile elsewhere and leaves the tile’s own frame', () => {
    const scene = anchored(7.8522, 47.9959);
    const frame = tileFrame(tileAt(7.8522, 47.9959));
    const before = structuredClone(frame);
    const first = scene.place(frame);
    scene.anchor(7.3579, 48.0772);
    const second = scene.place(frame);
    expect(second.x).not.toBeCloseTo(first.x, 0);
    expect(second.z).not.toBeCloseTo(first.z, 0);
    expect(second.scale).not.toBe(first.scale);
    expect(frame).toEqual(before);
    expect(tileFrame(frame.tile)).toEqual(before);
  });
});
