// Screenshots of the rail models page (TASK-740), several at once:
//   node dev/rail-shots.mjs <port> <out dir> "<name>=<query or path>" ...
// A shot is `<name>.png`. A value starting with `/` is opened as it is.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const [port, out, ...shots] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu'] });
const queue = [...shots];
async function worker() {
  for (let shot = queue.shift(); shot; shot = queue.shift()) {
    const at = shot.indexOf('=');
    const name = shot.slice(0, at),
      value = shot.slice(at + 1);
    const page = await browser.newPage({ viewport: { width: 1400, height: 700 } });
    page.on('pageerror', (e) => console.log(`${name}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && console.log(`${name}: ${m.text()}`));
    const path = value.startsWith('/') ? value : `/dev/rail-models.html?${value}`;
    await page.goto(`http://localhost:${port}${path}`);
    await page.waitForFunction(() => window.railModelsReady, null, { timeout: 40000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/${name}.png` });
    console.log(name, await page.title());
    await page.close();
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
await browser.close();
