/**
 * TASK-711: a transit line's badge, a rounded box with its name in the line's colour ([S8],
 * [RB61], [T17], [U4]), as the operators' maps and departure boards show it.
 *
 * Its colour is the line's own where the data has one (a feed's `route_color`, or a plan line's
 * colour other than the operations plan's default for its mode); else, for the Rhine-Main area,
 * the colour its operator publishes (`rheinMain`); else the conventional colour of its product in
 * Germany (S-Bahn green, U-Bahn blue, a tram red, DB's red for its long-distance trains and grey for
 * the regional ones). The sources are in docs/decisions/2026-12-27-vehicle-labels.md (D7).
 */

export type BadgeKind = 'train' | 'sbahn' | 'metro' | 'tram';

export interface LineBadge {
  text: string;
  /** Its fill, its text's colour and its outline's (CSS colours). */
  background: string;
  color: string;
  border: string;
}

/** The operations plan's default colours by mode (`transit/rail-operations.ts`): a line drawn in
 * one of these has no colour of its own. */
const planDefaults = new Set(['#bc4647', '#607e99', '#438b99']);

/** A colour of the Rhine-Main lines: its fill, and its text and outline where not the usual. */
type Published = string | { fill: string; text?: string; border?: string };

/** The lines of the Rhine-Main area by their names in the feeds (`ix.meta.lines`). */
const rheinMain: Record<string, Published> = {
  // S-Bahn Rhein-Main (RMV), en.wikipedia Module:Adjacent stations/Rhine-Main S-Bahn.
  S1: '#0480b7',
  S2: '#ff0000',
  S3: '#019377',
  S4: '#ffcc00',
  S5: '#7f3107',
  S6: '#f47922',
  S7: '#01220e',
  S8: '#7fc31c',
  S9: '#81017e',
  // U-Bahn Frankfurt (VGF), en.wikipedia Module:Adjacent stations/Frankfurt U-Bahn.
  U1: '#943439',
  U2: '#5aaa52',
  U3: '#635da5',
  U4: '#d669a5',
  U5: '#4a794a',
  U6: '#5286c6',
  U7: '#d69a39',
  U8: '#c77eb6',
  U9: '#ffdd00',
  // Straßenbahn Frankfurt (VGF), de.wikipedia Vorlage:BHF-Parameter/Linientyp:Straßenbahn
  // Frankfurt am Main; 19 and 20 are white with a coloured number and outline.
  T11: '#fbbc09',
  T12: '#c73a17',
  T14: '#f1471d',
  T15: '#fbbc09',
  T16: '#f47216',
  T17: '#f1471d',
  T18: '#f89c0e',
  T19: { fill: '#ffffff', text: '#f1471d', border: '#f1471d' },
  T20: { fill: '#ffffff', text: '#f89c0e', border: '#f89c0e' },
  T21: '#fbbc09',
  // RMV's regional lines, de.wikipedia Vorlage:ÖPNV RMV Linie.
  ...lines('RB', {
    '#91268f': [5, 37, 41, 42, 58, 90],
    '#e4a024': [10, 15, 48, 52, 67, 68, 86, 87],
    '#007dc5': [11, 16, 21, 26, 34, 45, 49, 56, 61, 66, 75, 94, 96],
    '#945b37': [12, 33, 46, 97],
    '#ec1d24': [22, 51, 81, 82],
    '#01c1f2': [23, 31],
    '#c67db4': [29, 47, 53],
  }),
  ...lines('RE', {
    '#e4a024': [2, 3, 19, 60, 85, 98, 99],
    '#91268f': [4, 5, 14, 54, 55, 59],
    '#01c1f2': [13],
    '#ec1d24': [20, 30, 40, 50, 70, 80],
    '#007dc5': [24, 25],
    '#945b37': [97],
  }),
};

function lines(product: string, byColour: Record<string, number[]>) {
  const out: Record<string, string> = {};
  for (const [colour, numbers] of Object.entries(byColour))
    for (const n of numbers) out[`${product}${n}`] = colour;
  return out;
}

