import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rules } from '../../src/earth/contract';
import type { View } from '../../src/earth/page/address';
import type { PlainRequest } from '../../src/earth/scene/plain.worker';
import type { PieceRequest } from '../../src/earth/scene/wire';

/** The scenes without a graphics card. */
class FakeScene {
  static all: FakeScene[] = [];
  static builds = 0;
  origin: { lon: number; lat: number } | undefined;
  shown = false;
  ended = false;
  readonly around = { add() {}, remove() {} };
  constructor() {
    FakeScene.all.push(this);
  }
  async plain(at: { lon: number; lat: number }) {
    this.origin = { lon: at.lon, lat: at.lat };
  }
  async build() {
    FakeScene.builds++;
    return { buildMs: 1, long: [], parts: {} };
  }
  prepare = () => Promise.resolve();
  show() {
    this.shown = true;
  }
  hide() {
    this.shown = false;
  }
  destroy() {
    this.ended = true;
  }
}
const news: string[] = [];
vi.mock('../../src/earth/scene/town-scene', () => ({ TownScene: FakeScene }));
vi.mock('../../src/earth/scene/bar', () => ({
  wireBar: () => ({ say: (text: string) => news.push(text), prepare() {}, remove() {} }),
}));
vi.mock('../../src/earth/scene/wire', () => ({
  pieceReceiver: () => (message: object) => message,
}));

type Request = PlainRequest & PieceRequest;
class FakeWorker {
  static all: FakeWorker[] = [];
  readonly asked: Request[] = [];
  ended = false;
  onmessage: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly plain: boolean;
  constructor(url: URL) {
    this.plain = url.href.includes('plain');
    FakeWorker.all.push(this);
  }
  private readonly heard: Record<string, (event: unknown) => void> = {};
  addEventListener(kind: string, heard: (event: unknown) => void) {
    this.heard[kind] = heard;
  }
  postMessage(request: Request) {
    this.asked.push(request);
    // A dead one never answers.
    queueMicrotask(() => !this.ended && this.answer(request));
  }
  terminate() {
    this.ended = true;
  }
  private answer(request: Request) {
    if (!this.plain) {
      if (pieces === 'bare')
        this.onmessage?.({ data: { type: 'failed', error: 'no streets', bare: true } });
      else if (pieces === 'fail') this.onmessage?.({ data: { type: 'failed', error: 'offline' } });
      else if (pieces === 'die') this.onerror?.({ message: 'no script' });
      else if (pieces === 'build') this.onmessage?.({ data: { type: 'built', ms: {} } });
      return;
    }
    const { tile, version, fine } = request;
    if (tiles === 'fail') this.heard.message!({ data: { type: 'failed', tile, error: 'offline' } });
    else if (tiles === 'die') this.heard.error!({ message: 'no script' });
    else {
      const made = { tile, bytes: 1e6 };
      const frame = { lon: 0, lat: 0 };
      this.heard.message!({ data: { type: 'built', made, frame, ms: [0, 0], version, fine } });
    }
  }
}
let tiles: 'build' | 'fail' | 'die';
let pieces: 'build' | 'bare' | 'fail' | 'die' | 'wait';
const running = (plain: boolean) =>
  FakeWorker.all.filter((worker) => worker.plain === plain && !worker.ended);
const pieceRequests = () =>
  FakeWorker.all.filter(({ plain }) => !plain).flatMap(({ asked }) => asked);
const tileRequests = () => FakeWorker.all.filter(({ plain }) => plain).flatMap((w) => w.asked);

const FREIBURG: View = { lon: 7.85, lat: 48, zoom: 16, bearing: 0, pitch: 50 };
const CADIZ: View = { ...FREIBURG, lon: -6.29, lat: 36.53 };
const GLOBE: View = { lon: 12, lat: 28, zoom: 1.9, bearing: 0, pitch: 0 };

