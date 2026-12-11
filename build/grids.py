"""Step 1: read every ADT of a continent into world grids (numpy), saved to <cache>/grid_<map>.npz.
   area: per chunk (1024²), height + liquid: 8 per chunk (8192²), road cover: 16 per chunk (16384²)."""
import glob, os, re, sys
from multiprocessing import Pool
import numpy as np
from adt import Adt

ROAD = re.compile(r"road|cobble|brick|street", re.I)
LIQ = {"water": 1, "ocean": 2, "magma": 3, "slime": 4}


def tile(path):
    a = Adt(path)
    area = np.zeros((16, 16), "u4"); H = np.full((128, 128), np.nan, "f4"); W = np.zeros((128, 128), "u1"); R = np.zeros((256, 256), "u1")
    road_t = [bool(ROAD.search(t.split("\\")[-1])) for t in a.tex]
    for c in a.mcnk:
        ix, iy = c["ix"], c["iy"]
        area[iy, ix] = c["area"]
        H[iy * 8:iy * 8 + 8, ix * 8:ix * 8 + 8] = c["outer"][:8, :8]
        if "liquid" in c:
            k, m, _ = c["liquid"]; W[iy * 8:iy * 8 + 8, ix * 8:ix * 8 + 8] = np.where(m, LIQ[k], 0)
        lay = c["layers"]
        if any(road_t[t[0]] for t in lay if t[0] < len(road_t)):
            al = [np.full((64, 64), 255.0)] + [a.alpha(c, i).astype("f4") for i in range(1, len(lay))]
            cov = np.zeros((64, 64), "f4")
            for i, t in enumerate(lay):
                vis = al[i] / 255.0
                for j in range(i + 1, len(lay)): vis = vis * (1 - al[j] / 255.0)
                if t[0] < len(road_t) and road_t[t[0]]: cov += vis
            R[iy * 16:iy * 16 + 16, ix * 16:ix * 16 + 16] = (cov.reshape(16, 4, 16, 4).mean((1, 3)) * 255).clip(0, 255)
    tx, ty = map(int, re.findall(r"_(\d+)_(\d+)\.adt$", path)[0])
    return tx, ty, area, H, W, R


def main(src, cache, name, mapid):
    files = sorted(glob.glob(os.path.join(src, name + "_*_*.adt")))
    area = np.zeros((1024, 1024), "u4"); H = np.full((8192, 8192), np.nan, "f4"); W = np.zeros((8192, 8192), "u1"); R = np.zeros((16384, 16384), "u1")
    have = np.zeros((64, 64), bool)
    with Pool(12) as p:
        for tx, ty, a, h, w, r in p.imap_unordered(tile, files, chunksize=4):
            have[ty, tx] = True
            area[ty * 16:ty * 16 + 16, tx * 16:tx * 16 + 16] = a
            H[ty * 128:ty * 128 + 128, tx * 128:tx * 128 + 128] = h
            W[ty * 128:ty * 128 + 128, tx * 128:tx * 128 + 128] = w
            R[ty * 256:ty * 256 + 256, tx * 256:tx * 256 + 256] = r
    os.makedirs(cache, exist_ok=True)
    np.savez(os.path.join(cache, "grid_%d.npz" % mapid), area=area, H=H, W=W, R=R, have=have)
    print(name, len(files), "tiles", "road px", int((R > 127).sum()))


if __name__ == "__main__":
    src, cache = sys.argv[1], sys.argv[2]
    main(src, cache, "Azeroth", 0); main(src, cache, "Kalimdor", 1)
