// TASK-545: the specimen boards. Opens each region's specimen town (dev/specimen) in a test build
// of the app, in the Model city style, and writes:
//   board-<region>.png      the grid from an oblique aerial view at day, every building labelled
//                           with what the rules chose, rows and columns headed;
//   rows-<region>.png       a closer strip of each row, labelled;
//   relations-<region>.png  each row's base specimen over 400 seeds: use × age band → walls,
//                           windows, street storey, roof shape and finish;
//   board-tile-night.png    the central European board at night.
// The labels come from the page (window.cityflowsSpecimen, dev/specimen/labels.ts), which calls
// the rule functions on the city the app has open.
//
//   npm run build -- --mode test && npx vite preview --mode test --port 5761
//   node dev/specimen/boards.mjs --url http://127.0.0.1:5761/ --out boards [--regions tile,slate]
//        [--only board,rows,relations,night]
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const { chromium } = createRequire('D:/cityflows/package.json')('@playwright/test');

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? fallback : args[i + 1];
};
const url = opt('url', 'http://127.0.0.1:5761/');
const out = opt('out', 'boards');
const regions = opt('regions', 'tile,slate,shingle,neutral').split(',');
const only = opt('only', 'board,rows,relations,night').split(',');
mkdirSync(out, { recursive: true });

const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );
const ageWords = { old: 'Old', postwar: 'Post-war', modern: 'Modern', none: 'No age' };

const browser = await chromium.launch({
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});

async function openTown(region, viewport) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(300_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.route(/^https:\/\//, (r) => r.abort());
  const address = new URL(url);
  address.searchParams.set('city', `specimen-${region}`);
  await page.goto(address.href);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Play').click({ trial: true });
  // Map labels off: the board's own labels name everything.
  const show = page
    .getByRole('navigation', { name: 'Panels' })
    .getByRole('button', { name: 'Show', exact: true });
  await show.click();
  const layers = page.getByRole('region', { name: 'Map layers' });
  const closed = layers.locator('.disclosure-header[aria-expanded="false"]');
  while ((await closed.count()) > 0) await closed.first().click();
  await layers.getByLabel('Labels', { exact: true }).uncheck();
  await show.click();
  for (const name of ['Hide sidebar', 'Hide inspector'])
    if (await button(name).isVisible()) await button(name).click();
  await button('3D').click();
  await page.addStyleTag({ content: '.map-corner { visibility: hidden !important; }' });
  await page.mouse.move(0, 0);
  await page.waitForFunction(
    () =>
      document.querySelector('canvas[data-view="3d"]')?.getAttribute('data-build-ms') &&
      window.cityflows?.view3D?.(),
  );
  await page.evaluate(() => (window.cityflowsRenderContinuously = true));
  return { page, context, errors, canvas: page.getByLabel('3D city view', { exact: true }) };
}

const settle = (page, ms = 3000) =>
  page.waitForTimeout(ms).then(() =>
    page.evaluate(async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r));
    }),
  );

/** Sets the view and fits the ground points into the canvas less `margin` (px each side). */
async function fit(page, points, pitch, bearing, margin) {
  const size = await page.evaluate(() => {
    const c = document.querySelector('canvas[data-view="3d"]');
    return { w: c.clientWidth, h: c.clientHeight };
  });
  let centre = {
    x: (Math.min(...points.map((p) => p.x)) + Math.max(...points.map((p) => p.x))) / 2,
    y: (Math.min(...points.map((p) => p.y)) + Math.max(...points.map((p) => p.y))) / 2,
  };
  let zoom = 1;
  for (let i = 0; i < 6; i++) {
    await page.evaluate((v) => window.cityflows.setView3D(v.centre, v.zoom, v.pitch, v.bearing), {
      centre,
      zoom,
      pitch,
      bearing,
    });
    const shown = await project(page, points);
    const xs = shown.map((p) => p.x),
      ys = shown.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const room = {
      w: size.w - margin.left - margin.right,
      h: size.h - margin.top - margin.bottom,
    };
    // Shift the centre toward where the points' box should be, then scale to fit.
    const dx = (x0 + x1) / 2 - (margin.left + room.w / 2),
      dy = (y0 + y1) / 2 - (margin.top + room.h / 2);
    const rad = (bearing * Math.PI) / 180;
    const along = dy / zoom / Math.sin((pitch * Math.PI) / 180);
    centre = {
      x: centre.x + (dx / zoom) * Math.cos(rad) + along * Math.sin(rad),
      y: centre.y - (dx / zoom) * Math.sin(rad) + along * Math.cos(rad),
    };
    zoom *= Math.min(room.w / (x1 - x0), room.h / (y1 - y0));
  }
  await page.evaluate((v) => window.cityflows.setView3D(v.centre, v.zoom, v.pitch, v.bearing), {
    centre,
    zoom,
    pitch,
    bearing,
  });
  return { centre, zoom };
}

