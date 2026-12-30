// TASK-724 (R7; copied from a2/r2/712/tools/trial-probe.mjs, five poses across the region, every
// unit counted): the page build on tiles roots, the run paused at 12:30, five poses: a picture
// and the page's counts each (triangles by layer, tiles shown), the page's errors; on a root with
// facts, every 16th canvas pixel picked (window.cityflowsTiled.pickBuilding): which hit a building
// triangle with a ref, which resolved to its facts, and a few real mouse clicks through the panel
// (a click on a building opens it with that ref, Escape closes it, a click on the sky closes it).
// Adapted from a2/r2/709/probe/shots.mjs.
//   node trial-probe.mjs <page base> <out dir> <tag>:<root>[,<tag>:<root>...] [--step 16]
import { chromium } from 'file:///E:/cl_github/cityflows/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';

const [base, out, rootsArg] = process.argv.slice(2);
const opt = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? d : process.argv[i + 1];
};
const step = Number(opt('step', 16));
const roots = rootsArg.split(',').map((r) => r.split(':'));
mkdirSync(out, { recursive: true });
// x east, y south, metres from 8.68 E 50.11 N.
const poses = {
  central: { x: -500, y: -150, z: 0.9, pitch: 52, bearing: 300 }, // the banks' towers, the old town
  hauptwache: { x: -80, y: -420, z: 7, pitch: 72, bearing: 250 }, // Hauptwache, west down the Zeil
  offenbach: { x: 5960, y: 710, z: 2, pitch: 55, bearing: 300 }, // Offenbach, the Marktplatz
  wiesbaden: { x: -31150, y: 3070, z: 2, pitch: 55, bearing: 300 }, // Wiesbaden, the Marktkirche
  fra: { x: -7160, y: 8560, z: 2.2, pitch: 55, bearing: 290 }, // FRA's terminals and apron
};
const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const results = [];
for (const [tag, root] of roots) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => msg.type() === 'error' && errors.push(`console: ${msg.text()}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  await page.goto(
    `${base}/index.html?city=a2&tiled&view=3d&tiles=tiles/${root}/&day=12:30&at=12:30`,
  );
  await page.waitForFunction(() => !!window.cityflowsTiled?.stats?.().view3d, null, {
    timeout: 180000,
  });
  await page.addStyleTag({
    content:
      '@keyframes oTick{from{opacity:.99}to{opacity:1}} #o-tick{position:fixed;left:0;top:0;width:1px;height:1px;animation:oTick .1s infinite alternate}',
  });
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.id = 'o-tick';
    document.body.appendChild(d);
  });
  await page.waitForFunction(() => window.cityflowsTiled.timeS() !== null, null, {
    timeout: 180000,
  });
  await page.evaluate((s) => window.cityflowsTiled.pauseAt(s), 12.5 * 3600 + 60);
  for (const [name, p] of Object.entries(poses)) {
    await page.evaluate(
      (p) => window.cityflowsTiled.setView3D({ x: p.x, y: p.y }, p.z, p.pitch, p.bearing),
      p,
    );
    let idle = 0;
    for (let k = 0; k < 150; k++) {
      await page.waitForTimeout(1000);
      const busy = await page.evaluate(() => {
        const v = window.cityflowsTiled.stats().view3d;
        return (
          v.inFlight +
          (v.packs ? v.packs.opening + v.packs.requests.active + v.packs.requests.waiting : 0) +
          v.near.states.building
        );
      });
      idle = busy ? 0 : idle + 1;
      if (idle >= 4 && k > 6) break;
    }
    await page.waitForTimeout(3000);
    const stats = await page.evaluate(() => {
      const v = window.cityflowsTiled.stats().view3d;
      return {
        near: v.near.shown,
        far: v.far.shown,
        triangles: v.triangles,
        calls: v.calls,
        layers: Object.fromEntries(Object.entries(v.layers).map(([k, l]) => [k, l.triangles])),
      };
    });
    const file = `${out}/${tag}-${name}.png`;
    await page.screenshot({ path: file });
    const row = { tag, pose: name, file, ...stats };
    // Picks over the canvas, on a root with facts.
    if (step > 0 && (await page.evaluate(() => window.cityflowsTiled.pickBuilding !== undefined))) {
      const t0 = Date.now();
      const picked = await page.evaluate(async (step) => {
        const canvas = document.querySelector('canvas[data-view="3d"]');
        const { width, height } = canvas.getBoundingClientRect();
        // Every unit of the release counts (z11 tile of the hit, in the release's grid).
        const G = { tileM: 392.162109375, x: -13470041.301757812, y: -8704039.209960938 };
        const z11 = (p) =>
          `${Math.floor((p.x - G.x) / (G.tileM * 32))}/${Math.floor((p.z - G.y) / (G.tileM * 32))}`;
        const units = { has: () => true };
        const seenUnits = new Set();
        const out = {
          points: 0,
          hits: 0,
          resolved: 0,
          outside: 0,
          bySurface: {},
          missing: {},
          refs: {},
          sample: [],
          unresolvedAt: [],
          ms: [],
        };
        for (let y = step / 2; y < height; y += step)
          for (let x = step / 2; x < width; x += step) {
            out.points++;
            const t0 = performance.now();
            const p = await window.cityflowsTiled.pickBuilding(x, y);
            out.ms.push(performance.now() - t0);
            if (!p) continue;
            if (!units.has(z11(p.point))) {
              out.outside++;
              continue;
            }
            out.hits++;
            seenUnits.add(z11(p.point));
            const ok = !!p.ref && !p.missing;
            const s = (out.bySurface[p.surface] ??= { hits: 0, resolved: 0 });
            s.hits++;
            if (ok) {
              out.resolved++;
              s.resolved++;
            } else {
              out.missing[p.missing ?? 'none'] = (out.missing[p.missing ?? 'none'] ?? 0) + 1;
              if (out.unresolvedAt.length < 12)
                out.unresolvedAt.push({ x, y, surface: p.surface, ref: p.ref, point: p.point });
            }
            if (p.ref) {
              const r = (out.refs[p.ref] ??= { n: 0, ok: 0 });
              r.n++;
              if (ok) r.ok++;
            }
            if (out.sample.length < 3 && ok && Object.keys(p.values).length > 1)
              out.sample.push({
                x,
                y,
                ref: p.ref,
                tile: p.tile,
                surface: p.surface,
                values: p.values,
              });
          }
        const refs = Object.values(out.refs);
        out.buildings = refs.length;
        out.buildingsResolved = refs.filter((r) => r.ok === r.n).length;
        delete out.refs;
        out.units = [...seenUnits].sort();
        const ms = out.ms.sort((a, b) => a - b);
        out.ms = {
          median: +ms[Math.floor(ms.length / 2)].toFixed(1),
          p95: +ms[Math.floor(ms.length * 0.95)].toFixed(1),
          max: +ms.at(-1).toFixed(1),
        };
        return out;
      }, step);
      picked.wallMs = Date.now() - t0;
      await page.keyboard.press('Escape');
      row.picks = picked;
      console.log(
        `${tag} ${name}: ${picked.resolved}/${picked.hits} building-surface hits resolved (of ${picked.points} points, ${picked.outside} outside the units) ${JSON.stringify(picked.bySurface)} missing ${JSON.stringify(picked.missing)}; buildings ${picked.buildingsResolved}/${picked.buildings}; ms ${JSON.stringify(picked.ms)}`,
      );
      // Real clicks: on the first sampled building, Escape, then on the sky (top row).
      const sampled = picked.sample[0];
      // The picks are canvas pixels; the mouse the page's.
      const box = await page.locator('canvas[data-view="3d"]').boundingBox();
      const target = sampled && { ...sampled, x: box.x + sampled.x, y: box.y + sampled.y };
      if (target) {
        await page.mouse.click(target.x, target.y);
        const panel = page.getByRole('region', { name: 'Building' });
        row.click = await panel.waitFor({ timeout: 15000 }).then(
          () => panel.getAttribute('data-ref'),
          () => null,
        );
        await page.screenshot({ path: `${out}/${tag}-${name}-panel.png` });
        await page.keyboard.press('Escape');
        row.escClosed = await panel.waitFor({ state: 'detached', timeout: 5000 }).then(
          () => true,
          () => false,
        );
        await page.mouse.click(target.x, target.y);
        await panel.waitFor({ timeout: 15000 }).catch(() => {});
        await page.mouse.click(box.x + box.width / 2, box.y + 4);
        row.skyClosed = await panel.waitFor({ state: 'detached', timeout: 5000 }).then(
          () => true,
          () => false,
        );
        // A drag over the building opens nothing.
        await page.mouse.move(target.x, target.y);
        await page.mouse.down();
        await page.mouse.move(target.x + 40, target.y + 10, { steps: 4 });
        await page.mouse.up();
        await page.waitForTimeout(1500);
        row.dragOpened = (await panel.count()) > 0;
        await page.evaluate(
          (p) => window.cityflowsTiled.setView3D({ x: p.x, y: p.y }, p.z, p.pitch, p.bearing),
          p,
        );
        console.log(
          `${tag} ${name}: click -> ${row.click} (want ${target.ref}), Escape closed ${row.escClosed}, sky closed ${row.skyClosed}, drag opened ${row.dragOpened}`,
        );
      }
    }
    results.push(row);
    console.log(`${tag} ${name}: near ${stats.near} far ${stats.far} tri ${stats.triangles}`);
  }
  results.push({ tag, errors });
  console.log(`${tag} errors ${errors.length} ${JSON.stringify(errors.slice(0, 6))}`);
  await page.close();
}
writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 1));
await browser.close();
console.log('DONE');
