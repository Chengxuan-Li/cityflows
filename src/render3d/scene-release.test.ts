import { describe, expect, it, vi } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { compile } from '../network';
import { paintedCity } from '../render/road-paint';
import { Scene3D } from './scene';
import { finish } from './steps';

// TASK-523: a 3D rebuild (the walk detail moved, so a new compiled city) releases the old scene
// whole, and yields once, before anything of the new one is made. Scene3D needs WebGL, so its
// own build and release run here on a stand-in `this` holding the fields they read and write.
type Generator3D = Generator<unknown, void, unknown>;
const proto = Scene3D.prototype as unknown as {
  citySteps(this: object, city: unknown, source: unknown, terrain: boolean): Generator3D;
  releaseCity(this: object): void;
  releaseRefocusCaches(this: object): void;
  dropTiles(this: object): void;
  dropTileBuilds(this: object): void;
  dropRim(this: object): void;
  vegetationClearSteps(this: object): Generator<unknown, ClearTest, unknown>;
  clearanceOf(this: object, city: unknown, source: unknown): ClearTest;
};
type ClearTest = (p: { x: number; y: number }, radius: number, mapped?: boolean) => boolean;

function smallCity() {
  const b = buildCity('Release before build', 7);
  b.road(b.node(0, 0), b.node(200, 0));
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return { source: b.city, compiled: result.compiled };
}

describe('Scene3D rebuild', () => {
  it('releases the old scene and yields before the new build starts', () => {
    const { source, compiled } = smallCity();
    const events: string[] = [];
    const old = { id: 'old city' };
    const self = {
      city: old,
      source,
      terrainEnabled: true,
      renderedTerrain: true,
      palette: 1,
      builtPalette: 1,
      built: true,
      buildStage: '',
      canvas: { dataset: {} as Record<string, string> },
      invalidate: () => {},
      vehicles: { clear: () => events.push('vehicles cleared') },
      walkers: { mesh: { count: 5 } },
      parkedSnapshot: {},
      releaseCity: vi.fn(() => events.push(`released ${self.city === old ? 'old' : 'other'}`)),
    };
    const steps = proto.citySteps.call(self, compiled, source, true);
    const first = steps.next();
    expect(first.done).toBe(false);
    expect(first.value).toBe('released');
    // The old scene went before the first yield; nothing of the new city is in place yet.
    expect(self.releaseCity).toHaveBeenCalledTimes(1);
    expect(events[0]).toBe('released old');
    expect(self.city).toBe(old);
    expect(self.built).toBe(false);
    expect(self.walkers.mesh.count).toBe(0);
    expect(self.parkedSnapshot).toBeNull();
  });

  it('keeps the scene when nothing changed', () => {
    const { source, compiled } = smallCity();
    const self = {
      city: undefined as unknown,
      source,
      terrainEnabled: true,
      renderedTerrain: true,
      palette: 1,
      builtPalette: 1,
      built: true,
      releaseCity: vi.fn(),
    };
    // The build paints the city first (road-paint.ts caches it): the same painted city, built
    // with the same source, terrain and palette, is the scene already there.
    self.city = paintedCity(compiled);
    expect(proto.citySteps.call(self, compiled, source, true).next().done).toBe(true);
    expect(self.releaseCity).not.toHaveBeenCalled();
  });

  it('drops every part of the old scene and frees what it drew', () => {
    const disposed: string[] = [];
    const part = () => ({});
    const self: Record<string, unknown> = {
      disposeContent: () => disposed.push('content'),
      retired: [() => disposed.push('retired')],
      crowns: { dispose: () => disposed.push('crowns') },
      shore: { grid: { texture: { dispose: () => disposed.push('shore') } } },
      labels: { clear: () => disposed.push('labels') },
      // TASK-523 (tiles): the tiles and their builds under way go too.
      dropTiles: proto.dropTiles,
      dropTileBuilds: proto.dropTileBuilds,
      dropRim: proto.dropRim,
      rimPieces: new Map([['rim:0,0:ws', part()]]),
      rimJob: { key: 'rim:0,1:w', workMs: 0, steps: { return: () => disposed.push('rim build') } },
      builtTiles: new Map([['0,0', part()]]),
      tileJob: { key: '0,1', workMs: 0, steps: { return: () => disposed.push('tile build') } },
      parkedTiles: [
        { key: '0,2', workMs: 0, steps: { return: () => disposed.push('parked tile') } },
      ],
      tileCounts: { built: 1, dropped: 0, removed: 0 },
      tileOrigin: { x: 0, y: 0 },
      pools: part(),
    };
    const parts = [
      'city',
      'geometry',
      'rail',
      'tunnels',
      'trackDetail',
      'catenary',
      'trains',
      'stations',
      'tramStops',
      'levelCrossings',
      'busStops',
      'aircraft',
      'groundVehicles',
      'apron',
      'airfieldLights',
      'parking',
      'walkSignals',
      'footbridges',
      'lotSurface',
      'stripSurface',
      'parkingStalls',
      'ground',
      'buildings',
      'surroundings',
      'lamps',
      'night',
      'street',
      'vegetation',
      'trees',
      'clearance',
      'density',
      'lightGrid',
      'nearJob',
      'wholeJob',
      'placedFor',
      'focus',
      'renderedSource',
    ];
    for (const name of parts) self[name] = part();
    // A focus build under way: what it made so far, none of it in the scene (nothing yet here).
    self.nearJob = self.wholeJob = { made: {} };
    for (const name of ['platformPools', 'paint', 'furniture', 'signalPosts', 'pierSpots'])
      self[name] = [part()];
    self.signalCity = part();
    proto.releaseCity.call(self);
    expect(disposed.sort()).toEqual([
      'content',
      'crowns',
      'labels',
      'parked tile',
      'retired',
      'rim build',
      'shore',
      'tile build',
    ]);
    expect((self.builtTiles as Map<string, unknown>).size).toBe(0);
    expect(self.tileJob).toBeUndefined();
    expect(self.parkedTiles).toEqual([]);
    expect(self.tileOrigin).toBeUndefined();
    expect(self.pools).toBeUndefined();
    expect((self.rimPieces as Map<string, unknown>).size).toBe(0);
    expect(self.rimJob).toBeUndefined();
    for (const name of parts) expect(self[name], name).toBeUndefined();
    for (const name of ['platformPools', 'paint', 'furniture', 'signalPosts', 'pierSpots'])
      expect(self[name], name).toEqual([]);
    expect(self.signalCity).toBeNull();
    expect(self.crowns).toBeUndefined();
    expect(self.shore).toBeUndefined();
  });
});