/** DB's corporate red, for its long-distance trains (ICE, IC, EC). */
const dbRed = '#ec0016';
/** DB's grey, for the regional trains (RE, RB) where no colour is published. */
const dbGrey = '#646973';
/** The S-Bahn's green, the U-Bahn's blue (de.wikipedia Vorlage:Bahnlinie), a tram's red. */
const conventional: Record<BadgeKind, string> = {
  sbahn: '#358f3e',
  metro: '#00519e',
  tram: '#c73a17',
  train: dbGrey,
};
const longDistance = /^(ICE|ICD|IC|EC|ECE|EN|NJ|RJX?|TGV|D)\b/;
const flixtrain = /^FLX/;

/** sRGB relative luminance of `#rrggbb` (WCAG 2). */
export function luminance(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

const white = '#ffffff';
const ink = '#111111';
/** A badge's text colour on `fill`: white, as the German operators letter their badges, where it
 * reads at 3:1 or better (bold text at the badge's size), else near-black (a yellow or light
 * green badge). */
export const readableOn = (fill: string) => (contrast(white, fill) >= 3 ? white : ink);

/** A CSS hex colour as `#rrggbb` (from `rgb`, `#rgb` or `#rrggbb`), or null. */
export function hexColour(value: string | null | undefined) {
  const v = value?.trim().replace(/^#/, '').toLowerCase();
  if (!v) return null;
  if (/^[0-9a-f]{6}$/.test(v)) return `#${v}`;
  if (/^[0-9a-f]{3}$/.test(v)) return `#${[...v].map((c) => c + c).join('')}`;
  return null;
}

/** The text of a line's badge: its name as the operator writes it; a tram's bare number with a
 * T ("T17"); the operations plan's generated names ("Tram 7", "Train 2") as a letter and number
 * ("T7", "S2" for an S-Bahn, "M2" for a metro, "R2" for any other train); none: the kind. */
export function badgeText(kind: BadgeKind, line: string | null) {
  const name = line?.trim().replace(/\s+/g, ' ');
  const letter = { tram: 'T', sbahn: 'S', metro: 'M', train: 'R' }[kind];
  if (!name) return { tram: 'Tram', sbahn: 'S', metro: 'Metro', train: 'Train' }[kind];
  const generated = name.match(/^(?:Train|Tram|S-Bahn|Metro|Line) (\w{1,4})$/);
  if (generated) return `${letter}${generated[1]}`;
  if (/^\d{1,3}[A-Z]?$/.test(name)) return kind === 'tram' ? `T${name}` : name;
  return name;
}

/** A line's badge. `colour` (and `textColour`) are the data's, where it has them; `region`
 * names published colours to use where the data has none. */
export function lineBadge(
  kind: BadgeKind,
  line: string | null,
  options: {
    colour?: string | null;
    textColour?: string | null;
    region?: 'rhein-main' | null;
  } = {},
): LineBadge {
  const text = badgeText(kind, line);
  const own = hexColour(options.colour);
  let fill: string;
  let textColour: string | null = hexColour(options.textColour);
  let border: string | null = null;
  if (own && !planDefaults.has(own)) fill = own;
  else {
    const published =
      options.region === 'rhein-main' ? rheinMain[text.replace(/\s+/g, '')] : undefined;
    if (published) {
      const p = typeof published === 'string' ? { fill: published } : published;
      fill = p.fill;
      textColour = p.text ?? null;
      border = p.border ?? null;
    } else {
      textColour = null;
      fill =
        kind === 'train' && longDistance.test(text)
          ? dbRed
          : kind === 'train' && flixtrain.test(text)
            ? '#73d700'
            : conventional[kind];
    }
  }
  const color = textColour && contrast(textColour, fill) >= 3 ? textColour : readableOn(fill);
  // A light badge keeps an outline in its text's colour on the light chip.
  border ??= luminance(fill) > 0.75 ? color : fill;
  return { text, background: fill, color, border };
}