/** The view over a map that stands where the test puts it. */
async function open(options: { weak?: boolean } = {}) {
  const { openAppView } = await import('../../src/earth/scene');
  // The view asks for it as it opens; here it is ready a moment later.
  await import('../../src/earth/scene/outskirts');
  let view = GLOBE;
  let opening = 36.87;
  const opened: { app?: ReturnType<typeof openAppView> } = {};
  const heard: Record<string, (() => void)[]> = {};
  const giveUp = vi.fn();
  const widened = vi.fn();
  const onCover = vi.fn();
  const page: { rules?: Rules } = {};
  let draws = false;
  const map = {
    /** One frame soon, as MapLibre has them. */
    triggerRepaint() {
      if (draws) return;
      draws = true;
      setTimeout(() => {
        draws = false;
        for (const does of heard.render ?? []) does();
      }, 16);
    },
    getZoom: () => view.zoom,
    getMaxPitch: () => 82,
    setMaxPitch() {},
    // Out by a rounding error, as MapLibre's own.
    getVerticalFieldOfView: () => opening + 1e-14,
    // As MapLibre does: the map says that it rests, in the middle of the flight.
    setVerticalFieldOfView(degrees: number) {
      opening = degrees;
      widened();
      opened.app?.rested(false);
    },
    on: (kind: string, does: () => void) => (heard[kind] ??= []).push(does),
    off: (kind: string, does: () => void) =>
      (heard[kind] = heard[kind]!.filter((one) => one !== does)),
  };
  const app = openAppView({
    map: map as never,
    viewOf: () => view,
    rules: () => page.rules,
    weak: () => !!options.weak,
    roomy: false,
    room: () => 600e6,
    look: { shadowPx: 2048, shadows: () => true },
    place: () => ({ country: 'DE' }),
    link: () => '',
    toGlobe() {},
    toEditor() {},
    giveUp,
    onNews() {},
    onLight() {},
    onCover,
  });
  opened.app = app;
  const move = (to: Partial<View>) => {
    view = { ...view, ...to };
    for (const does of heard.move ?? []) does();
    map.triggerRepaint();
  };
  return {
    app,
    giveUp,
    widened,
    onCover,
    move,
    /** The visitor changes them, and the map rests. */
    setRules(version?: string) {
      page.rules = version === undefined ? undefined : ({ version } as Rules);
      app.rulesChanged();
    },
    listens: () => [heard.move, heard.render].flatMap((all) => all ?? []).length,
    async land(at: View) {
      app.goingTo(at);
      move({ ...at, zoom: 8 });
      move(at);
      app.rested(true);
      await quiet();
    },
  };
}
const quiet = () => vi.advanceTimersByTimeAsync(3000);