describe('Scene3D in 2D', () => {
  it('lets go of the caches a refocus rebuilds, and keeps the scene', () => {
    const clear = () => true;
    const geometry = { id: 'geometry' };
    const self = {
      clearance: { city: {}, source: {}, clear },
      renderedSource: { places: {} },
      geometry,
    };
    proto.releaseRefocusCaches.call(self);
    expect(self.clearance).toBeUndefined();
    expect(self.geometry).toBe(geometry);
  });

  it('a clearance test kept from before 2D holds none of the clearance, and still answers', () => {
    const { source, compiled } = smallCity();
    const self = {
      city: compiled,
      source,
      clearance: undefined as { clear: ClearTest } | undefined,
      renderedSource: { places: {} },
      clearanceOf: proto.clearanceOf,
    };
    const clear = finish(proto.vegetationClearSteps.call(self));
    const built = self.clearance!.clear;
    expect(clear({ x: 100, y: 0 }, 1)).toBe(false);
    expect(clear({ x: 100, y: 60 }, 1)).toBe(true);
    proto.releaseRefocusCaches.call(self);
    expect(self.clearance).toBeUndefined();
    // Asked again, it builds the clearance afresh rather than keeping the old one, in one task,
    // which test builds report.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(clear({ x: 100, y: 0 }, 1)).toBe(false);
    expect(warn).toHaveBeenCalledWith('[clearance] built in one task, not a piece at a time');
    warn.mockRestore();
    expect(clear({ x: 100, y: 60 }, 1)).toBe(true);
    expect(self.clearance!.clear).not.toBe(built);
  });
});
