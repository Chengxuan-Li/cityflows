// Prototype (not for main): the far view. MapLibre's globe over the same published tiles, to
// choose a place and to draw the region. Far out it takes the 3D view's place (handover.ts).
import {
  Map,
  addProtocol,
  setWorkerUrl,
  type GeoJSONSource,
  type LayerSpecification,
  type StyleSpecification,
  type VectorTileSource,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Protocol } from 'pmtiles';
import { goneStatus, themes } from './fetcher';
import { FOV_DEG, mapOfPose, poseOfMap, type GeoPose, type Side } from './handover';

setWorkerUrl(mapWorkerUrl);
const protocol = new Protocol();
addProtocol('pmtiles', protocol.tile);
const urlOf = (release: string, theme: string) =>
  `pmtiles://https://tiles.overturemaps.org/${release}/${theme}.pmtiles`;

/** Whom the data is from, as `dev/globe.html` has it in its footer. The page draws Overture's land cover,
 * which is made from ESA WorldCover of 2020. */
const attribution =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>' +
  ' · © <a href="https://docs.overturemaps.org/attribution" target="_blank" rel="noopener">Overture Maps Foundation</a>' +
  ' · <a href="https://esa-worldcover.org" target="_blank" rel="noopener">© ESA WorldCover project 2020</a>' +
  ' / Contains modified Copernicus Sentinel data (2020) processed by ESA WorldCover consortium' +
  ' (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>)';

function styleOf(release: string): StyleSpecification {
  const source = (theme: string) => ({
    type: 'vector' as const,
    url: urlOf(release, theme),
    attribution,
  });
  const road = (id: string, classes: string[], minzoom: number, colour: string, base: number) =>
    ({
      id,
      type: 'line' as const,
      source: 'transportation',
      'source-layer': 'segment',
      minzoom,
      filter: [
        'all',
        ['==', ['get', 'subtype'], 'road'],
        ['in', ['get', 'class'], ['literal', classes]],
      ],
      layout: { 'line-cap': 'round' as const, 'line-join': 'round' as const },
      paint: {
        'line-color': colour,
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], minzoom, base, 16, base * 14],
      },
    }) as unknown as LayerSpecification;
  return {
    version: 8,
    projection: { type: 'globe' },
    sky: { 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0] },
    sources: {
      base: source('base'),
      transportation: source('transportation'),
      buildings: source('buildings'),
      terrain: {
        type: 'raster-dem',
        tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'],
        encoding: 'terrarium',
        tileSize: 512,
        maxzoom: 12,
        attribution:
          'terrain © <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a>',
      },
      region: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    },
    layers: [
      { id: 'sea', type: 'background', paint: { 'background-color': '#a8cde3' } },
      {
        id: 'land',
        type: 'fill',
        source: 'base',
        'source-layer': 'land',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'fill-color': [
            'match',
            ['get', 'subtype'],
            ['forest'],
            '#9fbb8c',
            ['shrub'],
            '#bfcd9d',
            ['grass'],
            '#cfdcab',
            ['sand', 'desert'],
            '#ecdfb8',
            ['rock'],
            '#cfcac1',
            ['glacier'],
            '#eef4f8',
            ['wetland'],
            '#bcd3c6',
            '#e7e3d8',
          ],
        },
      },
      {
        id: 'cover',
        type: 'fill',
        source: 'base',
        'source-layer': 'land_cover',
        paint: {
          'fill-color': [
            'match',
            ['get', 'subtype'],
            ['forest', 'mangrove'],
            '#a3bd90',
            ['shrub'],
            '#c5cfa3',
            ['grass', 'moss'],
            '#cfdcab',
            ['crop'],
            '#e5dfb6',
            ['barren'],
            '#d8cfbd',
            ['wetland'],
            '#bcd3c6',
            ['snow'],
            '#f4f6f8',
            '#e3ded6',
          ],
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 0, 1, 11, 1, 14, 0.75],
        },
      },
      {
        id: 'use',
        type: 'fill',
        source: 'base',
        'source-layer': 'land_use',
        minzoom: 9,
        filter: ['!=', ['get', 'subtype'], 'protected'],
        paint: {
          'fill-color': [
            'match',
            ['get', 'subtype'],
            ['park', 'recreation', 'golf', 'grass', 'cemetery'],
            '#c3daa4',
            ['agriculture', 'horticulture'],
            '#e8e1b9',
            ['residential', 'developed'],
            '#e4dfd6',
            '#e2ddd6',
          ],
          'fill-opacity': 0.8,
        },
      },
      {
        id: 'hills',
        type: 'hillshade',
        source: 'terrain',
        paint: {
          'hillshade-exaggeration': 0.35,
          'hillshade-shadow-color': '#5b6470',
          'hillshade-highlight-color': '#ffffff',
        },
      },
      {
        id: 'water',
        type: 'fill',
        source: 'base',
        'source-layer': 'water',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': '#a8cde3' },
      },
      {
        id: 'rivers',
        type: 'line',
        source: 'base',
        'source-layer': 'water',
        minzoom: 8,
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: {
          'line-color': '#a8cde3',
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.4, 14, 2.5],
        },
      },
      road(
        'paths',
        ['footway', 'path', 'steps', 'cycleway', 'track', 'pedestrian'],
        14,
        '#efe9db',
        0.4,
      ),
      road(
        'streets',
        ['residential', 'unclassified', 'living_street', 'service'],
        11,
        '#ffffff',
        0.25,
      ),
      road('roads', ['secondary', 'tertiary'], 8, '#ffffff', 0.5),
      road('main', ['motorway', 'trunk', 'primary'], 4, '#f3d9a4', 0.6),
      {
        id: 'rail',
        type: 'line',
        source: 'transportation',
        'source-layer': 'segment',
        minzoom: 9,
        filter: ['==', ['get', 'subtype'], 'rail'],
        paint: { 'line-color': '#9c9892', 'line-width': 0.8 },
      },
      {
        id: 'buildings',
        type: 'fill-extrusion',
        source: 'buildings',
        'source-layer': 'building',
        minzoom: 12,
        paint: {
          'fill-extrusion-color': '#d9d2c5',
          'fill-extrusion-height': [
            'coalesce',
            ['get', 'height'],
            ['*', 3, ['coalesce', ['get', 'num_floors'], 3]],
          ],
          'fill-extrusion-opacity': 0.9,
        },
      },
      {
        id: 'region',
        type: 'line',
        source: 'region',
        paint: { 'line-color': '#d2452f', 'line-width': 2.5, 'line-dasharray': [3, 2] },
      },
      {
        id: 'region-points',
        type: 'circle',
        source: 'region',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-radius': 4, 'circle-color': '#d2452f' },
      },
    ],
  };
}

