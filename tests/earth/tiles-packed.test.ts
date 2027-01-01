import { describe, expect, it, vi } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { current } from '../../src/earth/rules';
import { mappedRoofs } from '../../src/earth/page/mapped-roofs';
import { middleOfRing } from '../../src/earth/page/in-view';
import { countOf, isPacked, pack, unpack } from '../../src/earth/tiles/packed';
import { Reader } from '../../src/earth/tiles/remote';
import type { ReadReply, ReadRequest } from '../../src/earth/tiles/wire';
import { building, street, tile } from './made-up';

describe('a packed tile', () => {
  const whole = { ...tile(street), subdivision: 'DE-BW', roofShapeUnmapped: ['c'] };
  it('builds the same town as before', () => {
    const { value, transfer } = pack(whole);
    const there = structuredClone(value, { transfer });
    expect([isPacked(there), there.features.length, countOf(there)]).toEqual([
      true,
      0,
      street.length,
    ]);
    // Between the workers the page may name the country.
    expect(unpack({ ...there, country: 'FR' })).toEqual({ ...whole, country: 'FR' });
    expect(buildTile(unpack(there), current)).toEqual(buildTile(whole, current));
    expect(unpack(whole)).toBe(whole);
    expect(countOf(whole)).toBe(street.length);
  });

  it('tells the page where each building is and which roofs are mapped', () => {
    const roofed = building('z', 200, 300, 10, 10, { roof: { shape: 'gabled' } });
    const { buildings } = pack(tile([...street, roofed])).value;
    expect(buildings.refs).toEqual([...street, roofed].map(({ ref }) => ref));
    const { x, y } = middleOfRing(roofed.rings[0]!);
    expect([...buildings.middles.slice(-2)]).toEqual([x, y]);
    const mapped = buildings.refs.filter((_, i) => buildings.mapped[i]! & 1);
    expect(new Set(mapped)).toEqual(mappedRoofs(tile([...street, roofed])));
    expect(mapped).toContain('z');
  });

  it('tells which heights and colours are mapped, in a building or its parts', () => {
    const bits = (more: object) =>
      pack(tile([building('z', 200, 300, 10, 10, more)])).value.buildings.mapped[0];
    const bare = { heightM: undefined, levels: undefined };
    expect(bits(bare)).toBe(0);
    expect([bits({ ...bare, heightM: 7 }), bits({ ...bare, levels: 2 })]).toEqual([2, 2]);
    expect(bits({ ...bare, colour: '#aabbcc' })).toBe(4);
    const { rings } = building('p', 200, 300, 5, 5);
    const parts = [{ rings, heightM: 9, roof: { shape: 'gabled', material: 'slate' } }];
    expect(bits({ ...bare, parts })).toBe(7);
  });
});

describe('the reader on the page', () => {
  function setUp() {
    const heard: ReadRequest[] = [];
    interface Fake {
      onmessage?: (event: { data: ReadReply }) => void;
      onerror?: (event: object) => void;
      postMessage(request: ReadRequest): void;
      terminate(): void;
    }
    const made: Fake[] = [];
    const reader = new Reader(() => {
      const worker: Fake = {
        postMessage: (request: ReadRequest) => void heard.push(request),
        terminate: vi.fn(),
      };
      made.push(worker);
      return worker as unknown as Worker;
    });
    const stats = { requests: 3, bytes: 9, leftOut: { underground: 0, tooSmall: 0 } };
    const say = (data: ReadReply) => made.at(-1)!.onmessage!({ data });
    return { reader, heard, made, say, stats };
  }

  it('gives each question its own answer, and the errors', async () => {
    const { reader, heard, say, stats } = setUp();
    const one = reader.fetchTile(14, 1, 2),
      two = reader.countryAt(7, 48);
    expect(heard).toEqual([
      { id: 1, ask: 'tile', give: { z: 14, x: 1, y: 2 } },
      { id: 2, ask: 'country', give: { lon: 7, lat: 48 } },
    ]);
    say({ id: 2, value: { country: 'DE' }, stats });
    await expect(two).resolves.toEqual({ country: 'DE' });
    say({ id: 1, error: '503', stats });
    await expect(one).rejects.toThrow('503');
    expect(reader.stats()).toEqual(stats);
  });

  it('stops a question that is given up, at once', async () => {
    const { reader, heard, say, stats } = setUp();
    const stop = new AbortController();
    const asked = reader.fetchTile(14, 1, 2, stop.signal);
    stop.abort();
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
    expect(heard.at(-1)).toEqual({ id: 1, ask: 'stop' });
    say({ id: 1, error: 'late', stats });
    await expect(reader.fetchTile(14, 1, 2, stop.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(heard).toHaveLength(2);
  });

  it('starts another worker when one breaks down', async () => {
    const { reader, made, say, stats } = setUp();
    const asked = reader.countryAt(7, 48);
    made[0]!.onerror!({ message: 'no script' });
    await expect(asked).rejects.toThrow('no script');
    const again = reader.countryAt(7, 48);
    expect(made).toHaveLength(2);
    say({ id: 2, value: { country: 'DE' }, stats });
    await expect(again).resolves.toEqual({ country: 'DE' });
  });
});
