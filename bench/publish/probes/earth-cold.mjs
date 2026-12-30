// Cold loads of the tile loader in Chromium (dev/earth-stream.html built as a static page), each in
// a fresh browser context so nothing is cached, on lines shaped by Chrome's network emulation.
//   node earth-cold.mjs <harness base url> <out.jsonl> [line,...] [cpu slowdown]
// Lines: fast (no shaping), home (50 Mbit/s down, 10 up, +40 ms), far (20 Mbit/s, +120 ms: a
// visitor far from the servers). The added latency applies to every host alike.
import { chromium } from 'file:///E:/cl_github/cityflows/node_modules/playwright/index.mjs';
import { appendFileSync } from 'node:fs';

const [base, out, which, cpuArg] = process.argv.slice(2);
const cpu = Number(cpuArg ?? 1); // Chrome's CPU slowdown, e.g. 4 for a mid-range laptop
const LINES = {
  fast: null,
  home: { latency: 40, downloadThroughput: (50e6 / 8) | 0, uploadThroughput: (10e6 / 8) | 0 },
  far: { latency: 120, downloadThroughput: (20e6 / 8) | 0, uploadThroughput: (5e6 / 8) | 0 },
};
const PLACES = {
  freiburg: '7.8494,47.9959',
  stmaergen: '8.0915,48.0084',
};
const lines = which ? which.split(',') : Object.keys(LINES);
const browser = await chromium.launch({ channel: 'chromium' });
for (const line of lines)
  for (const [name, place] of Object.entries(PLACES))
    for (const flight of [0, 3]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      if (LINES[line]) {
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', { offline: false, ...LINES[line] });
      }
      if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
      const t0 = Date.now();
      await page.goto(`${base}/dev/earth-stream.html?place=${place}&flight=${flight}`);
      await page.waitForFunction(() => window.earthStreamResult, null, { timeout: 240000 });
      const result = await page.evaluate(() => window.earthStreamResult);
      const row = { line, cpu, name, flight, pageMs: Date.now() - t0, ...result };
      appendFileSync(out, JSON.stringify(row) + '\n');
      console.log(
        line,
        `cpu x${cpu}`,
        name,
        `flight ${flight}`,
        `first ${row.firstBuildingsMs} ms`,
        `full ${row.viewFullMs} ms`,
        `rules ${row.ruleDoneMs} ms`,
        `${row.requests} req ${row.MB} MB`,
        `heap ${row.heapMB} MB`,
        row.source,
        row.error ?? '',
      );
      await context.close();
    }
await browser.close();
