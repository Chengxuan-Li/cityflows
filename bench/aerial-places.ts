import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { areaD, booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import { cumulativeLengths, nearestOnPolyline, pointAtDistance } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import {
  ATTRIBUTION,
  cityOverlay,
  LAYER,
  LICENCE,
  mercatorBox,
  path,
  profileScript,
  section,
  SERVICE,
  type Line,
  type Tile,
} from './aerial-overlay';
import { openBundled } from './bundled-cities';

// TASK-446: two trees' road drawings over open aerial imagery, place by place (PLACES), for saying
// which is closer to the ground. The overlay and its cross-sections are TASK-216's.
//   node --experimental-strip-types --import ./bench/register.ts bench/aerial-places.ts <command>
//   dump <data-dir> <name>       this tree's drawing of every place, as <name>.json; copy this file
//                                and aerial-overlay.ts into the other tree for its dump
//   fetch <data-dir>             the imagery crops, 120 m a place (--only <id,id>)
//   diff <data-dir>              the carriageway areas one drawing has and the other has not
//   register <data-dir>          where the imagery's painted lines lie against both drawings' centres
//   render <data-dir> <out-dir>  aerial | main | branch at one scale, and each place's stations
//                                as straightened strips (--only <id,id>)
// `fetch` stops unless the service itself still states the open licence named in SERVICES. Crops
// are third-party data and stay outside the repository.

/** The crop of a place: 120 m, or as `sizeM`. */
const SIZE_M = 120;
const MAX_GROUND_M = 0.2;

interface Service {
  licenceUrl: string;
  /** Text of `licenceUrl` without which nothing is fetched. */
  licence: string;
  attribution: string;
  /** Flown: from LGL's Bildflugkacheln layer, swisstopo's swissimage-dop10 metadata layer and
   * MassGIS's service description, read for these places on 2026-11-30. */
  date: string;
  /** The images covering a box of the local frame. */
  images: (box: Box, origin: Origin) => Omit<Tile, 'file'>[];
}
interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface Origin {
  lon: number;
  lat: number;
}

const wms =
  (url: string, layer: string, groundM: number): Service['images'] =>
  (box, origin) => {
    const width = Math.round((box.x1 - box.x0) / groundM);
    const height = Math.round((box.y1 - box.y0) / groundM);
    const bbox = mercatorBox(box.x0, box.y0, box.x1, box.y1, origin).map((v) => v.toFixed(3));
    return [
      {
        ...box,
        width,
        height,
        url:
          `${url}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${layer}&STYLES=&CRS=EPSG:3857` +
          `&BBOX=${bbox.join(',')}&WIDTH=${width}&HEIGHT=${height}&FORMAT=image/jpeg`,
      },
    ];
  };

const HALF_WORLD_M = Math.PI * 6378137;

/** The Web Mercator tiles of one level over a box of the local frame. The frame is Web Mercator
 * scaled by cos(lat0) about the origin, so a tile keeps its axes. */
export function webTiles(box: Box, origin: Origin, level: number) {
  const scale = Math.cos((origin.lat * Math.PI) / 180);
  const size = (2 * HALF_WORLD_M) / 2 ** level;
  const [mx0, my0, mx1, my1] = mercatorBox(box.x0, box.y0, box.x1, box.y1, origin) as [
    number,
    number,
    number,
    number,
  ];
  const [ox, oy] = mercatorBox(0, 0, 0, 0, origin) as [number, number];
  const tiles = [];
  for (let row = Math.floor((HALF_WORLD_M - my1) / size); row * size < HALF_WORLD_M - my0; row++)
    for (let col = Math.floor((mx0 + HALF_WORLD_M) / size); col * size < mx1 + HALF_WORLD_M; col++)
      tiles.push({
        col,
        row,
        x0: (col * size - HALF_WORLD_M - ox) * scale,
        x1: ((col + 1) * size - HALF_WORLD_M - ox) * scale,
        y0: (oy - HALF_WORLD_M + row * size) * scale,
        y1: (oy - HALF_WORLD_M + (row + 1) * size) * scale,
      });
  return tiles;
}

const MASSGIS =
  'https://tiles.arcgis.com/tiles/hGdibHYSPO59RG1h/arcgis/rest/services/Massachusetts_Aerial_Imagery_2025/MapServer';

const SERVICES: Record<string, Service> = {
  freiburg: {
    licenceUrl: `${SERVICE}?REQUEST=GetCapabilities&SERVICE=WMS`,
    licence: LICENCE,
    attribution: ATTRIBUTION,
    date: '2025-08-25',
    images: wms(SERVICE, LAYER, 0.2),
  },
  'zurich-airport': {
    licenceUrl: 'https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices',
    licence: 'may be used, distributed and made accessible',
    attribution: 'Orthophoto: SWISSIMAGE, ©swisstopo',
    date: '2025',
    images: wms('https://wms.geo.admin.ch/', 'ch.swisstopo.swissimage-product', 0.1),
  },
  'boston-logan': {
    licenceUrl:
      'https://www.arcgis.com/sharing/rest/content/items/a3bbd504c80746ac9aedc7b5ca4e0d00?f=json',
    licence: 'No restrictions apply to these data',
    attribution:
      'Orthophoto 2025: MassGIS (Bureau of Geographic Information), Commonwealth of Massachusetts EOTSS',
    date: '2025-03-18 to 2025-04-23',
    images: (box, origin) =>
      webTiles(box, origin, 20).map(({ col, row, ...tile }) => ({
        ...tile,
        width: 256,
        height: 256,
        url: `${MASSGIS}/tile/20/${row}/${col}`,
      })),
  },
};

interface Place {
  id: string;
  city: string;
  centre: [number, number];
  sizeM?: number;
  /** Cross-sections: [road, station on its OSM centreline (m), half length (m)]. */
  stations: [string, number, number][];
}

export const PLACES: Place[] = [
  {
    id: 'freiburg-n1259',
    city: 'freiburg',
    centre: [-225, -315],
    stations: [
      ['r:1262', 20, 16],
      ['r:1262', 40, 16],
      ['r:1262', 60, 16],
    ],
  },
  {
    id: 'freiburg-n1261',
    city: 'freiburg',
    centre: [-205, -355],
    stations: [
      ['r:1262', 70, 16],
      ['r:1262', 78, 16],
      ['r:1262', 85, 16],
    ],
  },
  {
    id: 'zurich-void',
    city: 'zurich-airport',
    centre: [1430, 972],
    stations: [
      ['r:2982', 30, 18],
      ['r:2982', 45, 18],
      ['r:2982', 55, 18],
    ],
  },
  {
    id: 'zurich-overlap',
    city: 'zurich-airport',
    centre: [1410, -95],
    stations: [
      ['r:2093', 250, 22],
      ['r:2093', 270, 22],
      ['r:2093', 295, 22],
      ['r:2093', 310, 22],
    ],
  },
  {
    id: 'zurich-n1063',
    city: 'zurich-airport',
    centre: [1150, 1835],
    sizeM: 160,
    stations: [
      ['r:1064', 205, 22],
      ['r:1064', 230, 22],
      ['r:1064', 270, 22],
      ['r:1064', 285, 22],
    ],
  },
  // TASK-449: the three-lane trunks beyond the lane gains above.
  {
    id: 'zurich-trunk-n2092',
    city: 'zurich-airport',
    centre: [1300, -190],
    sizeM: 180,
    stations: [
      ['r:5846', 5, 18],
      ['r:5846', 40, 18],
      ['r:5846', 80, 18],
      ['r:5846', 120, 18],
      ['r:5846', 160, 18],
    ],
  },
  {
    id: 'zurich-trunk-n1063',
    city: 'zurich-airport',
    centre: [1140, 1985],
    sizeM: 200,
    stations: [
      ['r:2956', 5, 18],
      ['r:2956', 40, 18],
      ['r:2956', 80, 18],
      ['r:2956', 120, 18],
      ['r:2956', 170, 18],
    ],
  },
  {
    id: 'zurich-trunk-n2089',
    city: 'zurich-airport',
    centre: [1510, 80],
    sizeM: 200,
    stations: [
      ['r:2091', 160, 18],
      ['r:2091', 185, 18],
      ['r:2961', 5, 18],
      ['r:2961', 40, 18],
      ['r:2961', 80, 18],
      ['r:2961', 120, 18],
    ],
  },
  {
    id: 'boston-n2041',
    city: 'boston-logan',
    centre: [-1875, -1165],
    stations: [
      ['r:4179', 385, 16],
      ['r:4179', 400, 16],
      ['r:4179', 415, 16],
    ],
  },
  {
    id: 'boston-r4212',
    city: 'boston-logan',
    centre: [-1350, -610],
    stations: [
      ['r:4212', 90, 16],
      ['r:4212', 125, 16],
      ['r:4212', 160, 16],
    ],
  },
  {
    id: 'boston-r4212-west',
    city: 'boston-logan',
    centre: [-1450, -650],
    stations: [
      ['r:4212', 225, 16],
      ['r:4212', 250, 16],
      ['r:4212', 275, 16],
    ],
  },
  {
    id: 'boston-r4210',
    city: 'boston-logan',
    centre: [-1375, -650],
    stations: [
      ['r:4210', 115, 16],
      ['r:4210', 150, 16],
      ['r:4210', 200, 16],
    ],
  },
];

const boxOf = ({ centre: [x, y], sizeM = SIZE_M }: Place): Box => ({
  x0: x - sizeM / 2,
  y0: y - sizeM / 2,
  x1: x + sizeM / 2,
  y1: y + sizeM / 2,
});

interface Drawing {
  kerbs: Line[];
  lines: Line[];
  polygons: Line[];
  laneEdges: Line[];
  strips: Line[];
  centrelines: Line[];
  rails: Line[];
  labels: { at: Vec2; text: string; cls: string }[];
  sections: ReturnType<typeof section>[];
}

type Dump = Record<string, Drawing & { origin: Origin }>;

const touches = (points: readonly Vec2[], box: Box) =>
  points.some((p, i) => {
    const q = points[Math.max(0, i - 1)]!;
    return (
      Math.max(p.x, q.x) > box.x0 &&
      Math.min(p.x, q.x) < box.x1 &&
      Math.max(p.y, q.y) > box.y0 &&
      Math.min(p.y, q.y) < box.y1
    );
  });

async function dump(dir: string, name: string) {
  const out: Dump = {};
  for (const id of [...new Set(PLACES.map((place) => place.city))]) {
    const places = PLACES.filter((place) => place.city === id);
    const { city } = await openBundled(id);
    const overlay = cityOverlay(city, (p, margin = 200) =>
      places.some((place) => {
        const box = boxOf(place);
        return (
          p.x > box.x0 - margin &&
          p.x < box.x1 + margin &&
          p.y > box.y0 - margin &&
          p.y < box.y1 + margin
        );
      }),
    );
    for (const place of places) {
      const box = boxOf(place);
      const near = (items: Line[]) => items.filter((item) => touches(item.points, box));
      out[place.id] = {
        origin: city.geo!.origin,
        kerbs: near(overlay.kerbs),
        lines: near(overlay.lines),
        polygons: near(overlay.polygons),
        laneEdges: near(overlay.laneEdges),
        strips: near(overlay.strips),
        centrelines: near(overlay.centrelines),
        rails: near(overlay.rails),
        labels: overlay.labels.filter((label) => touches([label.at], box)),
        sections: place.stations.map((station) => section(overlay, station)),
      };
    }
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(out));
}

const readDump = (dir: string, name: string) =>
  JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')) as Dump;

/** The areas (m²) of `a`'s carriageways outside `b`'s in a box, with their bounds. */
export function drawnOnlyBy(a: Line[], b: Line[], box: Box) {
  const frame = [
    { x: box.x0, y: box.y0 },
    { x: box.x1, y: box.y0 },
    { x: box.x1, y: box.y1 },
    { x: box.x0, y: box.y1 },
  ];
  // Grades apart: a bridge's carriageway is not the street's below it.
  return ['kerb', 'kerb-off'].flatMap((cls) => {
    const rings = (items: Line[]) =>
      items.filter((item) => item.cls === cls).map((item) => item.points);
    const own = booleanOpD(
      ClipType.Difference,
      rings(a),
      rings(b).length ? rings(b) : null,
      FillRule.NonZero,
      3,
    );
    return booleanOpD(ClipType.Intersection, own, [frame], FillRule.NonZero, 3)
      .map((ring) => ({
        cls,
        areaM2: areaD(ring),
        x: [Math.min(...ring.map((p) => p.x)), Math.max(...ring.map((p) => p.x))],
        y: [Math.min(...ring.map((p) => p.y)), Math.max(...ring.map((p) => p.y))],
      }))
      .filter((part) => Math.abs(part.areaM2) > 0.5);
  });
}

function diff(dir: string) {
  const [main, branch] = [readDump(dir, 'main'), readDump(dir, 'branch')];
  for (const place of PLACES) {
    const box = boxOf(place);
    for (const [label, a, b] of [
      ['main only', main, branch],
      ['branch only', branch, main],
    ] as const)
      for (const part of drawnOnlyBy(a[place.id]!.kerbs, b[place.id]!.kerbs, box))
        console.info(
          `${place.id} ${label} ${part.cls} ${part.areaM2.toFixed(1)} m2, x ${part.x.map((v) => v.toFixed(0)).join(' to ')}, y ${part.y.map((v) => v.toFixed(0)).join(' to ')}`,
        );
  }
}

async function fetchCrops(dir: string, places: Place[]) {
  mkdirSync(dir, { recursive: true });
  for (const place of places) {
    const service = SERVICES[place.city];
    if (!service) throw new Error(`No open imagery for ${place.city}`);
    const licence = await (await fetch(service.licenceUrl)).text();
    if (!licence.includes(service.licence))
      throw new Error(`${service.licenceUrl} no longer states "${service.licence}"`);
    const { city } = await openBundled(place.city);
    const box = boxOf(place);
    const tiles: Tile[] = [];
    for (const [i, image] of service.images(box, city.geo!.origin).entries()) {
      if ((image.x1 - image.x0) / image.width > MAX_GROUND_M + 1e-6) throw new Error('Too coarse');
      const response = await fetch(image.url);
      const bytes = new Uint8Array(await response.arrayBuffer());
      // Untrusted bytes: only a JPEG or PNG is kept.
      const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
      const png = bytes[0] === 0x89 && bytes[1] === 0x50;
      if (!response.ok || (!jpeg && !png))
        throw new Error(`${image.url}: ${response.status} ${response.headers.get('content-type')}`);
      const file = `${place.id}-${i}.${jpeg ? 'jpg' : 'png'}`;
      writeFileSync(join(dir, file), bytes);
      tiles.push({ file, ...image });
    }
    const record = { ...service, images: undefined, fetched: new Date().toISOString(), box, tiles };
    writeFileSync(join(dir, `${place.id}.tiles.json`), JSON.stringify(record, null, 2));
    console.info(`${place.id}: ${tiles.length} images`);
  }
}

const readTiles = (dir: string, place: Place) =>
  JSON.parse(readFileSync(join(dir, `${place.id}.tiles.json`), 'utf8')) as {
    tiles: Tile[];
  };

const STYLE = `
html,body{margin:0;background:#222;font-family:Arial,sans-serif;color:#fff;font-size:12px}
body{display:inline-block}
svg{display:block}
path{fill:none;vector-effect:non-scaling-stroke;stroke-linejoin:round}
.kerb{stroke:#00e5ff;stroke-width:2.4;fill:#00e5ff;fill-opacity:.1}
.kerb-off{stroke:#00e5ff;stroke-width:2.4;fill:#00e5ff;fill-opacity:.1}
.m-edge{stroke:#ffe600;stroke-width:.6}
.m-lane,.m-centre,.m-channel,.m-bus{stroke:#ffe600;stroke-width:1.3}
.m-hatch{stroke:#ffb000;stroke-width:1}.m-arrow{stroke:#ffe600;stroke-width:1}
.m-stop{stroke:#ff2a2a;stroke-width:2}.crossing{stroke:#ff3df5;stroke-width:1}
.lane-edge{stroke:#fff;stroke-width:.8;opacity:.7}
.osm{stroke:#fff;stroke-width:1;stroke-dasharray:2 4}
.rail,.rail-off{stroke:#ff8a00;stroke-width:1}.strip{stroke:#7dff6a;stroke-width:1}
.cut{stroke:#ff3df5;stroke-width:1.5}
text{paint-order:stroke;stroke:#000;stroke-width:3px;fill:#fff;font-size:12px}
.panels{display:flex;gap:4px}.panel{position:relative}
.name{position:absolute;left:4px;top:4px;padding:1px 5px;background:rgba(0,0,0,.65)}
.caption{padding:3px 6px}`;

/** The credit every picture carries. */
const credit = ({ city }: Place) =>
  `${SERVICES[city]!.attribution} (flown ${SERVICES[city]!.date}) | roads: OpenStreetMap contributors, ODbL`;

const images = (dir: string, tiles: Tile[]) =>
  tiles
    .map(
      (t) =>
        `<image href="${pathToFileURL(join(dir, t.file)).href}" x="${t.x0}" y="${t.y0}" width="${t.x1 - t.x0}" height="${t.y1 - t.y0}" preserveAspectRatio="none"/>`,
    )
    .join('');

const shapes = (drawing: Drawing) =>
  // One path, so that a hole in the carriageway stays open.
  ['kerb-off', 'kerb']
    .map((cls) => {
      const rings = drawing.kerbs.filter((ring) => ring.cls === cls);
      return `<path class="${cls}" fill-rule="evenodd" d="${rings.map((ring) => path(ring.points, true)).join('')}"/>`;
    })
    .join('') +
  [...drawing.strips, ...drawing.polygons]
    .map((l) => `<path class="${l.cls}" d="${path(l.points, true)}"/>`)
    .join('') +
  [...drawing.centrelines, ...drawing.rails, ...drawing.laneEdges, ...drawing.lines]
    .map((l) => `<path class="${l.cls}" d="${path(l.points, false)}"/>`)
    .join('');

/** Pixels per metre of the panels and the strips. */
const PANEL_PX = 5;
const STRIP_PX = 22;
/** The length along the road (m) a strip shows. */
const STRIP_M = 5;
const letter = (i: number) => String.fromCharCode(65 + i);

function placePage(dir: string, place: Place, drawings: Record<string, Drawing>) {
  const { tiles } = readTiles(dir, place);
  const box = boxOf(place);
  const size = box.x1 - box.x0;
  const px = (size * PANEL_PX * SIZE_M) / Math.max(size, SIZE_M);
  const perM = px / size;
  const picture = images(dir, tiles);
  const cuts = drawings
    .main!.sections.map(
      (cut, i) =>
        `<path class="cut" d="${path([cut.a, cut.b], false)}"/><g transform="translate(${cut.b.x} ${cut.b.y}) scale(${1 / perM})"><text>${letter(i)}</text></g>`,
    )
    .join('');
  const panel = (name: string, content: string) =>
    `<div class="panel"><svg width="${px}" height="${px}" viewBox="${box.x0} ${box.y0} ${size} ${size}">${picture}${content}</svg><div class="name">${name}</div></div>`;
  const bar = `<g transform="translate(${box.x1 - 24} ${box.y1 - 3})"><path d="M0 0H20" style="stroke:#fff;stroke-width:4"/></g>`;
  const panels =
    panel('aerial', cuts + bar) +
    Object.entries(drawings)
      .map(([name, drawing]) => panel(name, shapes(drawing)))
      .join('');
  const caption = `${place.id} | north up, bar 20 m | cyan: drawn carriageway, yellow: paint, white: lane edges, dotted: OSM | ${credit(place)}`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body><div id="panels"><div class="panels">${panels}</div><div class="caption">${caption}</div></div></body></html>`;
}

/** The stations' cross-sections straightened: left of travel to the left, the road running up.
 * Rows per station: the imagery alone, then the imagery with each drawing. */
function stripsPage(dir: string, place: Place, drawings: Record<string, Drawing>) {
  const { tiles } = readTiles(dir, place);
  const picture = images(dir, tiles);
  const rows = drawings.main!.sections.map((cut, i) => {
    const half = Math.hypot(cut.b.x - cut.a.x, cut.b.y - cut.a.y) / 2;
    const angle = (-Math.atan2(cut.normal.y, cut.normal.x) * 180) / Math.PI;
    const turn = `rotate(${angle}) translate(${-cut.centre.x} ${-cut.centre.y})`;
    const low = STRIP_M / 2;
    let ticks = '';
    for (let d = -Math.floor(half); d <= half; d++)
      ticks +=
        `<path class="cut" d="M${d} ${low - (d % 5 ? 0.4 : 0.8)}V${low}"/>` +
        (d % 5
          ? ''
          : `<g transform="translate(${d} ${low - 0.9}) scale(${1 / STRIP_PX})"><text text-anchor="middle">${d}</text></g>`);
    const row = (name: string, content: string) =>
      `<div class="panel"><svg width="${2 * half * STRIP_PX}" height="${STRIP_M * STRIP_PX}" viewBox="${-half} ${-low} ${2 * half} ${STRIP_M}"><g transform="${turn}">${picture}${content}</g>${ticks}</svg><div class="name">${letter(i)} ${name}</div></div>`;
    return (
      row('aerial', '') +
      Object.entries(drawings)
        .map(([name, drawing]) => row(name, shapes(drawing)))
        .join('') +
      `<div class="caption">${letter(i)}: ${cut.road} at ${cut.atM} m, metres right of travel</div>`
    );
  });
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}.panel{margin-bottom:2px}</style></head><body><div id="panels">${rows.join('')}<div class="caption">${place.id} | ${credit(place)}</div></div></body></html>`;
}

async function withTab(run: (tab: import('@playwright/test').Page, work: string) => Promise<void>) {
  const work = mkdtempSync(join(tmpdir(), 'cityflows-aerial-'));
  const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] });
  try {
    const tab = await browser.newPage({ viewport: { width: 1900, height: 1000 } });
    await tab.route(/^https?:\/\//, (route) => route.abort());
    await run(tab, work);
  } finally {
    await browser.close();
  }
}

