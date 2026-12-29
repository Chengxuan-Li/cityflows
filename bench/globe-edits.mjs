// Prototype (not for main): edits the rules and the patches of a page of the globe prototype that has
// settled, and saves how long it takes until it has settled again, what was built for it, and pictures.
//   node bench/globe-with-server.mjs node bench/globe-edits.mjs <out-dir> <name> [key=value ...]
//     view=lon|lat|dist|pitch|bearing   Freiburg's old town without it
//     query=detail=0                    added to the page's address. With `cache=0` a near detail that was
//                                       there before is made again, as the drop of a preview wants it, and
//                                       not taken from the browser's store: that times the kept city
//     cases=roof,height                 the names in `casesFor` below; all without it
//     one=0.29|0.67 two=osm:way/1|lon|lat   the buildings that are patched: a place on the picture, or a ref
//                                       and a place on it
//     runs=3                            each in a new browser profile, opened for this one edit
//     pictures=1                        before, after, and of a page that began with the edit, with how
//                                       many pixels of the last two differ
//     split=0.4                         a picture with the cut between before and after there too
//     parts=1                           which parts of the near detail were sent, and which of them are
//                                       others than the page had (it hashes them, which takes time)
//     pause=100                         milliseconds between the edits of `ten`
// The case `tools` has the agent tools preview a rule and drop it; `dropNear` says of each near detail that
// the drop had made whether it came from the browser's store (`hit`) or a worker made it (`miss`).
// Everything is written to <out-dir>/<name>.json, the pictures beside it. For an older commit run it by its
// path with that commit's globe-with-server.mjs, in that commit's folder: it asks nothing that has not been
// there since Task 3C. The file says which commit was measured, and whether the folder had changes beside
// it: it asks git in the folder it is run in. GLOBE_NOTE in the environment is saved too, and has to say
// the commit where there is no git. The exit code is 1 if a case failed or did not settle, for an error of
// the page or its console (a warning is only told), and for a tile or near detail that is not there at rest.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeEdits } from './globe-edit-page.mjs';
import { exitCode, listenTo, pageProblems } from './globe-problems.ts';

const ROOF = { height: 34, roofShape: 'pyramidal', roofColour: '#2255cc' };
/** Two buildings by a place on the screen: `one=0.29|0.67`, or by `one=osm:way/1|lon|lat`. */
const placeOf = (text) => {
  const [a, b, c] = text.split('|');
  return c === undefined
    ? { at: [Number(a), Number(b)] }
    : { ref: a, anchor: [Number(b), Number(c)] };
};
const casesFor = (one, two) => ({
  roof: [{ patches: [{ ...one, set: ROOF }] }],
  // Simpler than it was, so that it fits where the building was in the buffers.
  lower: [{ patches: [{ ...one, set: { height: 7, roofShape: 'flat' } }] }],
  height: [{ rules: { 'height.default': 20 } }],
  // The region is there already (`before`), and none of its buildings asks for the rule that it gets.
  unasked: {
    before: [{ region: { sheet: { 'height.default': 12 }, halfM: 40 } }],
    edits: [{ region: { sheet: { 'height.default': 12, 'height.outbuilding': 5 }, halfM: 40 } }],
  },
  colour: [{ rules: { 'wall.colour': { '#2255cc': 1 } } }],
  // Of the main streets that are two one-way halves, and what the table has for them already.
  lanes: [{ rules: { 'lanes.primary.one-way': 3 } }],
  samelanes: [{ rules: { 'lanes.primary.one-way': 2 } }],
  region: [{ region: { sheet: { 'height.default': 30 }, halfM: 250 } }],
  // The agent tools' preview of a rule, and its drop, each until all is drawn.
  tools: { propose: { rules: [{ rule: 'height.default', value: 20 }] } },
  ten: Array.from({ length: 10 }, (_, i) => ({
    patches: [
      { ...one, set: { ...ROOF, height: 12 + 2 * i } },
      ...(i % 2 ? [{ ...two, set: { height: 40 - 2 * i, roofShape: 'flat' } }] : []),
    ],
  })),
});
const options = {
  view: '7.8522|47.9959|900|38|20',
  query: '',
  cases: 'roof,height,unasked,colour,region,ten',
  one: '0.29|0.67',
  two: '0.86|0.92',
  runs: 3,
  pictures: 0,
  split: 0,
  parts: 0,
  pause: 100,
};
const [out, name, ...args] = process.argv.slice(2);
for (const arg of args) {
  const [key, value] = [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)];
  if (!Object.hasOwn(options, key)) throw new Error(`not an option: ${arg}`);
  options[key] = /^[\d.]+$/.test(value) ? Number(value) : value;
}
const cases = casesFor(placeOf(String(options.one)), placeOf(String(options.two)));
const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const [lon, lat, dist, pitch, bearing] = options.view.split('|').map(Number);
const look = `dist=${dist}&pitch=${pitch}&bearing=${bearing}&${options.query}`;
mkdirSync(out, { recursive: true });
/** What was measured, and whether that commit is all of it. Read before the first visit. */
const measured = (() => {
  const note = process.env.GLOBE_NOTE;
  const git = (...args) =>
    execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  try {
    const commit = git('rev-parse', '--short', 'HEAD');
    return { commit, clean: !git('status', '--porcelain'), note };
  } catch {
    if (!note) throw new Error('no git here: say in GLOBE_NOTE which commit is measured');
    return { commit: null, clean: null, note };
  }
})();