/** Ground points on the canvas, px. The camera's matrices update when it draws: a captured frame
 * makes it draw first. */
const project = (page, points) =>
  page.evaluate(async (ps) => {
    await window.cityflows.capture3D();
    return ps.map((p) => window.cityflows.worldToScreen(p));
  }, points);

/** Writes the page of `html` (its body `width` wide) as a PNG. */
async function compose(path, html, width) {
  const page = await browser.newPage({ viewport: { width, height: 400 } });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path, fullPage: true });
  await page.close();
}

const style = `
  * { box-sizing: border-box; }
  body { margin: 0; font: 12px/1.3 Arial, Helvetica, sans-serif; color: #1d2327; background: #f4f2ee; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 0 0 4px; }
  .sw { display: inline-block; width: 10px; height: 10px; border: 1px solid #0006; vertical-align: -1px; margin-right: 2px; }
  .muted { color: #59636b; }
  .miss { color: #a1260d; font-weight: bold; }
  .new { color: #0b5d4b; }
`;

function accessoryText(accessories, props) {
  const parts = Object.entries(accessories).map(([k, n]) => (n > 1 ? `${n} ${k}s` : k));
  if (props) parts.push(`${props} roof props`);
  return parts.length ? parts.join(', ') : 'nothing on the roof';
}

/** TASK-544's outputs on a building: new flats' facade and penthouse, balconies, a green roof,
 * solar on a flat roof, the big rooftop plant. */
function newText(l) {
  const f = l.facts,
    r = l.roof,
    parts = [];
  if (f.flats)
    parts.push(
      `flats <b>${f.flats.variant}</b> accent ${f.flats.accent}${f.flats.allTall ? ', tall windows throughout' : ''}`,
    );
  if (r.penthouse) parts.push(`penthouse ${r.penthouse.w}×${r.penthouse.d} m`);
  else if (f.flats?.penthouse) parts.push('penthouse does not fit');
  if (l.balconies)
    parts.push(
      `${l.balconies.count} ${l.balconies.kind} balconies${l.balconies.staggered ? ' staggered' : ''} (${l.balconies.railing})`,
    );
  else if (f.balcony) parts.push(`${f.balcony.kind} balconies: no bay fits`);
  if (l.recognised) parts.push(`building=yes taken for <b>${l.recognised}</b>`);
  if (l.doors)
    parts.push(
      `${l.doors.count} garage door${l.doors.count > 1 ? 's' : ''} (${l.doors.kind}, ${l.doors.widthM} m)${l.doors.walls > 1 ? ` on ${l.doors.walls} walls` : ''}`,
    );
  else if (['garage', 'garages'].includes(l.inputs.sub))
    parts.push('no garage door: no wall a door fits');
  if (r.green) parts.push(`<b>green roof</b> ${r.green}`);
  if (r.plant)
    parts.push(
      `plant: ${[r.plant.plantRoom && 'plant room', `${r.plant.handlers} air handlers`, r.plant.towers && `${r.plant.towers} cooling towers`].filter(Boolean).join(', ')}`,
    );
  if (r.solar)
    parts.push(`PV ${Math.round(r.solar.share * 100)}%${r.solar.drawn ? ': drawn' : ''}`);
  return parts.length ? `<span class="new">${parts.join(' · ')}</span>` : '';
}

