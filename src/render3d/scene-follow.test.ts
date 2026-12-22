import { describe, expect, it } from 'vitest';
import { focusAround, FOCUS_HALF_M } from '../render/focus';
import { Scene3D } from './scene';

// TASK-523: a place built round the camera keeps the detail round its aim nearest first: after a
// move, the near square round the aim, then the whole focus round it. Scene3D needs WebGL, so its
// decisions run here on a stand-in `this` holding the fields they read and write.
type Vec = { x: number; y: number };
type Job = { near: boolean; focus: ReturnType<typeof focusAround> };
const proto = Scene3D.prototype as unknown as {
  followFocus(this: object, now: number): void;
  aimLead(this: object, aim: Vec, now: number): Vec;
};

function stand(drawn: { centre: Vec; half: number }, aim: Vec) {
  const self = {
    focus: focusAround(drawn.centre, drawn.half),
    city: {},
    source: {},
    geometry: {},
    nearJob: undefined as Job | undefined,
    wholeJob: undefined as Job | undefined,
    aims: [] as unknown[],
    nearWallMs: 3000,
    started: [] as string[],
    dropped: [] as string[],
    aim,
    focusAim() {
      return self.aim;
    },
    aimLead: proto.aimLead,
    focusHalf() {
      return (self.focus.maxX - self.focus.minX) / 2;
    },
    startJob(near: boolean, centre: Vec) {
      const job = { near, focus: focusAround(centre, near ? 1100 : FOCUS_HALF_M) };
      self.started.push(`${near ? 'near' : 'whole'} ${centre.x},${centre.y}`);
      if (near) self.nearJob = job;
      else self.wholeJob = job;
      return job;
    },
    dropJob(job: Job) {
      self.dropped.push(job.near ? 'near' : 'whole');
      if (self.nearJob === job) self.nearJob = undefined;
      if (self.wholeJob === job) self.wholeJob = undefined;
    },
  };
  return self;
}

describe('Scene3D follows the camera nearest first', () => {
  it('builds the near square round an aim that left the whole focus, before anything else', () => {
    const self = stand({ centre: { x: 0, y: 0 }, half: FOCUS_HALF_M }, { x: 1500, y: 0 });
    proto.followFocus.call(self, 0);
    expect(self.started).toEqual(['near 1500,0']);
  });

  it('leaves the whole focus drawn while the aim stays within it', () => {
    const self = stand({ centre: { x: 0, y: 0 }, half: FOCUS_HALF_M }, { x: 900, y: 0 });
    proto.followFocus.call(self, 0);
    expect(self.started).toEqual([]);
  });

  it('builds the whole focus round a near square drawn alone', () => {
    const self = stand({ centre: { x: 1500, y: 0 }, half: 1100 }, { x: 1500, y: 0 });
    proto.followFocus.call(self, 0);
    expect(self.started).toEqual(['whole 1500,0']);
  });

  it('keeps a whole focus under way that still holds the aim, and builds a near square first', () => {
    const self = stand({ centre: { x: 0, y: 0 }, half: 1100 }, { x: 600, y: 0 });
    self.wholeJob = { near: false, focus: focusAround({ x: 0, y: 0 }) };
    proto.followFocus.call(self, 0);
    expect(self.dropped).toEqual([]);
    expect(self.started).toEqual(['near 600,0']);
    expect(self.wholeJob?.focus.centre).toEqual({ x: 0, y: 0 });
  });

  it('drops a whole focus the aim has left, and a near square too', () => {
    const self = stand({ centre: { x: 0, y: 0 }, half: 1100 }, { x: 2500, y: 0 });
    self.wholeJob = { near: false, focus: focusAround({ x: 0, y: 0 }) };
    self.nearJob = { near: true, focus: focusAround({ x: 1000, y: 0 }, 1100) };
    proto.followFocus.call(self, 0);
    expect(self.dropped).toEqual(['whole', 'near']);
    expect(self.started).toEqual(['near 2500,0']);
  });

  it('lets a near square under way finish while the aim stays in it', () => {
    const self = stand({ centre: { x: 0, y: 0 }, half: FOCUS_HALF_M }, { x: 1600, y: 0 });
    self.nearJob = { near: true, focus: focusAround({ x: 1500, y: 0 }, 1100) };
    proto.followFocus.call(self, 0);
    expect(self.dropped).toEqual([]);
    expect(self.started).toEqual([]);
  });
});

