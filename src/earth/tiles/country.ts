/** The country and the subdivision a place lies in, from Overture's published divisions: one tile
 * of a low zoom answers for all the tiles round a town. */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { Kept, type Host } from './net';
import { Archive, archiveUrl } from './overture';
import { EXTENT, inside, type Unit } from './shapes';

/** Borders are true to some 40 m here, and a tile is 60 to 200 kB. */
const ZOOM = 8;

export interface Where {
  /** ISO 3166-1 alpha-2, upper case. */
  country?: string;
  /** ISO 3166-2. */
  subdivision?: string;
}
interface Area extends Where {
  rings: Unit[][];
}

function areasOf(data: ArrayBuffer | undefined): Area[] {
  const layer = data && new VectorTile(new PbfReader(new Uint8Array(data))).layers.division_area;
  const areas: Area[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    const { country, region } = feature.properties;
    if (feature.type !== 3 || typeof country !== 'string') continue;
    areas.push({
      country: country.toUpperCase(),
      ...(typeof region === 'string' && { subdivision: region }),
      rings: feature.loadGeometry().map((ring) => ring.map(({ x, y }): Unit => [x, y])),
    });
  }
  return areas;
}

export class Countries {
  private readonly kept = new Kept<Area[]>(16);
  private readonly archive: Archive;

  constructor(host: Host, release: string) {
    this.archive = new Archive(host, archiveUrl('divisions', release));
  }

  /** The header of the borders' archive, before a place is asked for. */
  warm = () => this.archive.warm();

  /** Empty at sea, and where nothing is known. */
  async at(lon: number, lat: number, signal?: AbortSignal): Promise<Where> {
    const { x, y, p } = placeOf(lon, lat);
    const areas = await this.kept.get(
      `${x}/${y}`,
      async (stop) => areasOf(await this.archive.read(ZOOM, x, y, stop)),
      signal,
    );
    return whereIn(areas, p);
  }

  /** The same, from what is here already; empty where that says nothing. */
  known(lon: number, lat: number): Where {
    const { x, y, p } = placeOf(lon, lat);
    return whereIn(this.kept.peek(`${x}/${y}`) ?? [], p);
  }
}

/** The tile that holds a place, and the place in its units. */
function placeOf(lon: number, lat: number) {
  const side = 2 ** ZOOM,
    s = Math.sin((lat * Math.PI) / 180);
  const px = ((lon + 180) / 360) * side,
    py = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * side;
  const x = Math.floor(px),
    y = Math.floor(py);
  return { x, y, p: [(px - x) * EXTENT, (py - y) * EXTENT] as Unit };
}

function whereIn(areas: Area[], p: Unit): Where {
  // Inside an odd number of rings: the outlines and their holes alike.
  const here = areas.filter(({ rings }) => rings.filter((ring) => inside(p, ring)).length % 2);
  const { country, subdivision } = here.find((area) => area.subdivision) ?? here[0] ?? {};
  return { ...(country && { country }), ...(subdivision && { subdivision }) };
}
