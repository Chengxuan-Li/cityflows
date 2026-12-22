import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TerrainCache } from '../src/importers/terrain';

/** The gallery's terrain byte cache: one file per source key under `dir`. */
export const galleryTerrainCacheDir = 'dist-tiles/gallery/terrain-cache';

export function fileTerrainCache(dir = galleryTerrainCacheDir): TerrainCache {
  return async (key, bytes) => {
    const path = `${dir}/${key}.bin`;
    if (bytes) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
      return bytes;
    }
    return existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined;
  };
}

/** `fetch` with the gallery's User-Agent, for the terrain sources' `fetch` option. */
export const galleryFetch: typeof fetch = (input, init) =>
  fetch(input, {
    ...init,
    headers: {
      ...(init?.headers as Record<string, string>),
      'User-Agent': 'cityflows-gallery/0.1',
    },
  });
