# TASK-516: clouds from Balanced, the reflected scene from High

The owner's decisions of 2026-12-10 ("ok for all", questions (1) and (2) of the 2026-12-09 report): the cloud layer is
on from Balanced and the water's reflected scene on at High and up, over the 10% rule. Low is unchanged.

**Superseded 2026-12-11.** When `claude/model-city-style` merged into main, the owner's rule was that the
branch's version wins where features conflict: its presets keep the cloud layer and the reflected scene off in
every preset, so this task's two defaults were dropped (`src/render/lighting.ts`).

Method: a scratch capture script (`bench/_516-shots.ts`, not committed) with `bench/visual-fx.ts`'s setup: 3D, canvas
1920 x 1080, Chromium on the GPU (ANGLE D3D11), light palette, reduced motion (the waves hold still), the
map's labels shown. "before" is main `61831261`'s `src/render/lighting.ts`, "after" the branch's; nothing
else differs. Each preset is applied whole (`setVisual`), so "before" is main's preset and "after" the new one. Pictures
saved as 1280 x 720 JPEG; the pixel comparison is on the 1920 x 1080 PNGs.

- **London City, Balanced, partly cloudy:** `lcy-far-partlyCloudy-balanced-before.jpg`, `-after.jpg` (511's far view,
  pitch 12) and `lcy-low-partlyCloudy-balanced-*.jpg` (the camera 250 m out at pitch 10, under the cumulus at 1 km).
  After: the cumulus layer over the sky; the ground is the same (`data-weather` `clouds` false before, true after).
- **York, the Ouse at Ouse Bridge, High, clear day:** `york-ouse-close-high-before.jpg`, `-after.jpg` (160 m out,
  pitch 12, looking up the river toward the Minster) and `york-ouse-wide-high-*.jpg` (300 m, pitch 14). After: the
  bridge's deck and piers, the quay walls and buildings mirror in the water (`data-water-look` `scene` true).
  At Balanced the same view is pixel-identical before and after (the reflected scene stays off there).
- **London City, Low:** `lcy-timed-clear-low-before.jpg`, `-after.jpg` (the first 3D framing, clear).

## Low is pixel-identical

| Shot (1920 x 1080 PNG) | Pixels that differ |
| --- | ---: |
| London City Low, first framing, clear | 0 |
| London City Low, far view, clear | 0 |
| London City Low, far view, partly cloudy | 0 |
| York Ouse Balanced, close view, clear | 0 |
| London City Balanced, far view, partly cloudy | 255,905 (12.3%; the cloud layer) |
| London City Balanced, low view, partly cloudy | 243,351 (11.7%; the cloud layer) |
| York Ouse High, close view | 205,457 (9.9%; the reflected scene) |
| York Ouse High, wide view | 112,568 (5.4%; the reflected scene) |

The frame costs are 511's and 512's measurements (`docs/findings/2026-12-09-511-weather/`,
`docs/findings/2026-12-09-512-water/`); nothing was re-timed.
