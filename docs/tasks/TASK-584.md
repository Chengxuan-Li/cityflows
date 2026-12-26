# TASK-584: Each tile host file read once a session, and the first load's settle

Round 3 of the Frankfurt A2 tiled view (lead, 2026-12-26). Decision note:
`docs/decisions/2026-12-26-fetch-once.md`.

## Problem

- **Files fetched twice and three times in one page session.** The round-2 probe (r2-final, poses hbf, fra and city at five times of day) listed:
  - `current.json` and `releases/<hash>.json` three times: the page's source, the traffic worker's own source and the airport view's own reads.
  - The join's archives (`coarse`, `vegetation-far`, `far`) opened twice, their 16 KiB first bytes and their metadata range: the worker's source opened them as the page's did.
  - The airport's hour files three times, once each time the pose visit's clock came back to the hour: the view let an hour go and read it again.
  - The trains' geometry tiles twice after the camera left their reach and came back.
- **A slow first settle at the default pose.** The orbit probe's settle (three quiet 2 s samples) took 21 to 25 s against 8.2 s before round 2.

## Change

- **The worker opens no source.** The page reads `core.bin.gz` from its own source and hands the file to the worker in `init` (transferred). `protocol.ts` `init` carries `core` and `fetchMs` in place of `base`.
- **The airport through the page's source.** `aircraft/view.ts` reads `airport/manifest.json` and `airport/<HH>.bin.gz` through `LayerViewContext.files`. `release.ts` serves `airport/...` from the release's `join.airport` (now in `ReleaseFile`), as it serves `trains/...` from `join.trains`. A place folder's `airport/` is read as before.
- **Side files kept for the session.** `file-cache.ts` `createFileCache`: a read asked for while the same read is in flight shares it, and finished reads are kept. Past a byte cap the least recently used is let go. `openSource` puts the trains' and the airport's files behind one cache of `SIDE_FILE_BYTES` (8 MB; A2's whole day of both is 6.6 MB). The views still let go of what they decoded. They ask again and get the kept file. `TileSource.stats().files` gives its counts.
- **Manifests indexed when they change.** A release's manifests count their changes (`version`, optional in `LayerManifest`). A pack group's opening tells the listeners through the coalesced `notify` (every 30 ms at most), no longer at once. The 3D view indexes only the manifests that moved. Before, every opening re-indexed every layer whole: some 2 s of the first load's main thread.
- **The roofs share the buildings' program.** The roofs layer's building material takes `LIT_WINDOWS`, as the near buildings' have done since TASK-577. The two now compile one program at the start. Before, the first roofs compiled a second copy of the 184 kB building shader, which takes 13 to 19 s under ANGLE's Direct3D 11 on the lab server. The roofs' own glow stays 0.

## Tests

`tests/tiled/T584-fetch-once.test.ts`:

- A fake host counts each path and range. A release with a pack, the join's coarse and far archives, the traffic, the trains and the airport is read as the page reads it: the core, the manifest, the camera's packs and tiles, and the side files twice over, several at once. No path and range is asked twice. The side cache read 9 files and let none go.
- `createFileCache` shares a read in flight, lets the least recently used go past its cap (and reads it again when asked), and forgets a failed read.
