import { describe, expect, it } from 'vitest';
import { decodeRules, encodeRules, plain, validateRules } from '../../src/earth/rules';
import { packTerms } from '../../src/earth/rules/credit';
import digests from '../../src/earth/rules/pack-digests.json';
import { isRegional } from '../../src/earth/rules/origin';
import packs from '../../src/earth/rules/packs.json';
import { middles, nations, regions } from '../../src/earth/rules/places';
import { rulesFor } from '../../src/earth/rules/regional';

const named = (...place: Parameters<typeof rulesFor>) => rulesFor(...place).name;

describe('rulesFor', () => {
  it('takes the region, else the country, else plain', () => {
    expect(named('DE', 'DE-BW')).toBe('Baden-Württemberg, Germany');
    expect(named('FR', 'FR-BRE')).toBe('Brittany (Bretagne)');
    expect(named('FR', 'FR-XX')).toBe('France');
    expect(named('MA')).toBe('Morocco');
    expect(named('hk')).toBe('South coast, Hong Kong and Macao, China');
    for (const nowhere of ['AQ', '', undefined, 'constructor'])
      expect(rulesFor(nowhere)).toBe(plain);
  });

  it('finds the region by its name, then by the point, then takes the usual one', () => {
    const cadiz = { lon: -6.29, lat: 36.53 };
    expect(named('ES', undefined, 'Andalucía')).toBe(named('ES'));
    expect(named('ES', undefined, 'Andalusia')).toContain('Andalusia');
    expect(named('ES', undefined, 'Andalucía', cadiz)).toContain('Andalusia');
    expect(named('ES', undefined, undefined, cadiz)).toContain('Andalusia');
    expect(named('US', 'US-CA')).toBe('California, United States');
    expect(named('US', undefined, 'State of New York')).toContain('Mid-Atlantic');
    expect(named('US', undefined, undefined, { lon: -157.9, lat: 21.3 })).toContain('Hawaii');
    // England's subdivision says nothing of its regions: the point does.
    expect(named('GB', 'GB-ENG', 'England', { lon: -0.13, lat: 51.51 })).toBe('London');
    expect(named('GB', 'GB-ENG', 'England', { lon: -2.24, lat: 53.48 })).toBe('Northern England');
    // Another country's code is not taken.
    expect(named('MA', 'DE-BW')).toBe('Morocco');
  });

  it('has a place for every pack and a pack for every place', () => {
    const words = nations.trim().split(/\s+/);
    const placed = [
      ...words.filter((_, i) => i % 2 === 0).map((id) => `${id}-country`),
      ...regions
        .trim()
        .split(/;\s*/)
        .map((entry) => entry.split(' ')[0]!),
      ...middles
        .trim()
        .split('\n')
        .map((entry) => entry.split(' ')[0]!),
    ];
    const known = new Set(placed);
    expect(known.size).toBe(placed.length);
    // The one that follows the arid zone, across states, is reached by no code.
    expect(Object.keys(packs).filter((id) => !known.has(id))).toEqual(['aus-arid-interior']);
    expect(placed.filter((id) => !(id in packs)).sort()).toEqual([]);
  });
});

it('every pack is a valid set of rules, credited, and goes through an address', () => {
  expect(Object.keys(digests).length).toBe(Object.keys(packs).length);
  for (const [name, text] of Object.values(packs) as [string, string][]) {
    // As a set's own link is written.
    const rules = decodeRules(`p~${text}~${encodeURIComponent(name)}`)!;
    expect(rules, name).toMatchObject({ name });
    expect(isRegional(rules), name).toBe(true);
    expect(rules, name).toMatchObject(packTerms);
    expect(validateRules(rules).ok, name).toBe(true);
    expect(decodeRules(encodeRules(rules)), name).toEqual(rules);
    expect(Object.values(rules.roofShapes).length, name).toBeGreaterThan(0);
  }
});
