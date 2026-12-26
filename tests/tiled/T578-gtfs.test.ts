import { describe, expect, test } from 'vitest';
import {
  categoryOf,
  csvFields,
  csvReader,
  gtfsSeconds,
  nameLikeness,
  servicesOn,
} from '../../src/importers/gtfs/gtfs';

// TASK-578: the GTFS reader the A2 trains are built from (gtfs.de's free feeds).
describe('T578 GTFS', () => {
  test('CSV fields keep quoted commas and doubled quotes, and a trailing empty field', () => {
    expect(csvFields('a,"Frankfurt (Main), Süd",3')).toEqual(['a', 'Frankfurt (Main), Süd', '3']);
    expect(csvFields('"say ""hi""",,x,')).toEqual(['say "hi"', '', 'x', '']);
    expect(csvFields('1,2\r')).toEqual(['1', '2']);
  });

  test('a file is read by its header, a byte order mark and blank lines ignored', () => {
    const rows: Record<string, string>[] = [];
    const read = csvReader((r) => rows.push(r));
    for (const line of ['﻿stop_id,stop_name', '', 'x1,Hauptwache', 'x2,"Römer, Paulskirche"'])
      read(line);
    expect(rows).toEqual([
      { stop_id: 'x1', stop_name: 'Hauptwache' },
      { stop_id: 'x2', stop_name: 'Römer, Paulskirche' },
    ]);
  });

  test('times run past midnight within the service day', () => {
    expect(gtfsSeconds('08:05:30')).toBe(8 * 3600 + 5 * 60 + 30);
    expect(gtfsSeconds('25:10:00')).toBe(25 * 3600 + 10 * 60);
    expect(() => gtfsSeconds('8.05')).toThrow();
  });

  test('a service runs by its weekdays and dates, with the exceptions on top', () => {
    const calendar = [
      // Weekdays from December to January.
      {
        service_id: 'wd',
        monday: '1',
        tuesday: '1',
        wednesday: '1',
        thursday: '1',
        friday: '1',
        saturday: '0',
        sunday: '0',
        start_date: '20261201',
        end_date: '20270131',
      },
      {
        service_id: 'su',
        monday: '0',
        tuesday: '0',
        wednesday: '0',
        thursday: '0',
        friday: '0',
        saturday: '0',
        sunday: '1',
        start_date: '20261201',
        end_date: '20270131',
      },
    ];
    const exceptions = [
      { service_id: 'wd', date: '20270106', exception_type: '2' },
      { service_id: 'extra', date: '20270119', exception_type: '1' },
    ];
    // 2027-01-19 is a Tuesday.
    expect([...servicesOn('20270119', calendar, exceptions)].sort()).toEqual(['extra', 'wd']);
    expect([...servicesOn('20270106', calendar, exceptions)]).toEqual([]);
    expect([...servicesOn('20270117', calendar, exceptions)]).toEqual(['su']);
    expect([...servicesOn('20270201', calendar, exceptions)]).toEqual([]);
  });

  test('categories and lines as the boards name them', () => {
    expect(categoryOf(2, 'ICE 11', 'DB Fernverkehr AG', 'fv')).toEqual({
      category: 'ICE',
      line: 'ICE 11',
    });
    expect(categoryOf(2, 'ECE 85', 'DB Fernverkehr AG', 'fv')?.category).toBe('EC');
    expect(categoryOf(2, '82', 'SNCF', 'fv')).toEqual({ category: 'ICE', line: 'TGV 82' });
    expect(categoryOf(2, 'RE 30', 'DB Regio', 'rv')).toEqual({ category: 'RE', line: 'RE30' });
    expect(categoryOf(2, 'RB58', 'HLB', 'rv')).toEqual({ category: 'RB', line: 'RB58' });
    expect(categoryOf(2, 'S8', 'DB Regio', 'rv')).toEqual({ category: 'S', line: 'S8' });
    expect(categoryOf(109, 'S 1', 'DB Regio', 'rv')).toEqual({ category: 'S', line: 'S1' });
    expect(categoryOf(1, 'U4', 'VGF', 'nv')).toEqual({ category: 'U', line: 'U4' });
    expect(categoryOf(0, 'U5', 'VGF', 'nv')).toEqual({ category: 'U', line: 'U5' });
    expect(categoryOf(0, '11', 'VGF', 'nv')).toEqual({ category: 'Tram', line: '11' });
    expect(categoryOf(3, '36', 'VGF', 'nv')).toBeNull();
  });

  test('station names compare without the words every Frankfurt stop shares', () => {
    expect(nameLikeness('Frankfurt(Main)Hbf', 'Frankfurt (Main) Hauptbahnhof')).toBe(1);
    expect(nameLikeness('Frankfurt(Main)Süd', 'Frankfurt (Main) Süd')).toBe(1);
    expect(nameLikeness('F Hauptwache', 'Hauptwache')).toBe(1);
    expect(nameLikeness('Frankfurt(Main)West', 'Frankfurt (Main) Süd')).toBe(0);
  });
});
