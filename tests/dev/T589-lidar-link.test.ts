import { describe, expect, it } from 'vitest';
import {
  classPoints,
  manifestPath,
  needsManifest,
  parseManifest,
  readLink,
  resolveLink,
  writeManifest,
} from '../../dev/lidar/link';

// TASK-589: `/?city=lidar&debug` reads its files from lidar-data/view.json, the link's own
// `&project=` and `&las=` over them, and frames `&area=`'s view.

const manifest = {
  project: 'lidar-data/serve/ithaca-lidar-587.cityflows.json',
  las: ['lidar-data/serve/artsquad.las', 'lidar-data/serve/bellesherman.las'],
  views: { bellesherman: { centre: { x: 1474, y: 331 }, zoom: 9, pitch: 55, bearing: 20 } },
};

describe('T589 LiDAR link', () => {
  it('reads the link: overrides, a survey list and the area', () => {
    expect(readLink('?city=lidar&debug')).toEqual({});
    expect(
      readLink('?city=lidar&debug&project=a/p.json&las=a/x.las,%20a/y.las,&area=downtown'),
    ).toEqual({ project: 'a/p.json', las: ['a/x.las', 'a/y.las'], area: 'downtown' });
    expect(readLink('?city=lidar&las=&project=')).toEqual({});
    expect(needsManifest({})).toBe(true);
    expect(needsManifest({ project: 'p', las: ['x'] })).toBe(false);
    expect(needsManifest({ project: 'p', las: ['x'], area: 'downtown' })).toBe(true);
  });

  it('opens the manifest’s files, the link’s over them, and the asked view', () => {
    const parsed = parseManifest(JSON.stringify(manifest));
    expect(resolveLink({}, parsed)).toEqual({
      project: manifest.project,
      las: manifest.las,
      camera: undefined,
    });
    expect(resolveLink({ las: ['b.las'], area: 'bellesherman' }, parsed)).toEqual({
      project: manifest.project,
      las: ['b.las'],
      camera: manifest.views.bellesherman,
    });
    // Both files in the link: no manifest needed.
    expect(resolveLink({ project: 'p.json', las: ['x.las'] }, null)).toEqual({
      project: 'p.json',
      las: ['x.las'],
      camera: undefined,
    });
    // Views are optional.
    expect(parseManifest(JSON.stringify({ ...manifest, views: undefined })).views).toEqual({});
  });

  it('names what is missing or malformed', () => {
    const absent = () => resolveLink({}, null);
    expect(absent).toThrow(`No ${manifestPath} on the dev server`);
    expect(absent).toThrow(writeManifest);
    expect(() => resolveLink({ project: 'p.json' }, null)).toThrow(manifestPath);
    expect(() => resolveLink({ area: 'ithaca' }, parseManifest(JSON.stringify(manifest)))).toThrow(
      `No view "ithaca" in ${manifestPath}: bellesherman`,
    );
    expect(() => parseManifest('<!doctype html>')).toThrow(`${manifestPath} is not JSON`);
    expect(() => parseManifest(JSON.stringify({ ...manifest, project: '' }))).toThrow(
      '"project" must name the project file',
    );
    expect(() => parseManifest(JSON.stringify({ ...manifest, las: 'a.las' }))).toThrow(
      '"las" must list the survey files',
    );
    expect(() =>
      parseManifest(
        JSON.stringify({ ...manifest, views: { downtown: { centre: { x: 1 }, zoom: 9 } } }),
      ),
    ).toThrow('view "downtown" needs centre {x, y}, zoom > 0, pitch and bearing');
  });

  it('TASK-591: takes the surveys’ class sidecars the manifest names, not for the link’s own', () => {
    const classes = [
      'lidar-data/classes/artsquad.classes.json',
      'lidar-data/classes/bellesherman.classes.json',
    ];
    const parsed = parseManifest(JSON.stringify({ ...manifest, classes }));
    expect(resolveLink({}, parsed).classes).toEqual(classes);
    expect(classPoints(classes[0]!)).toBe('lidar-data/classes/artsquad.classes.bin');
    expect(resolveLink({ las: ['b.las'] }, parsed).classes).toBeUndefined();
    expect(resolveLink({}, parseManifest(JSON.stringify(manifest))).classes).toBeUndefined();
    for (const wrong of [classes.slice(1), ['a.classes.bin', 'b.classes.bin'], 'a.classes.json'])
      expect(() => parseManifest(JSON.stringify({ ...manifest, classes: wrong }))).toThrow(
        '"classes" must list a .classes.json for each survey of "las", in its order',
      );
  });
});
