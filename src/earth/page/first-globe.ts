/** Where the globe stands on the first page: beside the headline and the search, or under them,
 * whichever leaves it larger, and never behind them. The map itself keeps its middle: its element is
 * moved aside, and comes back as the globe grows into the page. Pure numbers. */
import { FOV_DEG } from './footprint';

/** Between the text and the globe, whose names reach a little past its edge, px. */
const GAP = 32;
/** Between the globe and the edge of the page, px. */
const EDGE = 12;
/** The least it is drawn at, px. */
const LEAST = 60;
/** The text goes when the globe is this much larger: it would soon reach it. */
const GROWN = 1.05;

const RAD = Math.PI / 180;
/** The camera's distance from the ground, px. */
const awayPx = (heightPx: number) => heightPx / 2 / Math.tan((FOV_DEG / 2) * RAD);

/** The radius of the globe on the screen, px, seen from straight above. */
export function discPx({ zoom, lat }: { zoom: number; lat: number }, heightPx: number) {
  const radius = (512 * 2 ** zoom) / (2 * Math.PI) / Math.cos(lat * RAD);
  const away = awayPx(heightPx);
  return (away * radius) / Math.sqrt((away + radius) ** 2 - radius ** 2);
}

/** The zoom at which it has that radius. */
export function zoomFor(discRadiusPx: number, lat: number, heightPx: number) {
  const away = awayPx(heightPx);
  const sine = Math.sin(Math.atan(discRadiusPx / away));
  const radius = (sine * away) / (1 - sine);
  return Math.log2((radius * 2 * Math.PI * Math.cos(lat * RAD)) / 512);
}

interface Size {
  width: number;
  height: number;
}
/** The globe on the first page: its radius, and how far its middle is from the map's, px. */
export interface Globe {
  radius: number;
  x: number;
  y: number;
}

/** `text` is where the headline and the search end, `foot` the height of the credits, `most` the
 * radius the globe has where there is room. */
export function globeBeside(
  text: { right: number; bottom: number },
  { width, height }: Size,
  foot: number,
  most: number,
): Globe {
  const floor = height - foot - EDGE;
  const [left, top] = [text.right + GAP, text.bottom + GAP];
  const beside = Math.min(most, (width - EDGE - left) / 2, (floor - EDGE) / 2);
  const under = Math.min(most, width / 2 - EDGE, (floor - top) / 2);
  const radius = Math.max(LEAST, beside, under);
  // As near the middle of the page as it may.
  return beside >= under
    ? {
        radius,
        x: Math.max(0, left + radius - width / 2),
        y: Math.min(0, floor - radius - height / 2),
      }
    : {
        radius,
        x: 0,
        y: Math.max(top + radius, Math.min(height / 2, floor - radius)) - height / 2,
      };
}

/** How far the map's element is moved when the globe has this radius: less as it grows, and not at
 * all once it fills the map, whose edge would show. */
export function movedFor({ radius, x, y }: Globe, now: number, { width, height }: Size) {
  const left = (side: number) =>
    Math.max(0, Math.min(1, (side / 2 - now) / Math.max(1, side / 2 - radius)));
  return { x: x * left(width), y: y * left(height) };
}

/** Whether the globe has grown towards the text. */
export const hasGrown = ({ radius }: Globe, now: number) => now > radius * GROWN;
