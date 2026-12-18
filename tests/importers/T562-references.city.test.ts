import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { fingerprintXml, type Fingerprint } from '../../src/importers/reference/fingerprint';
import {
  TARGET_METRICS,
  targetKeyOf,
  targetRanges,
  UNRELIABLE_METRICS,
  type Targets,
} from '../../src/importers/reference/targets';

// TASK-562: the reference library (fixtures/reference): the manifest is whole, each file is the
// one fetched, and the stored fingerprints, quality notes and target ranges are what the current
// measures give.

const dir = 'fixtures/reference';
const read = (name: string) => JSON.parse(readFileSync(`${dir}/${name}`, 'utf8'));
interface Area {
  id: string;
  morphology: string;
  targets?: string;
  place: string;
  sizeM: number;
  bbox: [number, number, number, number];
  notes: string;
  quality: Fingerprint['quality'];
  fetch: { sha256: string; bytes: number; gzipBytes: number; osmBase: string; finished: string };
}
const manifest = read('manifest.json') as { attribution: string; areas: Area[] };
const fingerprints = read('fingerprints.json') as Record<string, Fingerprint>;
const targets = read('targets.json') as Record<string, Targets>;
const MORPHOLOGIES = [
  'medieval',
  'grid',
  'superblock',
  'haussmann',
  'uk-terrace',
  'uk-postwar',
  'sprawl',
  'gated',
  'japanese',
];

describe('T562 reference library', () => {
  it('has two or more areas of every morphology, each with its fetch, bbox and notes', () => {
    expect(manifest.attribution).toContain('OpenStreetMap contributors');
    expect(new Set(manifest.areas.map((a) => a.id)).size).toBe(manifest.areas.length);
    for (const m of MORPHOLOGIES)
      expect(manifest.areas.filter((a) => a.morphology === m).length).toBeGreaterThanOrEqual(2);
    const attribution = readFileSync(`${dir}/ATTRIBUTION.txt`, 'utf8');
    for (const a of manifest.areas) {
      expect(MORPHOLOGIES).toContain(a.morphology);
      const [w, s, e, n] = a.bbox;
      expect(w < e && s < n).toBe(true);
      // The bbox is the stated square, within 2 %.
      const height = (n - s) * 111_320;
      const width = (e - w) * 111_320 * Math.cos((((s + n) / 2) * Math.PI) / 180);
      expect(Math.abs(height / a.sizeM - 1)).toBeLessThan(0.02);
      expect(Math.abs(width / a.sizeM - 1)).toBeLessThan(0.02);
      expect(a.notes.length).toBeGreaterThan(20);
      expect(a.fetch.osmBase).toMatch(/^\d{4}-\d\d-\d\dT/);
      expect(attribution).toContain(a.id);
    }
    const total = manifest.areas.reduce((s, a) => s + a.fetch.gzipBytes, 0);
    expect(total).toBeLessThan(10_000_000);
  });

  it.each(manifest.areas.map((a) => [a.id, a] as const))(
    '%s: the file fetched, its fingerprint and quality as stored',
    (_, area) => {
      const file = `${dir}/${area.id}.osm.gz`;
      expect(existsSync(file)).toBe(true);
      const gz = readFileSync(file);
      expect(gz.length).toBe(area.fetch.gzipBytes);
      const raw = gunzipSync(gz);
      expect(raw.length).toBe(area.fetch.bytes);
      expect(createHash('sha256').update(raw).digest('hex')).toBe(area.fetch.sha256);
      const fp = fingerprintXml(raw.toString('utf8'), area.bbox);
      expect(fp).toEqual(fingerprints[area.id]);
      expect(fp.quality).toEqual(area.quality);
      expect(fp.quality.buildings).toBeGreaterThan(100);
    },
  );

  it('stores the target ranges of every morphology (and preset with its own) from its references', () => {
    // TASK-557: the superblock's microdistrict preset has Moscow's ranges, apart from Barcelona's;
    // TASK-568: the Kyoto machiya preset Nishijin's, the Leeds back-to-back preset Harehills'.
    const keys = [
      ...MORPHOLOGIES,
      'superblock/microdistrict',
      'japanese/kyoto-machiya',
      'uk-terrace/leeds-back-to-back',
    ];
    expect(Object.keys(targets).sort()).toEqual(keys.sort());
    for (const m of keys) {
      const refs = Object.fromEntries(
        manifest.areas.filter((a) => targetKeyOf(a) === m).map((a) => [a.id, fingerprints[a.id]!]),
      );
      expect(Object.keys(refs).length).toBeGreaterThan(0);
      // With the measures marked unreliable for the morphology (TASK-564).
      expect(targets[m]).toEqual(targetRanges(refs, UNRELIABLE_METRICS[m]));
      // Every measure has a target but storeys, which needs mapped levels or heights.
      const missing = TARGET_METRICS.filter((t) => !targets[m]![t.key]).map((t) => t.key);
      expect(missing.filter((k) => k !== 'building.storeys.p50')).toEqual([]);
    }
  });
});