/** In the page: notes what near detail comes, with a hash of what is in it. */
function watchParts() {
  const seen = (window.parts = []);
  window.nearJobs = [];
  const timer = setInterval(() => {
    const tiles = window.globe?.tiles;
    if (!tiles) return;
    clearInterval(timer);
    const received = tiles.received.bind(tiles);
    tiles.received = (worker, message) => {
      if (message.type === 'part') {
        let hash = 0;
        for (const buffer of message.layer.buffers)
          for (const byte of new Uint8Array(buffer)) hash = (Math.imul(hash, 31) + byte) | 0;
        const { z, x, y } = message.tile;
        const part = `${z}/${x}/${y} ${message.name} ${message.block ?? 0}${message.rest ? ' rest' : ''}`;
        seen.push({ part, hash });
      }
      if (message.type === 'detail') {
        const { stages, fetchMs, decodeMs, assembleMs, totalMs, cache } = message.stats;
        window.nearJobs.push({ cache, fetchMs, decodeMs, assembleMs, totalMs, stages });
      }
      return received(worker, message);
    };
  }, 1);
}
/** In the page: waits until it has settled and stays so, and gives when it did. */
async function settling() {
  const start = performance.now();
  let since,
    longest = 0,
    frame = start;
  let going = true;
  const each = (now) => {
    longest = Math.max(longest, now - frame);
    frame = now;
    if (going) requestAnimationFrame(each);
  };
  requestAnimationFrame(each);
  while (since === undefined || performance.now() - since < 600) {
    if (performance.now() - start > 280_000) throw new Error('did not settle in 280 s');
    const { globe } = window;
    if (!globe.idle() || !globe.settled()) since = undefined;
    else since ??= performance.now();
    await new Promise((done) => setTimeout(done, 40));
  }
  going = false;
  return { ms: since - window.editAt, longestFrameMs: longest };
}
/** In the page: moves the cut between before and after, as main.ts `setSplit` does. */
function cut(share) {
  const { tiles, view } = window.globe;
  const divider = document.querySelector('#divider');
  view.split = share;
  divider.hidden = !(tiles.hasBefore && share > 0);
  divider.style.left = `${share * document.querySelector('#view').clientWidth}px`;
  view.redraw();
}
const problems = [];
async function open(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.setDefaultTimeout(300_000);
  listenTo(page, problems, ['error', 'warning']);
  if (options.parts) await page.addInitScript(watchParts);
  await page.goto(url);
  return page;
}
const isThere = async (page) => {
  await page.waitForFunction(
    () => window.globe?.report().tiles.length && window.globe.idle() && window.globe.settled(),
    null,
    { polling: 250 },
  );
  problems.push(...(await pageProblems(page)));
};
const picture = async (page, file) => {
  await page.waitForTimeout(1200);
  return page.locator('#view').screenshot({ path: join(out, `${name}-${file}.png`) });
};
/** The pixels that differ by more than 8 of 255 in a channel, and the box that they are in. */
const difference = (page, a, b) =>
  page.evaluate(
    async (urls) => {
      const [one, two] = await Promise.all(
        urls.map(async (url) => {
          const image = await createImageBitmap(await (await fetch(url)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height);
        }),
      );
      let n = 0,
        most = 0;
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < one.data.length; i += 4) {
        const by = Math.max(...[0, 1, 2].map((c) => Math.abs(one.data[i + c] - two.data[i + c])));
        most = Math.max(most, by);
        if (by <= 8) continue;
        n++;
        const x = (i / 4) % one.width,
          y = Math.floor(i / 4 / one.width);
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
      }
      return { pixels: n, most, box: n ? box : undefined };
    },
    [a, b].map((png) => `data:image/png;base64,${png.toString('base64')}`),
  );