export class Globe implements Side {
  readonly map: Map;
  drawing = false;
  private points: [number, number][] = [];
  private shown?: [number, number][];
  private looks = false;
  /** Nothing is loading or fading since the last `goTo`. */
  ready = false;

  constructor(
    readonly element: HTMLElement,
    private readonly release: string,
    private readonly events: {
      onRegion: (polygon: [number, number][]) => void;
      /** The server said of an archive that it is not there: whether that is so. */
      isGone: () => Promise<boolean>;
    },
  ) {
    this.map = new Map({
      container: element,
      style: styleOf(release),
      center: [7.6, 48.03],
      zoom: 2.2,
      maxZoom: 15.5,
      // As far as the 3D view tilts (0.47 of a half turn).
      maxPitch: 84.6,
      attributionControl: { compact: true },
    });
    this.map.setVerticalFieldOfView(FOV_DEG);
    this.map.on('idle', () => (this.ready = true));
    // With a listener the map says nothing of an error itself.
    this.map.on('error', ({ error }) => {
      console.error('globe map', error);
      if (goneStatus(error) && !this.looks) void this.lookAgain();
    });
    this.map.on('click', (event) => {
      if (!this.drawing) return;
      this.points.push([event.lngLat.lng, event.lngLat.lat]);
      this.paint();
    });
  }

  /** One answer that an archive is gone can be a stray. If it was, the archives are read anew: the map
   * does not ask again for one whose opening failed. */
  private async lookAgain() {
    this.looks = true;
    const gone = await this.events.isGone();
    this.looks = false;
    if (gone) return;
    protocol.tiles.clear();
    for (const theme of themes)
      this.map.getSource<VectorTileSource>(theme)?.setUrl(urlOf(this.release, theme));
  }

  centre() {
    const centre = this.map.getCenter();
    return { lon: centre.lng, lat: centre.lat };
  }

  flyTo(lon: number, lat: number, zoom: number) {
    this.map.jumpTo({ center: [lon, lat], zoom });
  }

  /** The camera over the Earth, in the 3D view's terms. */
  at(): GeoPose {
    const { map } = this;
    const { lng, lat } = map.getCenter();
    const [zoom, pitch, bearing] = [map.getZoom(), map.getPitch(), map.getBearing()];
    return poseOfMap({ lon: lng, lat, zoom, pitch, bearing }, this.height);
  }

  /** Sets the camera over the Earth, on a map that may have been hidden until now. */
  goTo(pose: GeoPose) {
    const { map, element } = this;
    const canvas = map.getCanvas();
    if (canvas.clientWidth !== element.clientWidth || canvas.clientHeight !== element.clientHeight)
      map.resize();
    const { lon, lat, zoom, pitch, bearing } = mapOfPose(pose, this.height);
    this.ready = false;
    map.jumpTo({ center: [lon, lat], zoom, pitch, bearing });
  }

  private get height() {
    return this.element.clientHeight || 1;
  }

  resize() {
    requestAnimationFrame(() => this.map.resize());
  }

  /** Starts or ends drawing the region: each click on the globe adds a corner. */
  draw(on: boolean) {
    this.drawing = on;
    this.map.getCanvas().style.cursor = on ? 'crosshair' : '';
    if (on) this.points = [];
    else if (this.points.length >= 3) this.events.onRegion(this.points);
    this.paint();
  }

  showRegion(polygon?: [number, number][]) {
    this.shown = polygon;
    this.paint();
  }

  private paint() {
    const ring = this.drawing ? this.points : (this.shown ?? []);
    const data: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        ...(ring.length >= 2
          ? [
              {
                type: 'Feature' as const,
                properties: {},
                geometry: {
                  type: 'LineString' as const,
                  coordinates: ring.length >= 3 ? [...ring, ring[0]!] : ring,
                },
              },
            ]
          : []),
        ...(this.drawing
          ? ring.map((point) => ({
              type: 'Feature' as const,
              properties: {},
              geometry: { type: 'Point' as const, coordinates: point },
            }))
          : []),
      ],
    };
    const apply = () => (this.map.getSource('region') as GeoJSONSource | undefined)?.setData(data);
    // `isStyleLoaded` is false whenever a source is loading; the source exists from the first
    // `load` on.
    if (this.map.getSource('region')) apply();
    else this.map.once('load', apply);
  }
}