/** A building's label: the rules' outputs, then the inputs that differ by plot. */
function label(l, unreached, short = false) {
  const f = l.facts,
    r = l.roof;
  const age =
    unreached && l.facts.age !== unreached
      ? `<span class="miss">${ageWords[f.age]} (${ageWords[unreached].toLowerCase()} not reached)</span>`
      : `<b>${ageWords[f.age]}</b>`;
  const lines = [
    `${l.cell ? `<u>${esc(l.cell)}</u>: ` : ''}${age} · ${f.ground === 'none' ? 'no street storey' : f.ground}${f.shutters ? ' · shutters' : ''}${f.industrial ? ' · industrial' : ''}`,
    `walls <i class="sw" style="background:${hex(f.wall.colour)}"></i>${f.wall.material}${f.wall.mapped ? ' (mapped)' : ''} · windows ${f.kind}`,
    `roof ${r.shape} <span class="muted">${r.source}</span> · <i class="sw" style="background:${hex(r.colour)}"></i>${r.finish}${r.fallback ? ` <span class="miss">(${esc(r.fallback)})</span>` : ''}`,
  ];
  const added = newText(l);
  if (added) lines.push(added);
  if (!short) {
    lines.push(accessoryText(r.accessories, r.props));
    const tags = l.inputs.tags.map(([k, v]) => `${k}=${v}`).join(' ');
    lines.push(
      `<span class="muted">${l.inputs.areaM2} m² · ${l.inputs.heightM} m${l.inputs.levels ? ` · ${l.inputs.levels} lv` : ''} · built ${l.inputs.built}${l.inputs.commercialLand ? ' · commercial land' : ''}</span>`,
    );
    if (tags) lines.push(`<span class="muted">${esc(tags)}</span>`);
  }
  return lines.join('<br>');
}

