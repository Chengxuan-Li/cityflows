import { lineBadge } from '../render/line-badges';
import { liveries, type RailBrand } from '../render/rail-brands';
import type { DepartureDisplay, PlatformFurniture } from '../render/station-furniture';
import { hex } from './station-parts';

type C = CanvasRenderingContext2D;
export function rect(g: C, color: string, x: number, y: number, w: number, h: number) {
  g.fillStyle = color;
  g.fillRect(x, y, w, h);
}
export function text(
  g: C,
  label: string,
  x: number,
  y: number,
  max: number,
  size: number,
  color = '#fff',
  align: CanvasTextAlign = 'center',
  bold = true,
) {
  g.fillStyle = color;
  g.font = (bold ? 'bold ' : '') + size + 'px Arimo';
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillText(label, x, y, max);
}
export function disc(g: C, x: number, y: number, r: number, color: string) {
  g.fillStyle = color;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}
export function symbol(g: C, id: string, x: number, y: number, size: number) {
  g.save();
  g.translate(x, y);
  g.scale(size / 100, size / 100);
  if (id === 'DB') {
    g.fillStyle = '#fff';
    g.beginPath();
    g.roundRect(-70, -49, 140, 98, 12);
    g.fill();
    g.strokeStyle = '#ec0016';
    g.lineWidth = 8;
    g.beginPath();
    g.roundRect(-62, -40, 124, 80, 8);
    g.stroke();
    text(g, 'DB', 0, 4, 106, 79, '#ec0016');
  } else if (id === 'S' || id === 'H') {
    disc(g, 0, 0, 49, id === 'S' ? '#008c4b' : '#13864b');
    if (id === 'H') disc(g, 0, 0, 41, '#ffe228');
    text(g, id, 0, 4, 63, id === 'S' ? 96 : 75, id === 'S' ? '#fff' : '#13864b');
  } else if (id === 'U') {
    rect(g, '#1360ac', -50, -50, 100, 100);
    text(g, 'U', 0, 5, 88, 105);
  } else if (id === 'exit') {
    g.strokeStyle = '#fff';
    g.lineWidth = 7;
    g.beginPath();
    g.moveTo(-40, 0);
    g.lineTo(34, 0);
    g.moveTo(5, -30);
    g.lineTo(36, 0);
    g.lineTo(5, 30);
    g.stroke();
  } else if (id === 'stairs') {
    for (let i = 0; i < 5; i++) rect(g, '#fff', -43 + i * 17, 26 - i * 15, 18, 12 + i * 15);
  } else {
    g.fillStyle = '#fff';
    g.beginPath();
    g.roundRect(-32, -42, 64, 70, 12);
    g.fill();
    rect(g, '#203653', -24, -31, 48, 26);
    for (const s of [-1, 1]) {
      disc(g, s * 18, 14, 5, '#203653');
      g.save();
      g.translate(20 * s, 36);
      g.rotate(-s * 0.62);
      rect(g, '#fff', -4, -12, 8, 24);
      g.restore();
    }
  }
  g.restore();
}

