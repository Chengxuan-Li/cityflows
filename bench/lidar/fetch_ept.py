# /// script
# requires-python = ">=3.11"
# dependencies = ["laspy==2.7.0", "lazrs==0.9.0", "numpy==2.5.5", "pyproj==3.7.2"]
# ///
"""TASK-580: fetch the test areas' LiDAR from the USGS 3DEP Entwine Point Tiles on AWS.

Source: USGS 3DEP ``NY_FingerLakes_1_2020`` in the public bucket ``usgs-lidar-public`` (US
government work, no restrictions; credit USGS). The index is an octree of LAZ nodes in Web
Mercator (EPSG:3857); every node at every depth that meets an area's window is read, so the
points come at the survey's full density.

LAZ is decoded here, outside the app: the JavaScript LAZ decoder (laz-perf) is Apache-2.0, which
GPL-2.0 code cannot include. The TypeScript side reads the uncompressed LAS this script writes.

For each area of ``bench/lidar/areas.json`` (or those named), writes ``lidar-data/<area>.las``:
LAS 1.4, the area's box plus ``--pad`` metres, x/y reprojected to EPSG:32618 (UTM 18N), z
unchanged (NAVD88 metres), with intensity, return number, number of returns, classification and
GPS time. ``lidar-data/index.json`` records counts, windows, the survey's flight dates (from GPS
time) and SHA-256 digests. Downloaded nodes are cached in ``lidar-data/cache`` (``--cap-gb``).

Adapted from the owner's ``ubem-evals-data/tools/fetch_lidar.py`` (owner's own code, 2026-12-21).

    uv run bench/lidar/fetch_ept.py [area ...] [--pad 110] [--cap-gb 8]
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import io
import json
import sys
import time
import urllib.request
from pathlib import Path

import laspy
import numpy as np
from pyproj import CRS, Transformer

ROOT = Path(__file__).resolve().parents[2]
AREAS = Path(__file__).resolve().parent / "areas.json"
OUT = ROOT / "lidar-data"
CACHE = OUT / "cache"
BASE = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/NY_FingerLakes_1_2020"
GPS_EPOCH = dt.datetime(1980, 1, 6)
TO_3857 = Transformer.from_crs(32618, 3857, always_xy=True)
TO_UTM = Transformer.from_crs(3857, 32618, always_xy=True)


def get(url: str, tries: int = 4) -> bytes:
    for i in range(tries):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "lidar-fetch"})
            return urllib.request.urlopen(request, timeout=120).read()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2 * (i + 1))
    raise RuntimeError(url)


class Ept:
    def __init__(self, cap: int):
        CACHE.mkdir(parents=True, exist_ok=True)
        self.cap = cap
        self.used = sum(p.stat().st_size for p in CACHE.rglob("*") if p.is_file())
        self.cube = json.loads(self.cached("ept.json"))["bounds"]
        self.hierarchy: dict[str, int] = {}
        self.loaded: set[str] = set()
        self.load_hierarchy("0-0-0-0")

    def cached(self, rel: str) -> bytes:
        path = CACHE / rel
        if path.exists():
            return path.read_bytes()
        data = get(f"{BASE}/{rel}")
        if self.used + len(data) > self.cap:
            sys.exit(f"stop: the cache would exceed {self.cap / 1e9:.1f} GB ({self.used / 1e9:.2f} GB used)")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        self.used += len(data)
        return data

    def load_hierarchy(self, key: str) -> None:
        if key not in self.loaded:
            self.loaded.add(key)
            self.hierarchy.update(json.loads(self.cached(f"ept-hierarchy/{key}.json")))

    def bounds(self, key: str):
        d, x, y, _ = map(int, key.split("-"))
        x0, y0, _, x1, _, _ = self.cube
        size = (x1 - x0) / 2**d
        return x0 + x * size, y0 + y * size, x0 + (x + 1) * size, y0 + (y + 1) * size

    def nodes(self, window):
        """Keys of the nodes with points that meet the 2-D window (EPSG:3857)."""
        wx0, wy0, wx1, wy1 = window
        found, stack = [], ["0-0-0-0"]
        while stack:
            key = stack.pop()
            if self.hierarchy.get(key) == -1:
                self.load_hierarchy(key)
            if key not in self.hierarchy:
                continue
            bx0, by0, bx1, by1 = self.bounds(key)
            if bx1 < wx0 or bx0 > wx1 or by1 < wy0 or by0 > wy1:
                continue
            if self.hierarchy[key] > 0:
                found.append(key)
            d, x, y, z = map(int, key.split("-"))
            stack += [f"{d + 1}-{2 * x + i}-{2 * y + j}-{2 * z + k}" for i in (0, 1) for j in (0, 1) for k in (0, 1)]
        return found


def fetch(ept: Ept, box, pad: float, path: Path):
    x0, y0, x1, y1 = box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad
    xs, ys = TO_3857.transform([x0, x1, x0, x1], [y0, y0, y1, y1])
    window = (min(xs), min(ys), max(xs), max(ys))
    parts, header = [], None
    for key in ept.nodes(window):
        las = laspy.read(io.BytesIO(ept.cached(f"ept-data/{key}.laz")))
        header = las.header
        parts.append(las.points)
    x = np.concatenate([np.asarray(p.x) for p in parts])
    y = np.concatenate([np.asarray(p.y) for p in parts])
    ux, uy = TO_UTM.transform(x, y)
    keep = (ux >= x0) & (ux <= x1) & (uy >= y0) & (uy <= y1)
    out_header = laspy.LasHeader(point_format=header.point_format.id, version="1.4")
    out_header.offsets = [float(np.floor(x0)), float(np.floor(y0)), 0.0]
    out_header.scales = [0.001, 0.001, 0.001]
    out_header.add_crs(CRS.from_epsg(32618))
    out = laspy.LasData(out_header)
    out.x, out.y = ux[keep], uy[keep]
    out.z = np.concatenate([np.asarray(p.z) for p in parts])[keep]
    for name in ("intensity", "return_number", "number_of_returns", "classification", "gps_time"):
        setattr(out, name, np.concatenate([np.asarray(getattr(p, name)) for p in parts])[keep])
    out.write(path)
    days = np.unique(np.floor((np.asarray(out.gps_time) + 1e9) / 86400.0).astype(int))
    classes = np.unique(np.asarray(out.classification), return_counts=True)
    return {
        "points": int(keep.sum()),
        "window": [x0, y0, x1, y1],
        "dates": [(GPS_EPOCH + dt.timedelta(days=int(d))).date().isoformat() for d in days],
        "classes": {int(c): int(n) for c, n in zip(*classes)},
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "bytes": path.stat().st_size,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("areas", nargs="*")
    parser.add_argument("--pad", type=float, default=110.0)
    parser.add_argument("--cap-gb", type=float, default=8.0)
    args = parser.parse_args()
    areas = json.loads(AREAS.read_text())["areas"]
    OUT.mkdir(exist_ok=True)
    index_path = OUT / "index.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else {
        "dataset": f"USGS 3DEP NY_FingerLakes_1_2020 ({BASE})",
        "terms": "US government work, no restrictions; credit USGS 3D Elevation Program",
        "crs": "EPSG:32618 + NAVD88 heights (metres)",
        "areas": {},
    }
    ept = Ept(int(args.cap_gb * 1e9))
    for name in args.areas or areas:
        index["areas"][name] = fetch(ept, areas[name]["box"], args.pad, OUT / f"{name}.las")
        index_path.write_text(json.dumps(index, indent=1))
        print(name, index["areas"][name]["points"], "points", index["areas"][name]["dates"], flush=True)
    print(f"cache {ept.used / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