async function render(dir: string, out: string, places: Place[]) {
  mkdirSync(out, { recursive: true });
  const [main, branch] = [readDump(dir, 'main'), readDump(dir, 'branch')];
  await withTab(async (tab, work) => {
    const shoot = async (html: string, file: string) => {
      writeFileSync(join(work, 'page.html'), html);
      await tab.goto(pathToFileURL(join(work, 'page.html')).href, { waitUntil: 'networkidle' });
      await tab.locator('#panels').screenshot({ path: join(out, file), type: 'jpeg', quality: 70 });
      console.info(file);
    };
    for (const place of places) {
      const drawings = { main: main[place.id]!, branch: branch[place.id]! };
      await shoot(placePage(dir, place, drawings), `${place.id}.jpg`);
      await shoot(stripsPage(dir, place, drawings), `${place.id}-stations.jpg`);
      for (const [i, cut] of drawings.main.sections.entries()) {
        const other = drawings.branch.sections[i]!;
        console.info(
          `${place.id} ${letter(i)} ${cut.road} @${cut.atM}: main ${[cut.own[0], cut.own.at(-1)].join(' to ')}, branch ${[other.own[0], other.own.at(-1)].join(' to ')}`,
        );
      }
    }
  });
}

/** The centrelines both drawings share whose road has its one lane line on them (two lanes), cut to
 * a place's box, at least `REG_MIN_M` long: the ground's painted line should lie there. */