export function nameBoard(g: C, brand: RailBrand, name: string) {
  rect(g, hex(liveries[brand].plate), 0, 0, 1024, 176);
  if (brand === 'vgf') {
    rect(g, '#fff', 0, 0, 1024, 151);
    rect(g, '#68bfbe', 0, 151, 1024, 8);
    text(g, name, 40, 80, 797, 100, '#103d46', 'left');
    text(g, 'VGF', 930, 80, 129, 59, '#007b7d');
  } else {
    if (brand === 'generic') {
      g.strokeStyle = '#d9efee';
      g.lineWidth = 5;
      g.strokeRect(8, 8, 1008, 160);
    }
    text(g, name, 512, 93, 954, 111);
  }
}
export function wayfinding(g: C, brand: RailBrand, p: PlatformFurniture) {
  rect(g, hex(liveries[brand].plate), 0, 0, 896, 144);
  symbol(g, 'exit', 70, 72, 110);
  symbol(g, 'stairs', 197, 72, 90);
  text(g, brand === 'generic' ? 'Exit' : 'Ausgang', 410, 75, 300, 79);
  rect(g, '#dae5ff', 585, 18, 3, 108);
  symbol(g, brand === 'generic' ? 'train' : p.metro ? 'U' : p.sbahn ? 'S' : 'train', 665, 72, 97);
  text(g, p.ref?.replaceAll(';', ' / ') ?? 'i', 800, 75, 148, 65);
}
const compass: Record<string, string> = {
  N: 'Norden',
  NE: 'Nordosten',
  E: 'Osten',
  SE: 'Südosten',
  S: 'Süden',
  SW: 'Südwesten',
  W: 'Westen',
  NW: 'Nordwesten',
};
const clock = (t: number) =>
  [Math.floor(t / 3600) % 24, Math.floor(t / 60) % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
export function screen(g: C, p: PlatformFurniture, data: DepartureDisplay) {
  const brand = p.brand ?? 'generic',
    v = brand === 'vgf',
    en = brand === 'generic';
  const ref = p.ref?.replaceAll(';', ' / ');
  const base = v ? '#101a1a' : en ? '#213d41' : '#0b2060',
    ink = v ? '#ffbc42' : '#fff';
  rect(g, base, 0, 0, 1024, 384);
  if (en && !ref) {
    text(g, data.header, 34, 47, 940, 49, '#b8e4da', 'left');
    data.rows.forEach((row, i) => {
      rect(g, '#486468', 27, 88 + i * 96, 970, 2);
      text(g, row.replace(/ +/g, '    '), 34, 136 + i * 96, 953, 57, '#fff', 'left');
    });
    return;
  }
  rect(g, v ? '#185c60' : en ? '#426561' : '#173885', 0, 0, 1024, 63);
  text(
    g,
    en ? 'Departures' : v ? 'Abfahrt' : 'Abfahrt   Departure',
    27,
    34,
    572,
    34,
    '#fff',
    'left',
  );
  text(g, ref ? (en ? 'Platform ' : 'Gleis ') + ref : p.name, 996, 34, 365, 40, '#fff', 'right');
  if (!data.services?.length) {
    // Old tiles retain the original fixed-width direction and countdown rows.
    for (const [i, row] of data.rows.entries()) {
      const y = 118 + i * 102;
      if (i) rect(g, v ? '#55411d' : '#6d88bb', 20, y - 50, 984, 2);
      const match = /^(S-Bahn|Tram|Train)\s+([NEWS]+)\s+(.+)$/.exec(row);
      if (!match) {
        text(g, row, 28, y, 962, 52, ink, 'left');
        continue;
      }
      const line = match[1] === 'S-Bahn' ? 'S' : match[1]!;
      rect(g, line === 'S' ? '#12834a' : '#2355a1', 28, y - 33, 145, 66);
      text(g, line, 100, y, 127, 51);
      text(g, 'Richtung ' + compass[match[2]!]!, 202, y, 525, 51, ink, 'left');
      text(g, match[3]!.replace('now', 'jetzt'), 994, y, 245, 45, ink, 'right');
    }
    return;
  }
  data.services.forEach((r, i) => {
    const big = i === 0,
      y = big ? 128 : 162 + i * 85;
    const line = p.metro && r.line === 'S' ? 'U' : r.line;
    const badge = lineBadge(
      /^S/.test(line) ? 'sbahn' : /^U/.test(line) ? 'metro' : /^T/.test(line) ? 'tram' : 'train',
      line,
      { region: 'rhein-main' },
    );
    const size = big ? 62 : 46;
    if (!big) rect(g, v ? '#55411d' : '#6d88bb', 20, y - 43, 984, 2);
    text(g, clock(r.timeS), 25, y, 154, size, ink, 'left');
    rect(g, badge.background, 197, y - size / 2 - 3, 132, size + 6);
    text(g, line, 263, y + 2, 119, size * 0.86, badge.color);
    const dir = compass[r.destination];
    text(
      g,
      dir ? (en ? 'Towards ' + r.destination : 'Richtung ' + dir) : r.destination,
      355,
      y,
      r.note ? 518 : 640,
      size,
      ink,
      'left',
    );
    if (big) text(g, r.via || p.name, 357, 184, 620, 31, v ? ink : '#cadbff', 'left', false);
    if (r.note) {
      const label = en
        ? r.note
        : r.note === 'now'
          ? 'jetzt'
          : r.note === 'planned'
            ? 'Plan'
            : r.note;
      rect(g, '#fff', 892, y - 24, 109, 48);
      text(g, label, 946, y + 2, 98, 37, base);
    }
  });
}
