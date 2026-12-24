import { expect, test } from 'vitest';
import { integratedGpu } from './gpu';

const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/159.0.0.0';
const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/159.0.0.0';

test("built-in graphics on Windows are told apart from graphics cards by WebGL's renderer name", () => {
  // As the owner's laptop reported them, before and after it was set to High performance.
  expect(
    integratedGpu(
      'ANGLE (Intel, Intel(R) Graphics (0x00007D67) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      windows,
    ),
  ).toBe(true);
  expect(
    integratedGpu(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Laptop GPU (0x00002D58) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      windows,
    ),
  ).toBe(false);
  expect(
    integratedGpu('ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0)', windows),
  ).toBe(true);
  // Intel's Arc cards and AMD's numbered Radeons are separate GPUs; AMD's plain Radeon Graphics
  // is built in.
  expect(integratedGpu('ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics Direct3D11)', windows)).toBe(
    false,
  );
  expect(integratedGpu('ANGLE (AMD, AMD Radeon RX 7600 Direct3D11)', windows)).toBe(false);
  expect(integratedGpu('ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11)', windows)).toBe(true);
  // The suggestion is about Windows' setting; nowhere else, and not without a name.
  expect(integratedGpu('ANGLE (Intel, Intel(R) Graphics Direct3D11)', mac)).toBe(false);
  expect(integratedGpu(null, windows)).toBe(false);
});
