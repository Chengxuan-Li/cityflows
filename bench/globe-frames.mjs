// Prototype (not for main): what the scripts that time the globe page's frames share.

export const browserArgs = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'];

/** Until every tile and near detail is in, with its own programs. */
export const atRest = (page) =>
  page.waitForFunction(
    () => window.globe?.settled() && window.globe.report().tiles.length > 0,
    null,
    { timeout: 300000, polling: 100 },
  );

/** Runs in the page before its own code: a browser that cannot tell when a program is ready. */
export function hideParallel() {
  const own = WebGL2RenderingContext.prototype.getExtension;
  WebGL2RenderingContext.prototype.getExtension = function (name) {
    return name === 'KHR_parallel_shader_compile' ? null : own.call(this, name);
  };
}

/** Runs in the page before its own code: times the view's frames from the first on. */
export function record() {
  const seen = (window.warm = { frames: [], firsts: {}, longest: 0 });
  new PerformanceObserver((list) => {
    for (const { duration } of list.getEntries()) seen.longest = Math.max(seen.longest, duration);
  }).observe({ type: 'longtask', buffered: true });
  let page;
  const watch = ({ view, tiles }) => {
    const gl = view.renderer.getContext();
    const pixel = new Uint8Array(4);
    const own = view.frame.bind(view);
    let last = performance.now();
    /** The walls in the scene: the tiles' own, or the near detail's; those a stand-in draws apart. */
    const walls = () => {
      const found = new Set();
      for (const { made, level } of tiles.plan.slots.values()) {
        if (!made || level === 'N' || made.group.parent !== tiles.root) continue;
        const mark = (whose, mesh) => {
          const { material } = mesh;
          if (!mesh.visible || !material.userData?.lights?.windowShare) return;
          found.add(
            `${whose} ${material.customProgramCacheKey().endsWith('quick') ? 'quick' : 'own'}`,
          );
        };
        if (made.buildings)
          mark(level === 'L1' || level === 'L1-plain' ? 'tile' : 'coarse', made.buildings);
        for (const part of made.detail?.parts.values() ?? [])
          if (part.name === 'buildings' && part.group.visible)
            part.group.traverse((o) => o.material && mark('near', o));
      }
      return found;
    };
    view.frame = (now) => {
      const start = performance.now(),
        before = view.frames;
      own(now);
      const ran = performance.now() - start;
      if (view.frames > before) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      const end = performance.now();
      if (view.frames > before) {
        const frame = {
          at: Math.round(start),
          ran: Math.round(ran),
          ms: Math.round(end - start),
          gap: Math.round(start - last),
        };
        seen.frames.push(frame);
        for (const what of walls()) seen.firsts[what] ??= frame;
      }
      last = performance.now();
    };
  };
  Object.defineProperty(window, 'globe', {
    configurable: true,
    get: () => page,
    set(value) {
      page = value;
      watch(value);
    },
  });
}