export function sharedCentres(main: Drawing, branch: Drawing, box: Box) {
  const drawn = new Set(branch.laneEdges.map((line) => JSON.stringify(line.points)));
  const shared = main.laneEdges.filter((line) => drawn.has(JSON.stringify(line.points)));
  return main.centrelines.flatMap(({ points }) => {
    const lengths = cumulativeLengths(points);
    const inside: Vec2[] = [];
    for (let m = 0; m <= lengths.at(-1)!; m += 0.5) {
      const p = pointAtDistance(points, lengths, m);
      if (p.x > box.x0 + 3 && p.x < box.x1 - 3 && p.y > box.y0 + 3 && p.y < box.y1 - 3)
        inside.push(p);
      else if (inside.length) break;
    }
    if (inside.length * 0.5 < REG_MIN_M) return [];
    // A lane edge drawn on the centre for most of the stretch.
    const on = inside.filter((p) =>
      shared.some((line) => nearestOnPolyline(line.points, p).away < 0.15),
    );
    return on.length * 0.5 < REG_MIN_M || on.length < inside.length * 0.6 ? [] : [on];
  });
}
const REG_MIN_M = 25;

/** The offset (m) of the strongest bright ridge within `reach` of 0 in a grey profile. */
export function brightRidge(offsets: number[], profile: (number | null)[], reach = 1.5) {
  const at = (i: number) => profile[i] ?? NaN;
  const wide = Math.round(0.4 / (offsets[1]! - offsets[0]!));
  let best = { offset: NaN, contrast: -Infinity };
  for (const [i, offset] of offsets.entries()) {
    const contrast = at(i) - Math.max(at(i - wide), at(i + wide));
    if (Math.abs(offset) <= reach && contrast > best.contrast) best = { offset, contrast };
  }
  return best;
}
/** Grey levels a painted line must stand out by. */
const REG_CONTRAST = 4;