const results = [];
for (let run = 1; run <= options.runs; run++)
  for (const which of String(options.cases).split(',')) {
    problems.length = 0;
    const browser = await chromium.launch({
      channel: 'chromium',
      args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
    });
    const result = { case: which, run };
    try {
      const page = await open(browser, `${base}/dev/globe.html?lat=${lat}&lon=${lon}&${look}`);
      await isThere(page);
      const { before: first, propose, edits = cases[which] } = cases[which];
      if (first) {
        await page.evaluate(makeEdits, [first, 0]);
        await page.waitForTimeout(600);
        await isThere(page);
        await page.evaluate(() => window.globe.tiles.clearBefore());
        await page.evaluate(cut, 0);
      }
      const before = options.pictures && (await picture(page, `${which}-before`));
      await page.evaluate(() => {
        window.nearJobs?.splice(0);
        if (window.parts) window.had = new Map(window.parts.splice(0).map((p) => [p.part, p.hash]));
      });
      // The time counts from the last edit; with several, that is when no more come.
      await page.evaluate(() => {
        const { tiles } = window.globe;
        // Where each near detail comes from that is made from now on.
        const caches = (window.nearCaches = []);
        const received = tiles.received.bind(tiles);
        tiles.received = (worker, message) => {
          if (message.type === 'detail') caches.push(message.stats.cache);
          return received(worker, message);
        };
        const setSheets = tiles.setSheets.bind(tiles);
        tiles.setSheets = (...rules) => {
          window.editAt = performance.now();
          return setSheets(...rules);
        };
      });
      if (propose) {
        const previewed = await page.evaluate((edit) => {
          const { tools } = window.globe;
          const { status, objects, message } = tools.preview(
            tools.propose(edit, tools.read().readVersion),
          );
          return { status, objects, message };
        }, propose);
        if (previewed.status !== 'previewed')
          throw new Error(`not previewed: ${previewed.status}, ${previewed.message}`);
        const preview = await page.evaluate(settling);
        const seen = await page.evaluate(() => ({
          previewKept: window.globe.report().kept,
          previewChange: window.globe.tiles.lastChange,
          previewNear: window.nearCaches.splice(0),
        }));
        await page.evaluate(() => void window.globe.tools.drop());
        const drop = await page.evaluate(settling);
        const dropNear = await page.evaluate(() => window.nearCaches);
        Object.assign(result, { previewed, previewMs: preview.ms, ...seen });
        Object.assign(result, { dropMs: drop.ms, dropNear });
      }
      const { made, syncMs } = propose
        ? { made: [] }
        : await page.evaluate(makeEdits, [edits, options.pause]);
      const { ms, longestFrameMs } = propose ? {} : await page.evaluate(settling);
      Object.assign(result, { ms, longestFrameMs, syncMs });
      const said = await page.evaluate(() => ({
        lastChange: window.globe.tiles.lastChange,
        near: window.globe.report().near,
        // What a worker keeps of the near detail, and whether the last job of it began with that.
        kept: window.globe.report().kept,
        nearJobs: window.nearJobs,
        parts: window.parts?.map(({ part, hash }) => ({
          part,
          differs: window.had.get(part) !== hash,
        })),
        uses: [...window.globe.tiles.plan.slots.values()].flatMap(({ name, made }) =>
          made?.uses && !name.startsWith('N ')
            ? [[name, [...new Set(made.uses.rules.map(({ rule }) => rule))]]]
            : [],
        ),
      }));
      Object.assign(result, said, { made: made.at(-1) });
      problems.push(...(await pageProblems(page)));
      if (options.pictures && propose) {
        // What was dropped leaves the page as it was.
        await page.evaluate(() => window.globe.tiles.clearBefore());
        const after = await picture(page, `${which}-after`);
        result.changed = await difference(page, before, after);
      } else if (options.pictures) {
        if (options.split) {
          await page.evaluate(cut, options.split);
          await picture(page, `${which}-split`);
        }
        await page.evaluate(() => window.globe.tiles.clearBefore());
        await page.evaluate(cut, 0);
        const after = await picture(page, `${which}-after`);
        // The same place entered with the edit in force.
        const fresh = await open(browser, `${base}/dev/globe.html?${look}`);
        await fresh.waitForFunction(() => window.globe);
        await fresh.evaluate(makeEdits, [[made.at(-1)], 0]);
        await fresh.evaluate(([lon, lat]) => window.globe.enter(lon, lat), [lon, lat]);
        await isThere(fresh);
        const began = await picture(fresh, `${which}-fresh`);
        result.changed = await difference(fresh, before, after);
        result.againstFresh = await difference(fresh, after, began);
      }
    } catch (error) {
      result.error = String(error).slice(0, 600);
    }
    result.problems = [...new Set(problems)];
    results.push(result);
    await browser.close();
    const { lastChange, uses, ...rest } = result;
    console.log(JSON.stringify({ ...rest, made: undefined, lastChange }));
    writeFileSync(
      join(out, `${name}.json`),
      JSON.stringify({ measured, options, results }, null, 1),
    );
  }
process.exitCode = exitCode(
  results.flatMap(({ case: which, error, problems }) => [
    ...(error ? [`${which}: ${error}`] : []),
    ...problems,
  ]),
);
