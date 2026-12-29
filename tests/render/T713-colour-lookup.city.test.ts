import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { vertexColours } from '../../src/render3d/building-palette';
import { buildGeometry } from '../../src/render3d/geometry';
import { mapPalettes } from '../../src/render/style';
import { limit } from '../timeouts';

// TASK-713: every bundled real place's buildings resolve, vertex by vertex, to the colours they had
// as vertex colours: the hashes of the base's `color` arrays (claude/basis-base 94f70173), plain
// blocks and detailed buildings, with the light map palette and, for two places, the dark one.
const base: [id: string, palette: 'light' | 'dark', plain: string, detailed: string][] = [
  [
    'freiburg',
    'light',
    '1b0cc377d631bb165431ba4589fca3ec32b6183a',
    '9b2fc61b9e765d2d46c36488aad53b8b313d37ab',
  ],
  [
    'freiburg',
    'dark',
    '602936e3a79fc3f15fb1c44b06ef092126907271',
    '7e1bffded7966792e8ce6758efab3e61c241901f',
  ],
  [
    'munich',
    'light',
    '2a336e2f49b69cbd71346538d8e5f30efb431c85',
    '3841fed0e5f94af4c8bd16a87f2486c858db7b5d',
  ],
  [
    'sindelfingen',
    'light',
    '367b4bf494e6e01d3cd8bb27c81cc0fe2d1bc1c8',
    '85f789623048c3a934e153dcb2b5ff4145335e00',
  ],
  [
    'philadelphia',
    'light',
    'e36e8ac8e98bb4c62c1ee776aedb13895a7df513',
    'd4179504770575b4b255183d4c85fb246b685025',
  ],
  [
    'luebeck',
    'light',
    'dc687552238a79082bd29eef6c8bdb0f3af06c04',
    '279a0e9048a94c1815e123d2d669bf9de4f246d5',
  ],
  [
    'york',
    'light',
    '5585fd28c127a20388008faee296808ccba138ac',
    'fab75e20558c8b716bc93f0b2a3a5be7e1dcd100',
  ],
  [
    'york',
    'dark',
    'f738ddb7832a34a8c6ddcd5e8efb32ef906cae8f',
    '8e37b04124d716cadac695f64582384909751d74',
  ],
  [
    'london-city-airport',
    'light',
    '300b00f5000e56abbd2fa62c38e16d04f067ae66',
    '5faf8a54b7a0a5a596a64ae8295fd2ea6b40e920',
  ],
  [
    'heathrow',
    'light',
    '4dd8698a0f2009f4af2af144aa207df779d3f467',
    '26b9401679bfb6d5e66582eead2675ca01ee5087',
  ],
  [
    'zurich-airport',
    'light',
    '8e16dc5dca196ea19bdb8056e8b5e4c53d71b230',
    '1e9cf07ea5ed27eb5934e76040d2f2a0c2ef669a',
  ],
  [
    'boston-logan',
    'light',
    'ec18af9a57e8fa33564a9900765467398844b30b',
    '554880dbfd3fc5d8b38d6e255be08ff37706fe2a',
  ],
  [
    'luebeck-wulfsdorf',
    'light',
    '6f021a852f590e6568d8e370d0e56f747a925021',
    '8c30d3ec423c062bdc18b353c142fc5336aa6ab8',
  ],
];

const sha1 = (colours: Float32Array) =>
  createHash('sha1')
    .update(new Uint8Array(colours.buffer, colours.byteOffset, colours.byteLength))
    .digest('hex');

test.for(base)(
  'T713 %s (%s) draws its buildings in the colours they had',
  // The big airports open, compile and build in 20-40 s alone, several times that on a loaded
  // machine (a heathrow case passed 60 s while other tiers ran).
  { timeout: limit(300_000) },
  async ([id, name, plain, detailed]) => {
    const project = await openBundled(id);
    const result = compile(project.city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const { context } = buildGeometry(result.compiled, project.city, false, mapPalettes[name]);
    expect(context.buildings.getAttribute('color')).toBeUndefined();
    expect(sha1(vertexColours(context.palette, context.buildings))).toBe(plain);
    expect(sha1(vertexColours(context.palette, context.detailedBuildings))).toBe(detailed);
    // Each owner's entries follow the last one's: one range a building, recoloured on its own.
    let next = 1;
    for (const owner of context.palette.owners) {
      expect(owner.first).toBe(next);
      next += owner.count;
    }
    expect(next).toBeLessThanOrEqual(
      context.palette.texture.image.width * context.palette.texture.image.height,
    );
    for (const geometry of [context.buildings, context.detailedBuildings]) geometry.dispose();
    context.ground.dispose();
  },
);
