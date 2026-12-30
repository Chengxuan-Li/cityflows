// Records the clip that stands in for the live preview where a device cannot draw it
// (src/earth/fallback/): the globe, the flight to Freiburg, one rule changed, before and after, at a
// phone's size and as fast as it went. Run it on the built page when the picture has changed:
//   node bench/earth-clip.mjs <page-url> <frames-dir> [out-dir, default src/earth/fallback]
// It needs ffmpeg on the path, with libvpx-vp9 and libx264. The frames folder must be a new one.
import { chromium } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [url, frames, out = 'src/earth/fallback'] = process.argv.slice(2);
const [width, height, sharper] = [480, 640, 1.5];
mkdirSync(frames, { recursive: false });
const browser = await chromium.launch({
  channel: 'chromium',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const context = await browser.newContext({
  viewport: { width, height },
  deviceScaleFactor: sharper,
});
const page = await context.newPage();
page.on('pageerror', (error) => console.error(String(error)));
await page.goto(url);
await page.waitForFunction(() => window.earth?.map.loaded(), null, { timeout: 60_000 });
await page.waitForTimeout(2000);

const cdp = await context.newCDPSession(page);
const shots = [];
cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
  const name = `${String(shots.length).padStart(5, '0')}.jpg`;
  writeFileSync(join(frames, name), Buffer.from(data, 'base64'));
  shots.push({ name, at: metadata.timestamp });
  void cdp.send('Page.screencastFrameAck', { sessionId });
});
await cdp.send('Page.startScreencast', {
  ...{ format: 'jpeg', quality: 92, maxWidth: width * sharper, maxHeight: height * sharper },
});

const pause = (ms) => page.waitForTimeout(ms);
const still = () =>
  page.waitForFunction(
    () => {
      const { pending, tiles } = window.earth.report();
      return tiles > 0 && !pending && !window.earth.map.isMoving();
    },
    null,
    { timeout: 60_000 },
  );
await pause(700);
await page.locator('#words').pressSequentially('Freiburg im Breisgau', { delay: 45 });
await pause(300);
await page.press('#words', 'Enter');
await still();
await pause(1800);
await page.click('.side-open');
await pause(700);
const flat = page.locator('.rule-row', { hasText: 'Flat' }).locator('input').first();
await flat.scrollIntoViewIfNeeded();
const from = Number(await flat.inputValue());
for (let i = 1; i <= 12; i++) {
  await flat.fill(String(Math.round(from + ((100 - from) * i) / 12)));
  await pause(60);
}
await page.waitForFunction(() => {
  const count = document.querySelector('.side-count');
  return count.ariaBusy === 'false' && /[1-9]/.test(count.textContent);
});
await pause(1300);
await page.click('.side-open');
await pause(400);
await page.click('.side-compare');
await page.waitForFunction(() => window.earth.report().before.state === 'on', null, {
  timeout: 60_000,
});
await pause(900);
const handle = await page.locator('.compare-handle').boundingBox();
const y = handle.y + handle.height / 2;
await page.mouse.move(handle.x + handle.width / 2, y);
await page.mouse.down();
for (const [to, steps] of [
  [70, 26],
  [410, 48],
  [240, 24],
])
  await page.mouse.move(to, y, { steps });
await page.mouse.up();
await pause(1000);
await cdp.send('Page.stopScreencast');
const end = shots.at(-1).at + 0.8;
await browser.close();

writeFileSync(
  join(frames, 'list.txt'),
  shots
    .map(({ name, at }, i) => {
      const next = shots[i + 1]?.at ?? end;
      return `file '${name}'\nduration ${Math.max(0.001, next - at).toFixed(4)}`;
    })
    .join('\n'),
);
const encode = (...args) => {
  const { status, stderr } = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-y', ...args],
    { cwd: frames, encoding: 'utf8' },
  );
  if (status) throw new Error(stderr);
};
const source = ['-f', 'concat', '-i', 'list.txt', '-an', '-map_metadata', '-1'];
// The frames are JPEG, whose colours use the full range of a byte: some graphics cards refuse a video
// of those.
const picture = [
  ...[
    '-vf',
    'fps=24,scale=540:720:flags=lanczos:out_range=tv:out_color_matrix=bt709,format=yuv420p',
  ],
  ...['-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709'],
  ...['-color_trc', 'bt709'],
];
const vp9 = ['-c:v', 'libvpx-vp9', '-b:v', '330k', '-row-mt', '1', '-g', '240'];
encode(...source, ...picture, ...vp9, '-pass', '1', '-f', 'null', '-');
encode(...source, ...picture, ...vp9, '-pass', '2', '-cpu-used', '1', 'preview.webm');
const h264 = ['-c:v', 'libx264', '-b:v', '380k', '-preset', 'veryslow', '-profile:v', 'high'];
encode(...source, ...picture, ...h264, '-pass', '1', '-f', 'null', '-');
encode(...source, ...picture, ...h264, '-pass', '2', '-movflags', '+faststart', 'preview.mp4');
for (const name of ['preview.webm', 'preview.mp4']) {
  copyFileSync(join(frames, name), join(out, name));
  console.log(name, Math.round(statSync(join(out, name)).size / 1024), 'KB');
}
console.log(shots.length, 'frames,', (end - shots[0].at).toFixed(1), 's');