/** The board: the canvas, its headings and a label at every building's street front. */
async function board(region, night) {
  const width = 3600,
    height = 4300;
  const town = await openTown(region, { width, height });
  const { page, canvas } = town;
  await page.evaluate(
    (mode) =>
      window.cityflows.setVisual({ style: 'model', mode, weather: 'clear', date: '2026-06-15' }),
    night ? 'night' : 'day',
  );
  const report = await page.evaluate(() => window.cityflowsSpecimen.report());
  const { halfWidth, streets } = report;
  const grid = [
    { x: -halfWidth, y: streets[0] },
    { x: halfWidth, y: streets[0] },
    { x: halfWidth, y: streets.at(-1) },
    { x: -halfWidth, y: streets.at(-1) },
  ];
  await fit(page, grid, 60, 0, { left: 320, right: 40, top: 200, bottom: 230 });
  await settle(page, 5000);
  const image = (await canvas.screenshot()).toString('base64');
  const fronts = await project(
    page,
    report.labels.map((l) => l.front),
  );
  const rowsAt = await project(
    page,
    report.rowSpans.map((s) => ({ x: -halfWidth, y: (s.north + s.south) / 2 })),
  );
  const columnX = report.columns.map((_, j) => report.labels[j].front.x);
  const columnsAt = await project(
    page,
    columnX.map((x) => ({ x, y: streets[0] })),
  );
  const columnAge = Object.fromEntries(
    report.columns.map((c) => [
      c.id,
      ['old', 'postwar', 'modern'].includes(c.id) ? c.id : undefined,
    ]),
  );
  const rowOf = Object.fromEntries(report.rows.map((r) => [r.id, r]));
  const ageOf = (l) => (l.cell ? undefined : columnAge[l.column]);
  const misses = report.labels.filter((l) => ageOf(l) && l.facts.age !== ageOf(l));
  const html = `<!doctype html><style>${style}
    .wrap { position: relative; width: ${width}px; height: ${height}px; }
    .wrap > img { position: absolute; inset: 0; }
    .lab { position: absolute; transform: translateX(-50%); width: 232px; padding: 2px 4px; font-size: 10.5px; line-height: 1.22;
      background: #fffffff0; border: 1px solid #0003; border-radius: 3px; }
    .row { position: absolute; transform: translate(-100%, -50%); width: 300px; padding: 3px 8px; margin-left: -10px; text-align: right; font-size: 15px; background: #fffffff0; border-radius: 3px; width: auto; max-width: 300px; }
    .col { position: absolute; transform: translate(-50%, -100%); width: 220px; text-align: center; font-size: 14px; padding: 3px 6px; margin-top: -8px; background: #fffffff0; border-radius: 3px; }
    .title { position: absolute; left: 30px; top: 20px; width: ${width - 60}px; }
    .legend { position: absolute; left: 30px; bottom: 20px; width: ${width - 60}px; font-size: 13px; }
    .title, .legend { background: #fffffff0; padding: 8px 12px; border-radius: 4px; }
  </style><div class="wrap"><img src="data:image/png;base64,${image}">
  <div class="title"><h1>${esc(report.name)}${night ? ' at night' : ''}</h1>
    <div>Model city style. roofRegion gives <b>${region}</b> for this location. One specimen per plot; each label lists what the rules chose (src/render3d: facade-style.ts, roof-finish.ts, guessed-roofs.ts, roof-accessories.ts, rooftops.ts), read in the page from the building as the app imported it.</div></div>
  ${report.columns
    .map(
      (c, j) =>
        `<div class="col" style="left:${columnsAt[j].x}px; top:${columnsAt[j].y - 6}px"><b>${esc(c.name)}</b><br><span class="muted">${esc(c.note)}</span></div>`,
    )
    .join('')}
  ${report.rowSpans
    .map(
      (s, i) =>
        `<div class="row" style="left:${rowsAt[i].x - 10}px; top:${rowsAt[i].y}px"><b>${esc(rowOf[s.row].name)}</b><br><span class="muted">building=${esc(rowOf[s.row].building)}${rowOf[s.row].cells ? '<br>own columns, named on each label' : ''}</span></div>`,
    )
    .join('')}
  ${report.labels
    .map(
      (l, i) =>
        `<div class="lab" style="left:${fronts[i].x}px; top:${fronts[i].y}px">${label(l, ageOf(l))}</div>`,
    )
    .join('')}
  <div class="legend">
    <b>Reading a label.</b> Line 1: age band (ageOf) · street storey (groundOf) · shutters (hasShutters). Line 2: wall material and colour (wallFinish, as wallStyle packs them for the shader; "mapped" where building:material or building:colour won) · facade kind (facadeKind: plain, ribbon, curtain, stone). Line 3: roof as drawn (mapped roof:shape, a guess by guessRoof or sawtoothOf, else the default flat) · finish and colour (roofFinish). <span class="new">Green line (TASK-544):</span> a new block's facade (apartmentStyleOf) and penthouse (penthouseOf), balconies (balconyStyleOf, balconyPlan; the scene builds them within 400 m of the view's centre, balconyRadiusM, so the board's outer plots show none), a green roof (greenRoofOf), the big rooftop plant (largePlantOf), solar on a flat roof (solarShare: the chance; "drawn" where rooftopProps laid panel rows). Next line: roof accessories (roofAccessories; solar there is drawn arrays) or flat-roof props (rooftopProps). Then the inputs: footprint, height, mapped storeys, built share round the plot (builtShare; 0.4 counts as a dense centre), commercial land, and the plot's tags.
    <br><b>Age is not in the data.</b> ageOf guesses it from the building type, a mapped glass or concrete finish, a mapped pitched roof, footprint, height and built share, then the building's seed (a hash of its outline) picks. The Old, Post-war and Modern columns move each building by at most 1 m in 10 cm steps until ageOf gives the column's band; the new apartment row moves each until the rules give its cell's look.
    ${misses.length ? `<br><span class="miss">Not reached by any step:</span> ${misses.map((l) => `${esc(rowOf[l.row].name)} × ${l.column}`).join('; ')}.` : ''}
  </div></div>`;
  await compose(join(out, `board-${region}${night ? '-night' : ''}.png`), html, width);
  if (town.errors.length) console.error(region, town.errors.slice(0, 5));
  await town.context.close();
}

/** Each row closer: every specimen from the street side, all of a row at one scale (its largest
 * fills the frame), captioned with what the rules chose. */
