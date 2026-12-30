/** Writes the vector tiles of a batch (earth-coarse-pack.ts): layers of areas with whole numbers for their properties. */
import { PbfWriter } from 'pbf';
import { EXTENT, type Polygon, type Unit } from '../src/earth/tiles/shapes';

export interface Area {
  polygon: Polygon;
  /** What it says; 0 is left out. */
  says: Record<string, number>;
}

const turns = (ring: readonly Unit[]) => {
  let sum = 0;
  ring.forEach(([x, y], i) => {
    const [px, py] = ring.at(i - 1)!;
    sum += px * y - x * py;
  });
  return sum > 0;
};
const zigzag = (n: number) => (n << 1) ^ (n >> 31);

/** A vector tile of some layers. The areas that say the same are one feature: a feature's head is as
 * long as a small house. */
export function areaTile(layers: Record<string, readonly Area[]>): Uint8Array {
  const pbf = new PbfWriter();
  for (const [name, areas] of Object.entries(layers)) {
    if (!areas.length) continue;
    const keys = [...new Set(areas.flatMap(({ says }) => Object.keys(says)))].sort();
    const values = [...new Set(areas.flatMap(({ says }) => Object.values(says)))].sort(
      (a, b) => a - b,
    );
    const alike = new Map<string, Area[]>();
    for (const area of areas) {
      const looks = keys.map((key) => area.says[key] ?? 0).join();
      const list = alike.get(looks);
      if (list) list.push(area);
      else alike.set(looks, [area]);
    }
    pbf.writeMessage(
      3,
      (_, layer) => {
        layer.writeVarintField(15, 2);
        layer.writeStringField(1, name);
        layer.writeVarintField(5, EXTENT);
        for (const list of alike.values()) {
          const tags = keys.flatMap((key, i) => {
            const value = list[0]!.says[key] ?? 0;
            return value ? [i, values.indexOf(value)] : [];
          });
          let x = 0,
            y = 0;
          const commands = list.flatMap(({ polygon }) =>
            polygon.flatMap((ring, i) => {
              // An outline runs clockwise as seen, its holes the other way.
              const run = turns(ring) === !i ? ring : [...ring].reverse();
              const steps = run.flatMap(([toX, toY], k) => {
                const step = [zigzag(toX - x), zigzag(toY - y)];
                [x, y] = [toX, toY];
                return k === 1 ? [2 | ((run.length - 1) << 3), ...step] : step;
              });
              return [9, ...steps, 15];
            }),
          );
          layer.writeMessage(
            2,
            (_, feature) => {
              feature.writePackedVarint(2, tags);
              feature.writeVarintField(3, 3);
              feature.writePackedVarint(4, commands);
            },
            null,
          );
        }
        for (const key of keys) layer.writeStringField(3, key);
        for (const value of values)
          layer.writeMessage(4, (_, of) => of.writeVarintField(5, value), null);
      },
      null,
    );
  }
  return pbf.finish();
}