async function register(dir: string, places: Place[]) {
  const [main, branch] = [readDump(dir, 'main'), readDump(dir, 'branch')];
  const offsets = Array.from({ length: 81 }, (_, i) => Math.round((i - 40) * 5) / 100);
  const byCity = new Map<string, { normal: Vec2; offset: number; at: Vec2 }[]>();
  await withTab(async (tab, work) => {
    for (const place of places) {
      const { tiles } = readTiles(dir, place);
      writeFileSync(
        join(work, 'page.html'),
        `<!doctype html><html><body><svg id="imagery">${images(dir, tiles)}</svg><script>${profileScript(boxOf(place), 0.1)}</script></body></html>`,
      );
      await tab.goto(pathToFileURL(join(work, 'page.html')).href);
      for (const line of sharedCentres(main[place.id]!, branch[place.id]!, boxOf(place))) {
        const profile = await tab.evaluate(
          ([line, offsets]) =>
            (
              window as unknown as {
                profile: (l: Vec2[], o: number[]) => Promise<(number | null)[]>;
              }
            ).profile(line, offsets),
          [line, offsets] as const,
        );
        const { offset, contrast } = brightRidge(offsets, profile);
        const [a, b] = [line[0]!, line.at(-1)!];
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        const normal = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
        const label = `${place.id} (${a.x.toFixed(0)}, ${a.y.toFixed(0)}) to (${b.x.toFixed(0)}, ${b.y.toFixed(0)})`;
        // A two-way street's second road repeats the first.
        const again = byCity
          .get(place.city)
          ?.some((row) => Math.hypot(row.at.x - b.x, row.at.y - b.y) < 1);
        const used = contrast >= REG_CONTRAST && !again;
        console.info(
          `${label}: painted line ${offset.toFixed(2)} m right, contrast ${contrast.toFixed(1)}${used ? '' : ' (not used)'}`,
        );
        if (used)
          byCity.set(place.city, [...(byCity.get(place.city) ?? []), { normal, offset, at: a }]);
      }
    }
  });
  for (const [city, rows] of byCity) {
    if (rows.length < 3) {
      console.info(`${city}: ${rows.length} line(s), too few for a shift`);
      continue;
    }
    const { shift, residuals } = fitShift(rows);
    console.info(
      `${city}: shift of the imagery x ${shift.x.toFixed(2)}, y ${shift.y.toFixed(2)} m; residuals ${residuals.map((r) => r?.toFixed(2) ?? 'dropped').join(' ')}`,
    );
  }
}