async function rows(region) {
  const width = 1800,
    height = 1100,
    shot = { w: 430, h: 400 };
  const town = await openTown(region, { width, height });
  const { page } = town;
  await page.evaluate(() =>
    window.cityflows.setVisual({
      style: 'model',
      mode: 'day',
      weather: 'clear',
      date: '2026-06-15',
    }),
  );
  // The groves stand in front of the facades this close.
  const treesOff = await page.evaluate(() => {
    window.cityflowsSpecimen.trees?.(false);
    return !!window.cityflowsSpecimen.trees;
  });
  const report = await page.evaluate(() => window.cityflowsSpecimen.report());
  const box = await page.getByLabel('3D city view', { exact: true }).boundingBox();
  const name = Object.fromEntries(report.columns.map((c) => [c.id, c.name]));
  const strips = [];
  for (const span of report.rowSpans) {
    const row = report.rows.find((r) => r.id === span.row);
    const labels = report.labels.filter((l) => l.row === span.row);
    const extent = (l) =>
      Math.max(...l.corners.map((c) => c.x)) - Math.min(...l.corners.map((c) => c.x));
    const zoom = (0.8 * shot.w) / Math.max(...labels.map(extent));
    const cells = [];
    for (const l of labels) {
      const ys = l.corners.map((c) => c.y);
      const centre = { x: l.front.x, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
      await page.evaluate((v) => window.cityflows.setView3D(v.centre, v.zoom, 32, 0), {
        centre,
        zoom,
      });
      await settle(page, 1200);
      const image = (
        await page.screenshot({
          clip: {
            x: box.x + box.width / 2 - shot.w / 2,
            y: box.y + box.height / 2 - shot.h * 0.62,
            width: shot.w,
            height: shot.h,
          },
        })
      ).toString('base64');
      const age = !l.cell && ['old', 'postwar', 'modern'].includes(l.column) ? l.column : undefined;
      cells.push(
        `<figure><img src="data:image/png;base64,${image}"><figcaption><b>${esc(l.cell ?? name[l.column])}</b><br>${label({ ...l, cell: undefined }, age, true)}</figcaption></figure>`,
      );
    }
    strips.push(
      `<h2>${esc(row.name)} <span class="muted">building=${esc(row.building)} · one scale across the row</span></h2><div class="strip">${cells.join('')}</div>`,
    );
  }
  const html = `<!doctype html><style>${style}
    body { padding: 20px; width: ${8 * (shot.w + 8) + 40}px; }
    .strip { display: flex; gap: 8px; margin-bottom: 18px; }
    figure { margin: 0; width: ${shot.w}px; }
    figure img { display: block; }
    figcaption { font-size: 11px; padding: 3px 2px; line-height: 1.25; }
  </style><h1>${esc(report.name)}: each row closer</h1>
  <p>Model city style, day, from the street side (south) at 32°${treesOff ? ', trees off' : ''}. Every building of a row at the same scale. Caption: the column, then age · street storey · shutters, walls and windows, roof as drawn and its finish.</p>
  ${strips.join('')}`;
  await compose(join(out, `rows-${region}.png`), html, 8 * (shot.w + 8) + 40);
  if (town.errors.length) console.error(region, town.errors.slice(0, 5));
  await town.context.close();
}

/** Shares as a bar of labelled segments, each with the colours it drew. */
function bar(counts, n, colours, palette) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return `<div class="bar">${entries
    .map(([k, c], i) => {
      const share = Math.round((100 * c) / n);
      const chips = colours?.[k]
        ? [...new Set(colours[k])]
            .slice(0, 8)
            .map((h) => `<i class="sw" style="background:${hex(h)}"></i>`)
            .join('')
        : '';
      return `<span class="seg" style="flex:${c}; background:${palette[i % palette.length]}" title="${esc(k)}">${esc(k)} ${share}%</span>${chips ? `<span class="chips">${chips}</span>` : ''}`;
    })
    .join('')}</div>`;
}

