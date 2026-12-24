/** Whether `gpu` (a WebGL renderer name) is a processor's built-in graphics, on Windows, where a
 * laptop that also has a separate GPU may run the browser on the built-in one until the browser is
 * set to High performance in Windows' graphics settings (the Look panel then suggests it). Intel's
 * own graphics (its Arc A- and B-series are separate cards) and AMD's unnumbered Radeon Graphics.
 * The page cannot tell whether another GPU exists, so the panel words it as a suggestion. */
export function integratedGpu(gpu: string | null, userAgent: string) {
  if (!gpu || !/Windows/.test(userAgent)) return false;
  if (/\bIntel\b/.test(gpu)) return !/Arc\(TM\) [AB]\d/.test(gpu);
  return /\bAMD\b/.test(gpu) && /Radeon(\(TM\))? Graphics/.test(gpu);
}