/** The shift (m) that best fits offsets measured across lines of known direction, by least
 * squares, with each line's residual. The worst row is dropped (residual null) while it lies over
 * `OUTLIER_M` off and three rows remain: a lane painted elsewhere than drawn, not a shift. */
export function fitShift(rows: { normal: Vec2; offset: number }[]) {
  const kept = new Set(rows);
  for (;;) {
    let [a11, a12, a22, b1, b2] = [0, 0, 0, 0, 0];
    for (const { normal: n, offset } of kept) {
      a11 += n.x * n.x;
      a12 += n.x * n.y;
      a22 += n.y * n.y;
      b1 += n.x * offset;
      b2 += n.y * offset;
    }
    const det = a11 * a22 - a12 * a12;
    const shift = { x: (a22 * b1 - a12 * b2) / det, y: (a11 * b2 - a12 * b1) / det };
    const residual = ({ normal: n, offset }: { normal: Vec2; offset: number }) =>
      offset - n.x * shift.x - n.y * shift.y;
    const worst = [...kept].sort((a, b) => Math.abs(residual(b)) - Math.abs(residual(a)))[0]!;
    if (Math.abs(residual(worst)) <= OUTLIER_M || kept.size <= 3)
      return { shift, residuals: rows.map((row) => (kept.has(row) ? residual(row) : null)) };
    kept.delete(worst);
  }
}
const OUTLIER_M = 0.5;

const command = process.argv[1]?.replaceAll('\\', '/').endsWith('bench/aerial-places.ts')
  ? process.argv[2]
  : undefined;
if (command) {
  const args = process.argv.slice(3);
  const at = args.indexOf('--only');
  const only = at < 0 ? undefined : args[at + 1]!.split(',');
  const places = PLACES.filter((place) => !only || only.includes(place.id));
  if (command === 'dump') await dump(resolve(args[0]!), args[1]!);
  else if (command === 'fetch') await fetchCrops(resolve(args[0]!), places);
  else if (command === 'register') await register(resolve(args[0]!), places);
  else if (command === 'diff') diff(resolve(args[0]!));
  else if (command === 'render') await render(resolve(args[0]!), resolve(args[1]!), places);
  else
    throw new Error(
      'Usage: bench/aerial-places.ts dump | fetch | diff | register | render (see the file)',
    );
}
