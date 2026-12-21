import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { mercatorBox } from '../aerial-overlay';
import type { Vec2 } from '../../src/geo/vec2';
import { boxRing, readAreas, readProject, SOURCE } from './load';

// TASK-580: the LiDAR's trees over aerial imagery, area by area, for a check of their positions
// (the overlay's projection is TASK-216's `mercatorBox`). The imagery is The National Map's
// orthoimagery (USDA NAIP and USGS, public domain), fetched as an EPSG:3857 WMS crop of each
// area's box; it and the composites are third-party data of Ithaca and stay in lidar-data/aerial.
//   node --experimental-strip-types --import ./bench/register.ts bench/lidar/aerial.ts
// Draws each LiDAR crown as a circle of its `crownM` (yellow), OSM tree points (cyan) and the
// building outlines (white), on the image.

const SERVICE =
  'https://basemap.nationalmap.gov/arcgis/services/USGSImageryOnly/MapServer/WMSServer';
const ABOUT =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer?f=json';
const GROUND_M = 0.3;
const out = 'lidar-data/aerial';

const { city } = readProject('lidar-data/ithaca/ithaca-lidar.cityflows.json');
const origin = city.geo!.origin;

async function main() {
  mkdirSync(out, { recursive: true });
  // The service names its imagery USGS's and USDA's, US government works.
  const about = (await (await fetch(ABOUT)).json()) as { copyrightText?: string };
  if (!about.copyrightText?.includes('USGS'))
    throw new Error(`Imagery source changed: ${about.copyrightText}`);
  const features = city.context?.features ?? [];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const area of readAreas()) {
      const ring = boxRing(city, area.box);
      const xs = ring.map((p) => p.x),
        ys = ring.map((p) => p.y);
      const box = {
        x0: Math.min(...xs),
        y0: Math.min(...ys),
        x1: Math.max(...xs),
        y1: Math.max(...ys),
      };
      const width = Math.round((box.x1 - box.x0) / GROUND_M),
        height = Math.round((box.y1 - box.y0) / GROUND_M);
      const file = join(out, `${area.name}-naip.jpg`);
      if (!existsSync(file)) {
        const bbox = mercatorBox(box.x0, box.y0, box.x1, box.y1, origin).map((v) => v.toFixed(3));
        const url =
          `${SERVICE}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=0&STYLES=&CRS=EPSG:3857` +
          `&BBOX=${bbox.join(',')}&WIDTH=${width}&HEIGHT=${height}&FORMAT=image/jpeg`;
        const response = await fetch(url);
        const bytes = new Uint8Array(await response.arrayBuffer());
        // Untrusted bytes: only a JPEG is kept.
        if (!response.ok || bytes[0] !== 0xff || bytes[1] !== 0xd8)
          throw new Error(`${url}: ${response.status} ${response.headers.get('content-type')}`);
        writeFileSync(file, bytes);
      }
      const px = (p: Vec2) => [
        ((p.x - box.x0) / GROUND_M).toFixed(1),
        ((p.y - box.y0) / GROUND_M).toFixed(1),
      ];
      const inBox = (p: Vec2) => p.x >= box.x0 && p.x <= box.x1 && p.y >= box.y0 && p.y <= box.y1;
      const marks: string[] = [];
      let crowns = 0,
        osm = 0;
      for (const f of features) {
        if (f.kind === 'area' && f.class === 'building' && f.rings[0]!.some(inBox))
          marks.push(
            `<polygon points="${f.rings[0]!.map((p) => px(p).join(',')).join(' ')}" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width="2"/>`,
          );
        if (f.kind !== 'point' || f.class !== 'tree' || !inBox(f.pos)) continue;
        const [cx, cy] = px(f.pos);
        if (f.sources?.pos?.source === SOURCE) {
          crowns++;
          const r = ((f.crownM ?? 4) / 2 / GROUND_M).toFixed(1);
          marks.push(
            `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#ffd400" stroke-width="2.5"/><circle cx="${cx}" cy="${cy}" r="3" fill="#ffd400"/>`,
          );
        } else {
          osm++;
          marks.push(
            `<circle cx="${cx}" cy="${cy}" r="9" fill="none" stroke="#00e5ff" stroke-width="4"/>`,
          );
        }
      }
      const html = `<!doctype html><body style="margin:0"><div style="position:relative;width:${width}px;height:${height}px">
<img src="${pathToFileURL(resolve(file)).href}" style="position:absolute;inset:0">
<svg width="${width}" height="${height}" style="position:absolute;inset:0">${marks.join('')}</svg>
<div style="position:absolute;left:8px;bottom:8px;font:16px sans-serif;color:#fff;background:#0008;padding:4px 8px">
${area.name}: ${crowns} LiDAR crowns (yellow, crown diameter), ${osm} OSM trees (cyan), OSM buildings (white).
Imagery: USDA NAIP / USGS The National Map. LiDAR: USGS 3DEP 2020.</div></div></body>`;
      const htmlFile = join(out, `${area.name}.html`);
      writeFileSync(htmlFile, html);
      await page.setViewportSize({ width, height });
      await page.goto(pathToFileURL(resolve(htmlFile)).href);
      await page.screenshot({
        path: join(out, `${area.name}-trees.jpg`),
        type: 'jpeg',
        quality: 85,
      });
      console.info(`${area.name}: ${crowns} crowns, ${osm} OSM trees, ${width} x ${height} px`);
    }
  } finally {
    await browser.close();
  }
}

await main();