describe('Scene3D follows the camera a tile at a time', () => {
  // TASK-523 (tiles): the focus moves with the aim a tile at a time (the tiles it keeps stay); its
  // water, labels, trees and street furniture follow as for a focus built whole: the near square's
  // round an aim that left them, then the focus's, one under way kept while it still holds the aim.
  function tiled(aim: Vec, detail?: ReturnType<typeof focusAround>) {
    const self = stand({ centre: { x: 0, y: 0 }, half: FOCUS_HALF_M }, aim);
    const tiles = Object.assign(self, {
      tileOrigin: { x: -2000, y: -2000 },
      detailTarget: detail,
      detailFocus: detail,
      retargeted: [] as string[],
      retarget(at: Vec) {
        tiles.retargeted.push(`${at.x},${at.y}`);
        self.focus = focusAround({ x: Math.round(at.x / 500) * 500, y: 0 });
      },
    });
    return tiles;
  }

  it('keeps its tiles while the aim stays within a tile of its centre', () => {
    const self = tiled({ x: 400, y: 0 }, focusAround({ x: 0, y: 0 }));
    proto.followFocus.call(self, 0);
    expect(self.retargeted).toEqual([]);
    expect(self.started).toEqual([]);
  });

  it('moves on a tile, and builds the new focus its trees and water', () => {
    const self = tiled({ x: 600, y: 0 }, focusAround({ x: 0, y: 0 }));
    proto.followFocus.call(self, 0);
    expect(self.retargeted).toEqual(['600,0']);
    expect(self.started).toEqual(['whole 500,0']);
  });

  it('keeps those under way while the aim stays near them, and drops them beyond', () => {
    const near = tiled({ x: 600, y: 0 }, focusAround({ x: 0, y: 0 }));
    near.wholeJob = { near: false, focus: focusAround({ x: 0, y: 0 }) };
    proto.followFocus.call(near, 0);
    expect(near.dropped).toEqual([]);
    const far = tiled({ x: 1500, y: 0 }, focusAround({ x: 0, y: 0 }));
    far.wholeJob = { near: false, focus: focusAround({ x: 0, y: 0 }) };
    proto.followFocus.call(far, 0);
    expect(far.dropped).toEqual(['whole']);
    expect(far.started).toEqual(['near 1500,0']);
  });

  it('builds the whole focus its trees and water round a near square drawn alone', () => {
    const self = tiled({ x: 1500, y: 0 }, focusAround({ x: 0, y: 0 }));
    self.detailFocus = focusAround({ x: 1500, y: 0 }, 1100);
    proto.followFocus.call(self, 0);
    expect(self.started).toEqual(['whole 1500,0']);
  });
});

describe('Scene3D leads a moving aim', () => {
  const lead = (path: [number, number][]) => {
    const self = { aims: [] as unknown[], nearWallMs: 3000 };
    let out: Vec = { x: 0, y: 0 };
    for (const [t, x] of path) out = proto.aimLead.call(self, { x, y: 0 }, t);
    return out;
  };

  it('builds ahead of a steady pan, at most 300 m', () => {
    // 300 m/s for 3 s of build: 900 m, held to 300 m ahead.
    const path: [number, number][] = [];
    for (let t = 0; t <= 400; t += 16) path.push([t, (t / 1000) * 300]);
    const at = path.at(-1)![1];
    expect(lead(path).x).toBeCloseTo(at + 300, 5);
  });

  it('builds round a slow pan nearly where it is', () => {
    const path: [number, number][] = [];
    for (let t = 0; t <= 400; t += 16) path.push([t, (t / 1000) * 20]);
    const at = path.at(-1)![1];
    expect(lead(path).x).toBeCloseTo(at + 60, 0);
  });

  it('builds round a jump where it landed', () => {
    expect(
      lead([
        [0, 0],
        [16, 0],
        [32, 0],
        [48, 0],
        [64, 0],
        [80, 0],
        [96, 0],
        [112, 1500],
      ]).x,
    ).toBe(1500);
  });
});

describe('the 3D view build progress', () => {
  const progress = (Scene3D.prototype as unknown as { buildProgress(this: object): unknown })
    .buildProgress;
  it('counts on from the near square to the whole focus and the walk, not from nought again', () => {
    const near = { near: true, part: 2 },
      whole = { near: false, part: 1 };
    expect(progress.call({ nearJob: near, wholeJob: whole, completion: {} })).toEqual({
      phase: 'near',
      now: 'trees and street furniture',
      done: 2,
      total: 9,
    });
    expect(progress.call({ wholeJob: whole, completion: {} })).toEqual({
      phase: 'whole',
      now: 'water and labels',
      done: 5,
      total: 9,
    });
    expect(progress.call({ completion: {} })).toEqual({
      phase: 'walk',
      now: 'footpaths',
      done: 8,
      total: 9,
    });
    // After a move once all is in: the two focus builds alone.
    expect(progress.call({ nearJob: { near: true, part: 0 } })).toMatchObject({
      done: 0,
      total: 8,
    });
    expect(progress.call({})).toBeUndefined();
  });
});
