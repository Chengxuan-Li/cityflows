// Prototype (not for main): asks the agent tools of the globe prototype (dev/globe/tools.ts) from a shell:
// opens a page at a place, makes the calls one after the other in it, and prints one JSON object.
//   node bench/globe-with-server.mjs node bench/globe-tools.mjs [key=value ...] <call ...>
//     view=lon|lat|dist|pitch|bearing   Freiburg's old town without it
//     query=detail=0&region=old-town    added to the page's address
//     read=<version>                    the version that the edits were made for; without it the page's own
//     pictures=<folder>                 a picture before the first call, and after each preview and each
//                                       drop, once it is all drawn
// Calls:
//     read                              the rules and patches, and their version. Of a patch file it gives
//                                       the first few patches
//     file=<id>                         the same with one patch file alone, whole. One that is proposed takes
//                                       the place of the file of its id: begin from this
//     where=height.default              the buildings a rule wins on, by tile; for `lanes.` the streets
//     propose=<edit>                    whether an edit can be taken
//     preview=<edit>                    draws it, and counts what changes
//     compare=<edit>                    whether it changes what it was not meant to. After a preview of the
//                                       same edit also whether a near detail lost a layer by it
//     drop                              takes the preview away
// An edit is a file of JSON, or JSON itself:
//     {"scope":"world","rules":[{"rule":"height.default","value":12,
//       "examples":{"match":["osm:way/1"],"noMatch":["osm:way/2"]}}],"select":{"classes":["house"]}}
// or a patch file (dev/globe/patches.ts), which may have a `select` too. For example
//   node bench/globe-with-server.mjs node bench/globe-tools.mjs where=height.default compare=edit.json
// Every run is a new page with the rules it begins with. The version is a hash of what the rules say, so
// that of one run holds in the next. The exit code is 1 where a call, the browser or the page failed, also
// for an error in the page's console, and 2 for a call or an option that cannot be read; a proposal that is
// rejected is an answer.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const options = { view: '7.8522|47.9959|900|38|20', query: '', read: '', pictures: '' };
const withEdit = ['propose', 'preview', 'compare'];
const calls = [];
const usage = (message) => {
  console.log(JSON.stringify({ error: message }));
  process.exit(2);
};
const editOf = (text) => {
  try {
    return JSON.parse(text.trimStart().startsWith('{') ? text : readFileSync(text, 'utf8'));
  } catch (error) {
    return usage(`not an edit: ${text.slice(0, 80)} (${error.message})`);
  }
};
for (const arg of process.argv.slice(2)) {
  const cut = arg.indexOf('='),
    [key, value] = cut < 0 ? [arg, undefined] : [arg.slice(0, cut), arg.slice(cut + 1)];
  if (value === undefined && (key === 'read' || key === 'drop')) calls.push({ call: key });
  else if (value && key === 'file') calls.push({ call: 'read', file: value });
  else if (value && key === 'where') calls.push({ call: key, rule: value });
  else if (value && withEdit.includes(key)) calls.push({ call: key, edit: editOf(value) });
  else if (value !== undefined && Object.hasOwn(options, key)) options[key] = value;
  else usage(`not a call or an option: ${arg.slice(0, 80)}`);
}
if (!calls.length) usage('no call: read, file=, where=, propose=, preview=, compare= or drop');

const base = process.env.GLOBE_URL ?? 'http://localhost:5173';
const view = options.view.split('|').map((part) => (part.trim() ? Number(part) : NaN));
if (view.length !== 5 || !view.every(Number.isFinite))
  usage(`not a view, lon|lat|dist|pitch|bearing in numbers: ${options.view.slice(0, 80)}`);
const [lon, lat, dist, pitch, bearing] = view;
const url = `${base}/dev/globe.html?lat=${lat}&lon=${lon}&dist=${dist}&pitch=${pitch}&bearing=${bearing}&${options.query}`;

/** In the page. */
const makeCall = ({ call, rule, file, edit, version }) => {
  const { tools } = window.globe;
  if (call === 'read') return tools.read(undefined, file);
  if (call === 'drop') return tools.drop();
  if (call === 'where') return tools.where(rule);
  const proposal = tools.propose(edit, version || tools.read().readVersion);
  return call === 'propose' || proposal.status !== 'accepted' ? proposal : tools[call](proposal);
};
const isThere = (page) =>
  page.waitForFunction(
    () => window.globe?.report().tiles.length && window.globe.idle() && window.globe.settled(),
    null,
    { polling: 250 },
  );

/** Only what is drawn now, and not what was before beside it. */
async function picture(page, name) {
  await page.evaluate(() => {
    window.globe.view.split = 0;
    document.querySelector('#divider').hidden = true;
    window.globe.view.redraw();
  });
  await page.waitForTimeout(1200);
  mkdirSync(options.pictures, { recursive: true });
  const path = join(options.pictures, `${name}.png`);
  await page.locator('#view').screenshot({ path });
  return path;
}

const problems = [],
  results = [];
let error, browser;
try {
  browser = await chromium.launch({
    channel: 'chromium',
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.setDefaultTimeout(300_000);
  page.on('pageerror', (e) => problems.push(`page error: ${String(e).slice(0, 300)}`));
  page.on('console', (message) => {
    // The browser's own request for an icon is answered 404.
    if (message.type() === 'error' && !message.text().includes('404'))
      problems.push(`console error: ${message.text().slice(0, 300)}`);
  });
  await page.goto(url);
  await isThere(page);
  if (options.pictures) await picture(page, '0-before');
  for (const [i, { call, ...what }] of calls.entries()) {
    const answer = await page.evaluate(makeCall, { call, ...what, version: options.read });
    const result = { call, ...(what.rule && { rule: what.rule }), answer };
    results.push(result);
    if (answer.status !== 'previewed' && !answer.dropped) continue;
    // The tiles are built after the call has answered.
    await isThere(page);
    result.drawn = await page.evaluate(() => window.globe.tiles.lastChange);
    if (options.pictures) result.picture = await picture(page, `${i + 1}-${call}`);
  }
} catch (e) {
  error = String(e).slice(0, 600);
} finally {
  await browser?.close();
}
console.log(JSON.stringify({ results, problems, ...(error && { error }) }, null, 1));
process.exitCode = error || problems.length ? 1 : 0;