describe('the town in the app’s scene', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWorker.all = [];
    FakeScene.all = [];
    FakeScene.builds = 0;
    news.length = 0;
    tiles = pieces = 'build';
    vi.stubGlobal('requestAnimationFrame', (then: () => void) => setTimeout(then, 0));
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('navigator', { hardwareConcurrency: 12 });
    const element = () => ({
      ...{ dataset: {}, setAttribute() {}, append() {}, after() {}, remove() {} },
      ...{ clientWidth: 1600, clientHeight: 900 },
    });
    vi.stubGlobal('document', {
      ...{ body: element(), createElement: element, getElementById: element },
      querySelector: element,
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const shown = () => FakeScene.all.filter((scene) => scene.shown).length;

  it('is not given up while the flight there goes on', async () => {
    const { app, giveUp, move } = await open();
    app.goingTo(FREIBURG);
    // The scenes' script comes when the map has already said once that it rests.
    move({ zoom: 7 });
    move({ zoom: 8 });
    await quiet();
    expect(giveUp).not.toHaveBeenCalled();
    expect(tileRequests().length).toBeGreaterThan(5);
    move(FREIBURG);
    app.rested(true);
    await quiet();
    expect(shown()).toBe(1);
    expect(FakeScene.builds).toBe(1);
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('ends whole where the tiles’ script cannot run', async () => {
    tiles = 'die';
    const { app, giveUp, land, listens } = await open();
    await land(FREIBURG);
    expect(giveUp).toHaveBeenCalledOnce();
    expect(FakeScene.all.every(({ ended }) => ended)).toBe(true);
    expect([...running(true), ...running(false)]).toHaveLength(0);
    expect(listens()).toBe(0);
    expect(app.building()).toBe(false);
  });

  it('leaves the turning globe alone where it ends there', async () => {
    tiles = 'die';
    const { app, giveUp, widened } = await open();
    app.goingTo(FREIBURG);
    await quiet();
    expect(giveUp).toHaveBeenCalledOnce();
    expect(widened).not.toHaveBeenCalled();
  });

  it('says so where a second town cannot be read, and loads it when asked again', async () => {
    const { app, giveUp, land } = await open();
    await land(FREIBURG);
    expect(app.failing()).toBe(false);
    tiles = pieces = 'fail';
    await land(CADIZ);
    expect(app.failing()).toBe(true);
    expect(shown()).toBe(0);
    expect(news.at(-1)).toBe('');
    expect(giveUp).not.toHaveBeenCalled();
    tiles = pieces = 'build';
    app.retry();
    await quiet();
    expect(app.failing()).toBe(false);
    expect(shown()).toBe(1);
  });

  it.each(['fail', 'die'] as const)('stays plain where the streets %s twice', async (how) => {
    pieces = how;
    const { app, land } = await open();
    await land(FREIBURG);
    expect(pieceRequests()).toHaveLength(2);
    expect(app.building()).toBe(false);
    expect(news.at(-1)).toMatch(/plain/);
    expect(shown()).toBe(1);
    pieces = 'build';
    await land(CADIZ);
    expect(FakeScene.builds).toBe(1);
    expect(news.at(-1)).toBe('');
  });

  it('says nothing where there is no street to give details to', async () => {
    pieces = 'bare';
    const { app, land } = await open();
    await land(FREIBURG);
    expect(pieceRequests()).toHaveLength(1);
    expect(app.building()).toBe(false);
    expect(news.at(-1)).toBe('');
    expect(shown()).toBe(1);
  });

  it('builds nothing more once the visitor is back on the globe', async () => {
    pieces = 'wait';
    const { app, land, move } = await open();
    await land(FREIBURG);
    expect(app.building()).toBe(true);
    expect(running(false)).toHaveLength(1);
    app.goingTo(GLOBE);
    move(GLOBE);
    app.rested(true);
    expect(running(false)).toHaveLength(0);
    expect(app.building()).toBe(false);
    await quiet();
    expect(app.report().outskirts?.tiles).toBe(0);
    expect(shown()).toBe(0);
  });

  it('comes at the zoom of the page’s own buildings, covers the ground once it is whole, and goes', async () => {
    const { app, land, move, onCover } = await open();
    app.goingTo(FREIBURG);
    await quiet();
    expect(app.covers).toBe(false);
    await land(FREIBURG);
    expect(app.covers).toBe(true);
    expect(onCover).toHaveBeenCalledOnce();
    // Nothing to and fro between the two limits.
    move({ zoom: 14.1 });
    await quiet();
    expect(app.covers).toBe(true);
    move({ zoom: 13.9 });
    await vi.advanceTimersByTimeAsync(100);
    expect([app.covers, shown()]).toEqual([false, 1]);
    await quiet();
    expect(shown()).toBe(0);
    expect(onCover).toHaveBeenCalledTimes(2);
    move({ zoom: 14.1 });
    await quiet();
    expect(shown()).toBe(0);
    move({ zoom: 14.3 });
    await quiet();
    expect([app.covers, shown()]).toEqual([true, 1]);
  });

  it('draws the town again under other rules without a move of the map', async () => {
    const { land, setRules } = await open();
    await land(FREIBURG);
    expect([pieceRequests().length, FakeScene.builds]).toEqual([1, 1]);
    const before = tileRequests().length;
    setRules('mine');
    await quiet();
    expect(news).toContainEqual(expect.stringMatching(/with these rules/));
    expect(tileRequests().length).toBeGreaterThan(before);
    expect(tileRequests().at(-1)!.rules).toEqual({ version: 'mine' });
    // The same ground: its streets are kept.
    const [first, again] = pieceRequests();
    expect(again).toMatchObject({ lon: first!.lon, lat: first!.lat, rules: { version: 'mine' } });
    expect([FakeScene.builds, shown(), news.at(-1)]).toEqual([2, 1, '']);
    setRules();
    await quiet();
    expect(pieceRequests().at(-1)!.rules).toBeUndefined();
    expect(FakeScene.builds).toBe(3);
  });

  it('draws once for several steps at a go, and not for one that is taken back at once', async () => {
    const { land, setRules } = await open();
    await land(FREIBURG);
    for (const version of ['a', 'b', 'c']) setRules(version);
    await quiet();
    expect(pieceRequests().map(({ rules }) => rules?.version)).toEqual([undefined, 'c']);
    setRules('d');
    setRules('c');
    await quiet();
    expect(pieceRequests()).toHaveLength(2);
  });

  it('takes rules that change on a flight as it ends', async () => {
    const { app, move, setRules } = await open();
    app.goingTo(FREIBURG);
    await quiet();
    setRules('mine');
    await quiet();
    expect(pieceRequests()).toHaveLength(1);
    move(FREIBURG);
    app.rested(true);
    await quiet();
    expect(pieceRequests().at(-1)!.rules).toEqual({ version: 'mine' });
  });

  it('says that it draws the plain town again, until that stands', async () => {
    const { land, setRules } = await open({ weak: true });
    await land(FREIBURG);
    news.length = 0;
    setRules('mine');
    await quiet();
    expect(news).toEqual([expect.stringMatching(/with these rules/), '']);
    expect(tileRequests().at(-1)!.rules).toEqual({ version: 'mine' });
    expect(pieceRequests()).toHaveLength(0);
  });

  it('has its origin where the visitor is, where there is no full piece', async () => {
    const { app, land, move } = await open({ weak: true });
    await land(FREIBURG);
    const far = { ...FREIBURG, lon: FREIBURG.lon + 0.1 };
    move(far);
    app.rested(false);
    await quiet();
    expect(FakeScene.all[0]!.origin).toEqual({ lon: far.lon, lat: far.lat });
    expect(shown()).toBe(1);
  });

  it('tells the worker the country the page knows', async () => {
    const { land } = await open();
    await land(FREIBURG);
    expect(pieceRequests()[0]!.place).toEqual({ country: 'DE' });
  });
});
