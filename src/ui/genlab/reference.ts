import fingerprintsJson from '../../../fixtures/reference/fingerprints.json';
import manifest from '../../../fixtures/reference/manifest.json';
import targetsJson from '../../../fixtures/reference/targets.json';
import type { MorphologyId } from '../../citygen/morphology/types';
import type { Bbox, Fingerprint } from '../../importers/reference/fingerprint';
import { townTargetKey, type Targets } from '../../importers/reference/targets';

// TASK-564: the Generation lab's reference areas (TASK-562, fixtures/reference): real OSM of each
// morphology, opened by the app's importer in the lab's own view, their fingerprints and the
// morphology's target ranges.

export const REFERENCE_ATTRIBUTION = manifest.attribution;

export interface ReferenceArea {
  id: string;
  morphology: string;
  place: string;
  sizeM: number;
  bbox: Bbox;
  notes: string;
}

export const referenceAreas: ReferenceArea[] = manifest.areas.map((a) => ({
  id: a.id,
  morphology: a.morphology,
  place: a.place,
  sizeM: a.sizeM,
  bbox: a.bbox as Bbox,
  notes: a.notes,
}));

export const referencesOf = (morphology: MorphologyId) =>
  referenceAreas.filter((a) => a.morphology === morphology);

const targets = targetsJson as unknown as Record<string, Targets>;

/** The target key of a town of this morphology and preset (TASK-575: the gate's rule). */
export const labTargetKey = (morphology: MorphologyId, preset: string | null) =>
  townTargetKey(morphology, preset, (key) => key in targets);

/** The target ranges a town of this morphology and preset is checked against. */
export const targetsOf = (morphology: MorphologyId, preset: string | null = null): Targets | null =>
  targets[labTargetKey(morphology, preset)] ?? null;

export const referenceFingerprint = (id: string): Fingerprint | null =>
  (fingerprintsJson as unknown as Record<string, Fingerprint>)[id] ?? null;

/** The place's first part: "Altstadt, Regensburg, Bavaria, Germany" → "Altstadt, Regensburg". */
export const shortPlace = (a: ReferenceArea) => a.place.split(', ').slice(0, 2).join(', ');

// The gzipped extracts as assets of their own, fetched only when one is opened.
const extracts = import.meta.glob('../../../fixtures/reference/*.osm.gz', {
  query: '?url',
  import: 'default',
}) as Record<string, () => Promise<string>>;

/** A reference area's OSM XML. */
export async function referenceXml(id: string): Promise<string> {
  const url = extracts[`../../../fixtures/reference/${id}.osm.gz`];
  if (!url) throw new Error(`No reference area ${id}.`);
  const response = await fetch(await url());
  if (!response.ok) throw new Error(`The reference area ${id} did not load (${response.status}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // A server may have unpacked it already (Content-Encoding); gzip starts 1f 8b.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}
