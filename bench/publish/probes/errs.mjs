import { chromium } from 'file:///E:/cl_github/cityflows/node_modules/playwright/index.mjs';
const b = await chromium.launch({
  channel: 'chromium',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const p = await b.newPage();
const log = [];
p.on('pageerror', (e) => log.push('pageerror ' + e.message));
p.on('console', (m) => log.push(m.type() + ' ' + m.text().slice(0, 300)));
p.on('response', (r) => {
  if (r.status() >= 400) log.push('HTTP ' + r.status() + ' ' + r.url());
});
await p.goto(process.argv[2]);
await p.waitForTimeout(20000);
log.push('api ' + (await p.evaluate(() => typeof window.cityflowsTiled)));
log.push('title ' + (await p.title()));
console.log(log.slice(0, 40).join('\n'));
await b.close();