async function relations(region) {
  const town = await openTown(region, { width: 1200, height: 800 });
  const data = await town.page.evaluate(() => window.cityflowsSpecimen.relations());
  await town.context.close();
  const tones = ['#d9e3ea', '#e9e0cf', '#dfe9d6', '#eadbe3', '#e4e4e4', '#d8e6e4'];
  const bands = ['old', 'postwar', 'modern', 'none'];
  const cell = (c) =>
    c
      ? `<div class="k">walls</div>${bar(c.wall, c.n, c.wallColours, tones)}
         <div class="k">windows</div>${bar(c.kind, c.n, null, tones)}
         <div class="k">street storey</div>${bar(c.ground, c.n, null, tones)}${c.shutters ? `<div class="muted">shutters on ${Math.round((100 * c.shutters) / c.n)}%</div>` : ''}
         <div class="k">roof shape</div>${bar(c.roofShape, c.n, null, tones)}
         <div class="k">roof finish</div>${bar(c.roofFinish, c.n, c.roofColours, tones)}
         ${c.flats ? `<div class="k">new flats' facade</div>${bar(c.flats, c.n, null, tones)}${c.penthouse ? `<div class="muted">penthouse wanted on ${Math.round((100 * c.penthouse) / c.n)}%</div>` : ''}` : ''}
         ${c.balcony ? `<div class="k">balconies</div>${bar(c.balcony, c.n, null, tones)}` : ''}
         ${c.flatRoofs ? `<div class="k">flat roofs: green</div>${bar(c.green, c.flatRoofs, null, tones)}<div class="muted">solar chance on a flat roof ${Math.round((100 * c.solar) / c.flatRoofs)}%</div>` : ''}`
      : '<div class="muted none">never</div>';
  const html = `<!doctype html><style>${style}
    body { padding: 24px; width: 2100px; }
    table { border-collapse: collapse; width: 100%; table-layout: fixed; }
    th, td { border-top: 1px solid #0002; padding: 8px 10px; vertical-align: top; text-align: left; }
    th { font-size: 14px; }
    .k { font-size: 10px; text-transform: uppercase; letter-spacing: .04em; color: #59636b; margin-top: 4px; }
    .bar { display: flex; flex-wrap: wrap; gap: 2px; align-items: center; }
    .seg { padding: 1px 4px; white-space: nowrap; font-size: 11px; border-radius: 2px; min-width: max-content; }
    .chips { margin-right: 6px; }
    .none { padding-top: 30px; text-align: center; }
  </style><h1>Use × age → what the rules choose: ${esc(region)} region</h1>
  <p>Each row's base specimen (its Old column plot, no roof tags) moved in 10 cm steps to ${data.rows[0].n} positions, so its seed varies; every outcome is a call to the rule functions (ageOf, groundOf, hasShutters, wallFinish via wallStyle, facadeKind, guessRoof, sawtoothOf, roofFinish; with TASK-544 apartmentStyleOf, balconyStyleOf, greenRoofOf, solarShare), counted by the age band ageOf gave. Swatches: the colours drawn. Windows: the facade kind (plain windows follow the age band: tall narrow windows in surrounds when old, ribbon windows post-war, storey-high glazing when modern).</p>
  <table><colgroup><col style="width:190px"><col style="width:190px">${bands.map(() => '<col>').join('')}</colgroup>
  <tr><th>Use</th><th>Age band share</th>${bands.map((b) => `<th>${ageWords[b]}</th>`).join('')}</tr>
  ${data.rows
    .map(
      (
        r,
      ) => `<tr><td><b>${esc(r.name)}</b><br><span class="muted">building=${esc(r.building)}<br>${r.areaM2} m², ${r.heightM} m</span></td>
      <td>${bar(r.ages, r.n, null, tones)}</td>${bands.map((b) => `<td>${cell(r.byAge[b])}</td>`).join('')}</tr>`,
    )
    .join('')}</table>`;
  await compose(join(out, `relations-${region}.png`), html, 2148);
  return data;
}

for (const region of regions) {
  const started = Date.now();
  if (only.includes('board')) await board(region, false);
  if (only.includes('night') && region === 'tile') await board(region, true);
  if (only.includes('rows')) await rows(region);
  if (only.includes('relations')) await relations(region);
  console.log(region, 'done in', Math.round((Date.now() - started) / 1000), 's');
}
await browser.close();
