import type { RailTrack } from '../schema/rail';
import { style } from './style';

// Sizes that both views read, apart from the modules that draw with pixi, so that what needs only
// the numbers (the preview's build worker, src/earth/) does not load it.

/** A track bed's width, metres. */
export const bedWidthM = (t: {
  kind: RailTrack['kind'];
  service?: string;
  form?: RailTrack['form'];
}) =>
  t.kind === 'tram'
    ? t.form === 'embedded' || !t.form
      ? 2.2
      : style.tram.bedWidthM
    : t.service
      ? 2.1
      : 2.7;

/** A track's bridge deck reaches this far beyond its bed, metres. */
export const trackDeckM = 1;

/** A guideway deck's width when OSM maps none (the Frankfurt Airport SkyLine's, about 3.8 m). */
export const monorailDeckM = 3.8;

/** TASK-262: a footbridge's parts, in metres. */
export const footbridgeSize = {
  /** Deck depth under the paving, with a fascia on each open side. */
  deckM: 0.5,
  /** Handrail height above the paving. */
  railM: 1.0,
  postSpacingM: 1.5,
  /** At most this far between piers along a deck. */
  pierSpacingM: 15,
  /** A pier moves at most this far along its deck to clear a carriageway or a track. */
  pierSlideM: 7,
  /** Piers closer than this to one already placed are dropped (parallel decks share one). */
  pierMergeM: 5,
  /** Clear distance from a track's centre line to a pier's centre. */
  trackClearM: 2.2,
  /** A canopy's clear height above the deck. */
  canopyM: 3,
  /** A roof is a deck's canopy when most of it lies within this of the deck's centre line. */
  canopyReachM: 4,
  canopyPostSpacingM: 5,
  /** TASK-275: a covered way's own canopy (no roof mapped over it): its slab depth. */
  lightCanopyDepthM: 0.12,
  /** TASK-275: a bridge track's deck reaches this far from its centre line (half a bed, the
   * deck's 1 m beyond it, and a margin). */
  trackOverM: 3.5,
  /** TASK-519: a bank path's retaining edge stands this far above the ground, a kerb's height. */
  copingM: 0.1,
};
